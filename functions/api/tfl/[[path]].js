// /api/tfl/... -> live Tube / DLR / Elizabeth line / Overground information from the TfL Unified API,
// for the Tube connections in the journey planner. Optional Pages secret TFL_APP_KEY (free key from
// TfL's API portal; without it TfL allows a small anonymous rate). Answers are compacted and cached.
//   /api/tfl/status                                   line status for every line
//   /api/tfl/journey?from=lat,lon&to=lat,lon&at=YYYYMMDDHHMM   TfL's quickest route
//   /api/tfl/arrivals?stop=940GZZLU...&line=victoria  next trains at a station
//   /api/tfl/near?at=lat,lon                         Tube and DLR stations within 300 m (for stop boards)
//   /api/tfl/station?at=lat,lon                      TfL lines at the station there and its own disruptions
//   /api/tfl/crowding?stop=940GZZLU...               TfL's station busyness: typical by day and 15 minutes, and live
//                                                    (lifts, closures, step-free access) for the departures board
const BASE = 'https://api.tfl.gov.uk';
const MODES = 'tube,dlr,elizabeth-line,overground';
const JOURNEY_MODES = new Set(['tube', 'dlr', 'elizabeth-line', 'overground', 'bus', 'tram', 'river-bus']);
const mem = new Map(); // per-isolate cache: url -> { at, body }

