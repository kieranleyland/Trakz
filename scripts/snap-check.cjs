// Opens the live site, zooms to a sample of trains and compares where each is drawn with the
// nearest point on the track (and with its raw position). Usage: node scripts/snap-check.cjs [base] [headcode]
const { chromium } = require('playwright');
(async () => {
  const base = process.argv[2] || 'https://trakz.pages.dev';
  const want = (process.argv[3] || '').toUpperCase();
  const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  const b = await chromium.launch({ args }).catch(() => chromium.launch({ args, channel: 'chrome' }));
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  p.on('pageerror', (e) => console.log('pageerror', e.message));
  await p.goto(base, { waitUntil: 'networkidle' });
  await p.waitForTimeout(8000);
  const res = await p.evaluate(async (want) => {
    const { getMap } = await import('/js/map.js');
    const { state } = await import('/js/state.js');
    const { snapPoint, meters } = await import('/js/rail.js');
    const map = getMap();
    const all = [...state.trains.values()].filter((t) => t.lat !== null && t.lat !== undefined);
    const pick = [];
    for (const prec of ['berth', 'estimated', 'approx', 'report', 'origin', 'signal']) pick.push(...all.filter((t) => t.precision === prec).slice(0, prec === 'estimated' ? 20 : 4));
    if (want) pick.unshift(...all.filter((t) => t.descr === want));
    const out = [];
    for (const t of pick) {
      map.jumpTo({ center: [t.lon, t.lat], zoom: 14 });
      await new Promise((r) => setTimeout(r, 900));
      map.panBy([30, 0], { duration: 0 }); // a second move while trains are settling onto the track
      await new Promise((r) => setTimeout(r, 3500));
      const f = map.querySourceFeatures('trains').find((x) => x.properties.id === t.id);
      const drawn = f?.geometry?.coordinates;
      const raw = [t.lon, t.lat];
      const snap400 = await snapPoint(raw, 400);
      const snap3k = await snapPoint(raw, 3000);
      const onTrack = drawn ? await snapPoint(drawn, 3000) : null;
      out.push({
        descr: t.descr, prec: t.precision, loc: t.location, raw2track: snap3k ? Math.round(meters(raw, snap3k)) : null,
        drawn2track: drawn && onTrack ? Math.round(meters(drawn, onTrack)) : null,
        drawn2raw: drawn ? Math.round(meters(drawn, raw)) : null, snapped400: Boolean(snap400), found: Boolean(drawn),
      });
    }
    return out;
  }, want);
  for (const r of res) console.log(JSON.stringify(r));
  const est = res.filter((r) => r.prec === 'estimated' && r.found);
  console.log(`estimated: ${est.length} drawn, ${est.filter((r) => r.drawn2track <= 5).length} on the track (within 5 m), ${est.filter((r) => r.drawn2track > 25).length} more than 25 m off`);
  await b.close();
})();
