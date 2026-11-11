// Prints everything the live site knows about trains with a headcode:
// map entries, TRUST details (incl. cancellation point), live lookup and timetable entry.
// Usage: node scripts/inspect-train.mjs 2H42 [https://trakz.pages.dev]
const hc = (process.argv[2] || '').toUpperCase();
const base = process.argv[3] || 'https://trakz.pages.dev';
const j = (u) => fetch(`${base}${u}`).then((r) => (r.ok ? r.json() : null));
const [{ trains }, idx] = await Promise.all([j('/api/trains'), j('/tt/index.json')]);
const mine = trains.filter((t) => t.descr === hc);
console.log(`${mine.length} map entr${mine.length === 1 ? 'y' : 'ies'} for ${hc}`);
for (const t of mine) {
  console.log(JSON.stringify({ id: t.id, precision: t.precision, location: t.location, signal: t.signal, details: t.details }));
  if (t.details?.trainId) {
    const live = await j(`/api/trust?keys=${encodeURIComponent(`id:${t.details.trainId}`)}`);
    const l = Object.values(live || {})[0];
    if (l) console.log('  live:', JSON.stringify({ ...l, seen: Object.keys(l.seen || {}).length + ' stations' }));
  }
}
console.log('timetable dates:', idx?.dates);
for (const date of idx?.dates || []) {
  const hcIndex = await j(`/tt/${date}/hc.json`);
  for (const [uid, start, end] of hcIndex?.[hc] || []) {
    const bucket = await j(`/tt/${date}/uid/${uid.slice(0, 2)}.json`);
    const s = bucket?.[uid];
    if (!s) continue;
    const fmt = (m) => (m === null ? '' : `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
    console.log(`${date} ${uid} ${s.atoc} flags=${s.flags || '-'}: ${s.calls.map((c) => `${c[0]} ${fmt(c[3] ?? c[2])}`).join(', ')}`);
    const live = await j(`/api/trust?keys=${encodeURIComponent(`${uid}@${date}`)}`);
    const l = live?.[`${uid}@${date}`];
    if (l) console.log('  live by uid:', JSON.stringify({ ...l, seen: Object.keys(l.seen || {}).length + ' stations' }));
    void start; void end;
  }
}
