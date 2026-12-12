// Checks Transitous (MOTIS, open public transport routing) for usage terms and the plan API shape,
// to see whether it can provide bus and tram transfers between rail stations outside London.
const UA = { 'user-agent': 'trakz-probe/1.0 (hobby UK train app; github.com/kieranleyland/trakz)' };
const text = async (u) => {
  try {
    const r = await fetch(u, { headers: UA });
    const t = await r.text();
    console.log(`== ${u} -> ${r.status} ${r.headers.get('content-type') || ''} (${t.length} bytes)`);
    return r.ok ? t : null;
  } catch (e) { console.log(`== ${u} -> ${e.message}`); return null; }
};
const plain = (h) => h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/g, ' ').replace(/\s+/g, ' ');
// Usage terms: print sentences mentioning the API, limits, terms or licences
for (const u of ['https://transitous.org/', 'https://transitous.org/api/', 'https://transitous.org/doc/', 'https://transitous.org/sources/', 'https://github.com/public-transport/transitous/blob/main/README.md']) {
  const h = await text(u);
  if (!h) continue;
  const p = plain(h);
  const hits = p.split(/(?<=[.!?])\s+/).filter((s) => /\b(api|rate|limit|terms|usage|licen[cs]e|attribution|commercial|fair|contact|user.agent)\b/i.test(s) && s.length < 400);
  console.log(hits.slice(0, 25).map((s) => '  - ' + s.trim()).join('\n'));
}
// Plan API: Manchester Piccadilly -> Manchester Victoria, an hour from now
const time = new Date(Date.now() + 3600_000).toISOString();
for (const v of ['v5', 'v4', 'v3', 'v2', 'v1']) {
  const u = `https://api.transitous.org/api/${v}/plan?fromPlace=53.4774,-2.2309&toPlace=53.4875,-2.2423&time=${encodeURIComponent(time)}`;
  const t = await text(u);
  if (!t) continue;
  let j; try { j = JSON.parse(t); } catch { console.log(t.slice(0, 300)); continue; }
  console.log('keys:', Object.keys(j).join(', '));
  for (const it of (j.itineraries || []).slice(0, 3)) {
    console.log(JSON.stringify({ start: it.startTime, end: it.endTime, dur: it.duration, transfers: it.transfers,
      legs: it.legs?.map((l) => ({ mode: l.mode, route: l.routeShortName, agency: l.agencyName, from: l.from?.name, to: l.to?.name, dep: l.startTime, arr: l.endTime, rt: l.realTime, head: l.headsign })) }));
  }
  break;
}