const json = (body, status = 200, maxAge = 30) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${maxAge}` },
});

async function tfl(env, path, ttl) {
  const key = (env.TFL_APP_KEY || '').trim();
  const url = `${BASE}${path}${key ? `${path.includes('?') ? '&' : '?'}app_key=${encodeURIComponent(key)}` : ''}`;
  const hit = mem.get(path);
  if (hit && Date.now() - hit.at < ttl * 1000) return hit.body;
  const r = await fetch(url, { headers: { accept: 'application/json' }, cf: { cacheTtl: ttl, cacheEverything: true } });
  if (!r.ok) throw Object.assign(new Error(`TfL ${r.status}`), { status: r.status });
  const body = await r.json();
  mem.set(path, { at: Date.now(), body });
  if (mem.size > 300) mem.delete(mem.keys().next().value);
  return body;
}

/** Worst current status per line: { id, name, sev (10 = good service), desc, reason } */
export function compactStatus(lines) {
  return (lines || []).map((l) => {
    const st = [...(l.lineStatuses || [])].sort((a, b) => a.statusSeverity - b.statusSeverity)[0] || {};
    return { id: l.id, name: l.name, sev: st.statusSeverity ?? 10, desc: st.statusSeverityDescription || 'Good Service', reason: (st.reason || '').trim() || null };
  });
}

const point = (p) => p && { name: p.commonName || null, id: p.naptanId || p.icsCode || null, plat: p.platformName || null };

/** TfL journeys, simplified: [{ dep, arr, dur, legs: [{ mode, line, lineId, from, to, dep, arr, dur, stops, dirs, summary, notes }] }] */
export function compactJourneys(j) {
  return (j?.journeys || []).slice(0, 3).map((jr) => ({
    dep: jr.startDateTime, arr: jr.arrivalDateTime, dur: jr.duration,
    legs: (jr.legs || []).map((l) => {
      const ro = l.routeOptions?.[0];
      return {
        mode: l.mode?.id || null,
        line: ro?.lineIdentifier?.name || ro?.name || null,
        lineId: ro?.lineIdentifier?.id || null,
        dirs: (ro?.directions || []).filter(Boolean).slice(0, 4),
        dir: (ro?.direction || '').toLowerCase() || null,
        from: point(l.departurePoint),
        to: point(l.arrivalPoint),
        dep: l.departureTime, arr: l.arrivalTime, dur: l.duration,
        stops: Math.max(0, (l.path?.stopPoints?.length || 1) - 1),
        via: (l.path?.stopPoints || []).slice(0, -1).map((x) => x.name || null).filter(Boolean).slice(0, 40),
        m: Number.isFinite(l.distance) ? Math.round(l.distance) : null,
        summary: l.instruction?.summary || null,
        notes: [...new Set((l.disruptions || []).map((d) => (d.description || '').trim()).filter(Boolean))].slice(0, 3),
      };
    }),
  }));
}

export function compactArrivals(list, line) {
  return (list || []).filter((a) => !line || a.lineId === line).sort((a, b) => a.timeToStation - b.timeToStation).slice(0, line ? 24 : 60)
    .map((a) => ({ line: a.lineId, dir: (a.direction || '').toLowerCase() || null, plat: a.platformName || null, dest: a.destinationName || null, towards: a.towards || null, t: a.timeToStation, loc: a.currentLocation || null }));
}

/** TfL's disruptions at a station, simplified and without repeats: [{ type, text, from, to }] */
export function compactStationDisruptions(list) {
  const seen = new Set();
  return (list || []).map((d) => ({ type: d.type || null, text: (d.description || '').replace(/\s+/g, ' ').trim(), from: d.fromDate || null, to: d.toDate || null }))
    .filter((d) => d.text && !seen.has(d.text) && seen.add(d.text)).slice(0, 6);
}

const LATLON = /^-?\d{1,2}\.\d{2,6},-?\d{1,3}\.\d{2,6}$/;

export async function onRequest({ request, env, params }) {
  const path = [].concat(params.path || []).join('/');
  const q = new URL(request.url).searchParams;
  try {
    if (path === 'status') {
      return json(compactStatus(await tfl(env, `/Line/Mode/${MODES}/Status`, 60)), 200, 60);
    }
    if (path === 'journey') {
      const from = q.get('from') || '';
      const to = q.get('to') || '';
      const at = q.get('at') || '';
      if (!LATLON.test(from) || !LATLON.test(to) || !/^\d{12}$/.test(at)) return json({ error: 'bad query' }, 400, 0);
      // Optional modes (e.g. bus,tram for a bus link across London); default: the rail lines
      const want = (q.get('modes') || '').split(',').filter(Boolean);
      if (want.some((m) => !JOURNEY_MODES.has(m))) return json({ error: 'bad modes' }, 400, 0);
      const modes = want.length ? want.join(',') : MODES;
      const p = `/Journey/JourneyResults/${from}/to/${to}?date=${at.slice(0, 8)}&time=${at.slice(8)}&timeIs=Departing&mode=${modes},walking&journeyPreference=leasttime&walkingSpeed=average`;
      return json(compactJourneys(await tfl(env, p, 60)), 200, 60);
    }
    if (path === 'near') {
      const at = q.get('at') || '';
      if (!LATLON.test(at)) return json({ error: 'bad query' }, 400, 0);
      const [lat, lon] = at.split(',');
      const got = await tfl(env, `/StopPoint?lat=${lat}&lon=${lon}&stopTypes=NaptanMetroStation&radius=300&modes=tube,dlr`, 86400);
      return json((got.stopPoints || []).map((x) => ({ id: x.naptanId, name: x.commonName, m: Math.round(x.distance || 0) })).sort((a, b) => a.m - b.m), 200, 86400);
    }
    if (path === 'station') {
      const at = q.get('at') || '';
      if (!LATLON.test(at)) return json({ error: 'bad query' }, 400, 0);
      const [lat, lon] = at.split(',');
      const got = await tfl(env, `/StopPoint?lat=${lat}&lon=${lon}&stopTypes=NaptanMetroStation,NaptanRailStation&radius=250&modes=${MODES}`, 86400);
      const pts = (got.stopPoints || []).filter((x) => (x.distance ?? 0) <= 250).slice(0, 3);
      if (!pts.length) return json({ lines: [], disruptions: [] }, 200, 3600);
      const want = new Set(MODES.split(','));
      const lines = [...new Map(pts.flatMap((x) => (x.lineModeGroups || []).filter((g) => want.has(g.modeName)).flatMap((g) => g.lineIdentifier || []))
        .map((id) => [id, id])).keys()];
      const dis = await tfl(env, `/StopPoint/${pts.map((x) => x.naptanId).join(',')}/Disruption?getFamily=true&flattenResponse=true`, 120).catch(() => []);
      return json({ name: pts[0].commonName || null, lines, disruptions: compactStationDisruptions(dis),
        crowd: pts.find((x) => /^940G/.test(x.naptanId || ''))?.naptanId || null }, 200, 120);
    }
    if (path === 'crowding') {
      const stop = q.get('stop') || '';
      if (!/^[0-9A-Z]{6,16}$/.test(stop)) return json({ error: 'bad query' }, 400, 0);
      // Percentages of the station's baseline (TfL): typical for each 15 minutes of each day, and live now
      const [typ, live] = await Promise.all([
        tfl(env, `/crowding/${stop}`, 86400).catch(() => null),
        tfl(env, `/crowding/${stop}/Live`, 60).catch(() => null),
      ]);
      const d = {};
      for (const x of typ?.daysOfWeek || []) d[x.dayOfWeek] = (x.timeBands || []).map((t) => Math.round((t.percentageOfBaseLine || 0) * 100));
      return json({ d, live: live?.dataAvailable ? { p: Math.round(live.percentageOfBaseline * 100), at: live.timeLocal || null } : null }, 200, 60);
    }
    if (path === 'arrivals') {
      const stop = q.get('stop') || '';
      const line = q.get('line') || '';
      if (!/^[0-9A-Z]{6,16}$/.test(stop) || (line && !/^[a-z-]{2,30}$/.test(line))) return json({ error: 'bad query' }, 400, 0);
      return json(compactArrivals(await tfl(env, `/StopPoint/${stop}/Arrivals`, 20), line), 200, 20);
    }
    return json({ error: 'not found' }, 404, 0);
  } catch (err) {
    return json({ error: err.message }, err.status === 429 ? 429 : 502, 10);
  }
}
