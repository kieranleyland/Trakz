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
                      Browser map (Leaflet + OpenStreetMap)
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
| `approx` | The train has stepped past its last mapped location (for example, between stations) | Outlined label at the last fix, "Beyond …" |
| `none` | Not yet in any mapped berth | Listed, not on the map |

When a train leaves one TD area and is interposed in the next with the same headcode, Trakz hands
it over, keeping its history, so it doesn't flicker or appear twice.

## Getting started

1. **Register** for a free account at <https://publicdatafeeds.networkrail.co.uk/> and subscribe to
   the **TD** feed (all areas).
2. Install and configure:

   ```bash
   npm install
   cp .env.example .env   # then put your Network Rail username and password in it
   ```

3. Run:

   ```bash
   npm start
   ```

   On first start Trakz downloads SMART and CORPUS into `data/` and refreshes them every 7 days
   (`npm run refdata` forces a refresh). Then open <http://localhost:3000>.

Requires Node.js 22 or later.

## Features

* Live positions of every train with a valid headcode across all TD areas
* Colour-coded by train class (express, stopping, empty stock, freight by speed class, light loco)
* Search by headcode, location, CRS or TD area; filter by class
* Click a train for berth, TD area, platform, last step time and recent trail; optionally follow it
* Optional OpenRailwayMap overlay showing the track layout
* Light and dark themes, works on phones
* Shareable links to a train: `http://localhost:3000/#AREA:HEADCODE`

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
