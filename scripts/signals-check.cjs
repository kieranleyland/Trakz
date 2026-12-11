// Turns on the Signals switch like a user would, then counts signals drawn at a few places.
const { chromium, devices } = require('playwright');
(async () => {
  const base = process.argv[2] || 'https://trakz.pages.dev';
  const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  const b = await chromium.launch({ args }).catch(() => chromium.launch({ args, channel: 'chrome' }));
  for (const [label, opts] of [['desktop', { viewport: { width: 1366, height: 860 } }], ['phone', { ...devices['Pixel 7'] }]]) {
    const p = await b.newPage(opts);
    const errs = [];
    p.on('pageerror', (e) => errs.push(e.message));
    await p.goto(base, { waitUntil: 'networkidle' });
    await p.waitForTimeout(3000);
    if (label === 'phone') { await p.click('#handle'); await p.waitForTimeout(500); await p.click('#handle'); await p.waitForTimeout(500); }
    const sw = p.locator('input[data-overlay="signals"]');
    console.log(`== ${label}: switch visible=${await sw.isVisible()} checked(before)=${await sw.isChecked()}`);
    await p.locator('label.switch', { has: sw }).click();
    await p.waitForTimeout(1500);
    const st = await p.evaluate(() => {
      const m = window.__trakzMap;
      return { checked: document.querySelector('input[data-overlay="signals"]').checked, visibility: m.getLayoutProperty('signals', 'visibility'), stored: localStorage.getItem('trakz.overlay.signals'), sourceFeatures: m.getSource('signals')?._data?.features?.length ?? null };
    });
    console.log(`   after tapping: ${JSON.stringify(st)}`);
    for (const [name, c] of [['Birmingham New Street', [-1.899, 52.4778]], ['London Liverpool Street', [-0.0817, 51.5179]], ['Cambridge', [0.1373, 52.1943]], ['Clapham Junction', [-0.1705, 51.4642]], ['Bishops Stortford', [0.1648, 51.8667]]]) {
      for (const z of [12, 14]) {
        await p.evaluate(([cc, zz]) => window.__trakzMap.jumpTo({ center: cc, zoom: zz }), [c, z]);
        await p.waitForTimeout(2500);
        const n = await p.evaluate(() => window.__trakzMap.queryRenderedFeatures({ layers: ['signals'] }).length);
        console.log(`   ${name} z${z}: ${n} signals drawn`);
      }
    }
    console.log('   errors:', errs);
    await p.close();
  }
  // How the 8,600 mapped signals are spread over GB (100 km squares)
  const p = await b.newPage();
  await p.goto(base);
  const spread = await p.evaluate(async () => {
    const fc = await (await fetch('/data/signals.json')).json();
    const cells = {};
    for (const f of fc.features) { const [lo, la] = f.geometry.coordinates; const k = `${Math.floor(la)},${Math.floor(lo)}`; cells[k] = (cells[k] || 0) + 1; }
    return Object.entries(cells).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `${k}:${v}`).join(' ');
  });
  console.log('signals per 1-degree square (lat,lon:count):', spread);
  await b.close();
})();
