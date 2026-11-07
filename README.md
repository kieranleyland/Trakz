# Trakz

A live map of trains on the UK rail network, driven by **real signalling data**: the Network Rail
**Train Describer (TD)** feed. Every time a train moves from one signal section (berth) to the
next, the signalling system reports it. Trakz turns those berth steps into positions on a map.

![status: early prototype](https://img.shields.io/badge/status-prototype-orange)

## How it works

```
Network Rail TD feed (STOMP)      SMART              CORPUS            uk-railway-stations
  CA/CB/CC berth messages  ──▶ berth step ──▶ STANOX ──▶ CRS code ──▶ latitude / longitude
                                                                          │
                       Tracker (per TD area + headcode)  ◀────────────────┘
                                   │
                         WebSocket deltas every 2 s
                                   ▼
                      Browser map (Mapbox GL)
```

* **TD feed** (`/topic/TD_ALL_SIG_AREA`): C-class messages, meaning *berth step* (CA), *cancel* (CB) and
  *interpose* (CC), give the train's headcode (e.g. `1A23`) and the berth it is in.
* **SMART** (Network Rail reference data) says which berth steps happen at which location (STANOX),
  and on which platform.
* **CORPUS** maps STANOX codes to station CRS codes and names.
* **uk-railway-stations** gives station coordinates.

Each train gets a **precision**:

| Precision | Meaning | Shown as |
|---|---|---|
| `berth` | The current berth or step maps to a known location (often down to platform level) | Solid label with direction arrow |
| `estimated` | The berth has a position learned from earlier trains (see below) | Solid label, "Between A and B" |
| `approx` | The train has stepped past its last mapped location (for example, between stations) | Outlined label at the last fix, "Beyond …" |
| `none` | Not yet in any mapped berth | Listed, not on the map |

**Filling the gaps between stations.** SMART only maps berths at stations. Trakz learns the
rest from the trains themselves: when a train runs from one mapped berth (A) to the next (B), every
unmapped berth it entered on the way is placed on the A→B line, part-way according to when the train
entered it and its order in the run. Positions are averaged over many trains and saved, in the
Durable Object's SQLite storage on Cloudflare or `data/learned-berths.json` locally. Coverage grows
as trains run, and those trains show as `estimated` ("Between A and B"). In the browser, markers
glide to each new position over about the time since the previous update, so trains move smoothly.

**Train details.** A second connection to the **TRUST** train movements feed
(`/topic/TRAIN_MVT_ALL_TOC`) adds origin and departure time, punctuality (minutes late or early),
last report and platform, next reporting point, cancellations, operator code, train UID and a link to
the full timetable on Realtime Trains. TRUST records are matched to signalling trains by headcode
and the nearest last report. Your Network Rail account must also be subscribed to **Train
Movements** (all TOCs); without it the map still works, just without details.

When a train leaves one TD area and is interposed in the next with the same headcode, Trakz hands
it over, keeping its history, so it doesn't flicker or appear twice.

## Timetable

The build streams Network Rail's daily **SCHEDULE** extract (`CIF_ALL_FULL_DAILY`, about 130 MB
gzipped), applies STP overlays and cancellations for yesterday, today and tomorrow, and writes
static files that the site loads on demand:

* `tt/<date>/st/<CRS>.json`: every public call at a station
* `tt/<date>/uid/<XX>.json`: calling patterns by train UID
* `tt/<date>/hc.json`: headcode index, used to link a train on the map to its timetable before it
  has reported to TRUST

Live status comes from the hub's `GET /api/trust?keys=UID@date,...` (TRUST reports per station).

## Running on your own computer

1. **Register** for a free account at <https://publicdatafeeds.networkrail.co.uk/> and subscribe to
   the **TD** feed (all areas).
2. Install and configure:

   ```bash
   npm install
   cp .env.example .env   # then put your Network Rail username and password in it
   ```

3. Build the site (downloads SMART, CORPUS and SCHEDULE), then run:

   ```bash
   npm run build:pages
   ```

   ```bash
   npm start
   ```

   On first start Trakz downloads SMART and CORPUS into `data/` and refreshes them every 7 days
   (`npm run refdata` forces a refresh). Then open <http://localhost:3000>.

Requires Node.js 22 or later.

## Run it online on Cloudflare (no PC needed)

Trakz can run entirely on Cloudflare, so it keeps tracking trains around the clock and you open it
from your phone like any website or app. Everything below can be done in a phone browser.

```
Browser / Android app ──▶ Cloudflare Pages "trakz"   (map + /api, /ws functions)
                                   │ Durable Object binding
                                   ▼
                          Worker "trakz-feed" ─ TrakzHub Durable Object
                          (always-on STOMP connection to Network Rail, tracker, WebSocket fan-out)
```

**One-time setup**

