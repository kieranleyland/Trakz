// Prints the shape of TfL Unified API answers used for live Tube connections. Optional TFL_APP_KEY.
const key = (process.env.TFL_APP_KEY || '').trim();
const q = (u) => `https://api.tfl.gov.uk${u}${u.includes('?') ? '&' : '?'}${key ? `app_key=${encodeURIComponent(key)}` : ''}`;
const get = async (u) => { const r = await fetch(q(u)); console.log(`== ${u.split('?')[0]} -> ${r.status}`); return r.ok ? r.json() : r.text().then((t) => { console.log(t.slice(0, 300)); return null; }); };
const trim = (o, d = 0) => (d > 5 ? '…' : Array.isArray(o) ? o.slice(0, 2).map((x) => trim(x, d + 1)) : o && typeof o === 'object'
  ? Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith('$')).map(([k, v]) => [k, trim(v, d + 1)])) : o);
const j = await get('/Journey/JourneyResults/51.5320,-0.1233/to/51.5031,-0.1132?mode=tube,dlr,elizabeth-line,overground,walking&journeyPreference=leasttime');
if (j) {
  console.log('journeys:', j.journeys?.length, 'lines:', JSON.stringify(trim(j.lines)).slice(0, 1500));
  const jr = j.journeys?.[0];
  console.log(JSON.stringify({ start: jr.startDateTime, arr: jr.arrivalDateTime, dur: jr.duration }));
  for (const l of jr.legs) console.log(JSON.stringify(trim({ duration: l.duration, dep: l.departureTime, arr: l.arrivalTime, mode: l.mode?.id, summary: l.instruction?.summary, ro: l.routeOptions, dp: l.departurePoint, ap: l.arrivalPoint, stops: l.path?.stopPoints?.length, isDisrupted: l.isDisrupted, disruptions: l.disruptions?.length, planned: l.plannedWorks?.length })).slice(0, 2500));
}
const a = await get('/StopPoint/940GZZLUKSX/Arrivals');
if (a) {
  console.log('arrivals:', a.length);
  for (const x of a.filter((x) => x.lineId === 'northern').slice(0, 6)) console.log(JSON.stringify({ line: x.lineId, plat: x.platformName, dir: x.direction, dest: x.destinationName, towards: x.towards, t: x.timeToStation, cl: x.currentLocation }));
}
const s = await get('/Line/Mode/tube,dlr,elizabeth-line,overground/Status');
if (s) for (const l of s.slice(0, 20)) console.log(l.id, '|', l.name, '|', l.lineStatuses.map((x) => `${x.statusSeverity} ${x.statusSeverityDescription}: ${(x.reason || '').slice(0, 80)}`).join(' ; '));