1. Create a free [Cloudflare account](https://dash.cloudflare.com/sign-up). Note your **Account ID**,
   shown under *Workers & Pages* (or in the dashboard URL).
2. Create an **API token**: *My Profile → API Tokens → Create Token → "Edit Cloudflare Workers"*
   template, then **add** the permission *Account → Cloudflare Pages → Edit*.
3. Create a [Mapbox](https://account.mapbox.com/) account and copy your **default public token**
   (starts with `pk.`). Restrict it to your site's URL in Mapbox if you like.
4. In this GitHub repo go to *Settings → Secrets and variables → Actions* and add five repository secrets:
   `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `NR_USERNAME`, `NR_PASSWORD`, `MAPBOX_TOKEN`.
5. Go to *Actions → Deploy to Cloudflare → Run workflow*.

The workflow tests the code, deploys the feed worker and its secrets, builds the berth-location
index from SMART/CORPUS, and deploys the site to **https://trakz.pages.dev** (or `trakz-xxxx.pages.dev`
if the name is taken; the workflow log shows the URL). It re-runs on every push to `main` and
daily, to build the next day's timetable. The feed worker is only redeployed when its code changes,
because a redeploy restarts the live hub.

**Install it on Android:** open the site in Chrome, tap ⋮ → *Add to Home screen* / *Install app*.
It opens full-screen with its own icon, like a native app.

**Cost:** the feed connection lives in one Durable Object that runs 24/7. That's roughly at the
edge of the Workers Free plan's daily Durable Object allowance. If Cloudflare reports you've hit a
limit, the Workers Paid plan ($5/month) covers it comfortably.

Manual deploy from a computer, if you prefer: `npx wrangler login`, then
`npm run deploy:feed`, `npx wrangler secret put NR_USERNAME -c cloudflare/feed-worker/wrangler.toml`
(and `NR_PASSWORD`), then `npm run deploy:pages` with your NR credentials in `.env`.

## Features

* **Mapbox map** with streets, light, dark and satellite styles
* **Search** for any station by name or CRS code, or a live train by headcode
* **Station boards:** tap a station (or search) for departures and arrivals in a ±1–4 hour window
  around now or any time from yesterday to tomorrow, with live status (departed or arrived at,
  expected, cancelled, no report). Only the trains that call there are shown on the map
  (optionally with the others dimmed).
* **Train panel:** origin → destination, operator, punctuality, calling points with actual and
  expected times, follow mode, link to Realtime Trains
* Live positions of every train with a valid headcode, smoothly animated and colour-coded by class
* Works on phones (bottom sheet, installable as an app), light and dark themes
* Shareable links: `#station/WIM`, `#train/AREA:HEADCODE`, and the browser back button works

## Recording and replay

```bash
TRAKZ_RECORD=data/td.ndjson npm start        # record the raw feed while running live
TRAKZ_REPLAY=data/td.ndjson npm start        # replay it later (no credentials needed)
TRAKZ_REPLAY_SPEED=10 TRAKZ_REPLAY=data/td.ndjson npm start
```

`test/fixtures/td-sample.ndjson` is a tiny **synthetic** sample (made-up berths mapped to real
stations), used by the tests.

## Configuration

| Variable | Default | |
|---|---|---|
| `NR_USERNAME` / `NR_PASSWORD` | – | Network Rail Open Data credentials |
| `PORT` | `3000` | Web server port |
| `TRAKZ_STALE_MINUTES` | `20` | Drop trains that haven't stepped for this long |
| `TRAKZ_RECORD` / `TRAKZ_REPLAY` / `TRAKZ_REPLAY_SPEED` | – | Recording / replay |
| `TRAKZ_DATA_DIR` | `data/` | Where reference data is cached |
| `TRAKZ_REFDATA_MAX_AGE_DAYS` | `7` | SMART/CORPUS refresh interval |

### Improving coverage

SMART only places berths at STANOX locations, and Trakz can only put coordinates on those that map to
a station. Junctions, yards and loops have no coordinates in the default data. Add your own in
`data/locations-extra.json`:

```json
[
  { "tiploc": "WMBYICD", "lat": 51.5465, "lon": -0.2830, "name": "Wembley Yard" },
  { "stanox": "72410", "lat": 51.5310, "lon": -0.1260, "name": "Example" }
]
```

## API

* `GET /api/trains`: all tracked trains plus status
* `GET /api/status`: feed and tracker status
* `WS /ws`: a `snapshot` on connect, then a `delta` (`upserts`, `removes`, `status`) every 2 s

## Project layout

| Path | |
|---|---|
| `src/tracker.js`, `src/locations.js`, `src/stomp-lite.js` | Core logic shared by the Node server and Cloudflare worker |
| `src/server.js`, `src/feed.js`, `src/refdata.js` | Node server (local use) |
| `cloudflare/feed-worker/` | Cloudflare Worker + `TrakzHub` Durable Object |
| `functions/` | Cloudflare Pages Functions proxying `/api/*` and `/ws` to the hub |
| `scripts/build-pages.js` | Builds `dist/` for Pages, including `data/locations.json` |
| `public/` | Web app (installable PWA) |

## Development

```bash
npm test      # unit tests (node:test)
npm run dev   # restart on file change
```

## Licence and attribution

Code: MIT. Contains information of Network Rail Infrastructure Limited, licensed under the
[Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).
Station coordinates are from [uk-railway-stations](https://github.com/davwheat/uk-railway-stations).
Map data is © OpenStreetMap contributors, with tiles by CARTO and OpenRailwayMap.
