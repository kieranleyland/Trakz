// Opens the live site, exercises the main flows and saves screenshots (used by the "Screenshot live site" workflow).
const { chromium, devices } = require('playwright');
const fs = require('fs');
(async () => {
  const base = process.argv[2] || 'https://trakz.pages.dev';
  fs.mkdirSync('shots', { recursive: true });
  const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  const b = await chromium.launch({ args }).catch(() => chromium.launch({ args, channel: 'chrome' }));
  const errs = [];
  const watch = (p, tag) => {
    p.on('pageerror', (e) => errs.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errs.push(`${tag} console ${m.type()}: ${m.text().slice(0, 200)}`); });
  };
  const p = await b.newPage({ viewport: { width: 1366, height: 860 } });
  watch(p, 'desktop');
  await p.goto(base, { waitUntil: 'load', timeout: 60_000 });
  await p.waitForTimeout(8000);
  await p.screenshot({ path: 'shots/1-home.png' });
  console.log('status:', (await p.textContent('#statuspill')).trim());
  console.log('banner:', await p.isVisible('#banner') ? await p.textContent('#banner') : 'none');
  await p.fill('#search input', 'Clapham Junction');
  await p.waitForTimeout(500);
  await p.keyboard.press('Enter');
  await p.waitForTimeout(9000);
  await p.screenshot({ path: 'shots/2-board.png' });
  console.log('board:', (await p.textContent('.panel-top')).replace(/\s+/g, ' ').trim());
  const rows = await p.$$eval('.ldb tr.call', (ls) => ls.map((l) => (l.querySelector('.livedot') ? 'live ' : '') + l.innerText.replace(/\s+/g, ' ')));
  console.log('rows:', rows.length, '| with status:', rows.filter((r) => /Departed|Exp|On time|Cancelled/.test(r)).length, '| live:', rows.filter((r) => /live/.test(r)).length);
  console.log(rows.slice(0, 6).join('\n'));
  const live = p.locator('.ldb tr.call:has(.livedot) td.hcode').first();
  if (await live.count()) {
    await live.click();
    await p.waitForTimeout(6000);
    await p.screenshot({ path: 'shots/3-train.png' });
    console.log('train:', (await p.textContent('#panel-body')).replace(/\s+/g, ' ').slice(0, 400));
  }
  // Route finder: direct trains Cambridge -> London Kings Cross
  await p.goto(`${base}/#route/CBG/KGX`, { waitUntil: 'load', timeout: 60_000 });
  await p.waitForTimeout(9000);
  await p.screenshot({ path: 'shots/10-route.png', timeout: 90_000 });
  console.log('route:', JSON.stringify(await p.evaluate(() => {
    const rows = [...document.querySelectorAll('.jp-list li.conn')];
    return { rows: rows.length, live: rows.filter((r) => r.querySelector('.rt')).length, tube: rows.filter((r) => r.querySelector('.tchip.tube')).length, sample: rows.slice(0, 4).map((r) => r.innerText.replace(/\s+/g, ' ')) };
  })));
  // A journey that needs a change: Cambridge -> Brighton
  await p.goto(`${base}/#route/CBG/BTN`, { waitUntil: 'load', timeout: 60_000 });
  await p.waitForTimeout(15000);
  console.log('route change:', JSON.stringify(await p.evaluate(() => [...document.querySelectorAll('.jp-list li.conn')].slice(0, 6).map((r) => r.innerText.replace(/\s+/g, ' ')))));
  // Across London by Tube: Cambridge -> Waterloo, open a Tube connection
  await p.goto(`${base}/#route/CBG/WAT`, { waitUntil: 'load', timeout: 60_000 });
  await p.waitForTimeout(15000);
  console.log('route CBG-WAT:', JSON.stringify(await p.evaluate(() => [...document.querySelectorAll('.jp-list li.conn')].slice(0, 5).map((r) => r.innerText.replace(/\s+/g, ' ')))));
  const tc = p.locator('.conn:has(.tchip.tube)').first();
  if (await tc.count()) {
    await tc.click();
    await p.waitForTimeout(800);
    console.log('tube detail:', (await p.textContent('.tl')).replace(/\s+/g, ' ').slice(0, 500));
  }
  await p.screenshot({ path: 'shots/12-route-change.png', timeout: 90_000 });
  await p.goto(`${base}/#route/CBG/LDS`, { waitUntil: 'load', timeout: 60_000 });
  await p.waitForTimeout(15000);
  console.log('route CBG-LDS:', JSON.stringify(await p.evaluate(() => [...document.querySelectorAll('.jp-list li.conn')].slice(0, 5).map((r) => r.innerText.replace(/\s+/g, ' ')))));
  await p.goto(base, { waitUntil: 'load', timeout: 60_000 });
  await p.waitForTimeout(7000);
  await p.screenshot({ path: 'shots/11-desktop-home.png' });
  console.log('near:', await p.$$eval('.near-card', (cs) => cs.map((c) => c.innerText.replace(/\s+/g, ' ')).slice(0, 4)));
  // Signals overlay: turn it on, then jump to a busy area that has numbered signals in OpenStreetMap
  const sp = await b.newPage({ viewport: { width: 1366, height: 860 } });
  watch(sp, 'signals');
  await sp.addInitScript(() => localStorage.setItem('trakz.overlay.signals', 'true'));
  await sp.goto(base, { waitUntil: 'load', timeout: 60_000 });
  await sp.waitForTimeout(5000);
  const target = await sp.evaluate(async () => {
    const fc = await (await fetch('/data/signals.json')).json();
    const cells = new Map();
    for (const f of fc.features) {
      if (!f.properties.r) continue;
      const k = f.geometry.coordinates.map((v) => Math.round(v * 50)).join(',');
      cells.set(k, (cells.get(k) || []).concat([f.geometry.coordinates]));
    }
    const best = [...cells.values()].sort((a, b) => b.length - a.length)[0];
    return { total: fc.features.length, center: best[0], n: best.length };
  });
  console.log('signals file:', target.total, 'features; densest cell has', target.n);
  await sp.evaluate((c) => window.__trakzMap.jumpTo({ center: c, zoom: 15.5 }), target.center);
  await sp.waitForTimeout(8000);
  console.log('signals rendered:', await sp.evaluate(() => window.__trakzMap.queryRenderedFeatures({ layers: ['signals'] }).length));
  await sp.screenshot({ path: 'shots/6-signals.png' });

  // Follow-the-line check: select a moving train with a mapped position and watch its trail
  const tp = await b.newPage({ viewport: { width: 1366, height: 860 } });
  watch(tp, 'rail');
  await tp.goto(base, { waitUntil: 'load', timeout: 60_000 });
  const railCells = await tp.evaluate(async () => (await (await fetch('/rail/index.json')).json()).cells.length).catch(() => 0);
  console.log('rail tiles:', railCells);
  const pick = await tp.evaluate(async () => {
    const { trains } = await (await fetch('/api/trains')).json();
    const moving = trains.filter((t) => t.lat !== null && ['berth', 'signal', 'estimated'].includes(t.precision) && t.history?.length >= 3);
    moving.sort((x, y) => y.history.length - x.history.length);
    return moving[0] ? { id: moving[0].id, hist: moving[0].history.length } : null;
  });
  if (pick) {
    await tp.goto(`${base}/#train/${encodeURIComponent(pick.id)}`, { waitUntil: 'load', timeout: 60_000 });
    await tp.waitForTimeout(15000);
    const trail = await tp.evaluate(() => window.__trakzMap.getSource('trail')?._data?.features?.[0]?.geometry?.coordinates?.length || 0);
    console.log(`train ${pick.id}: ${pick.hist} positions in history -> trail drawn with ${trail} points (more points = following the track)`);
    await tp.screenshot({ path: 'shots/7-follow-line.png', timeout: 90_000 });
  }

  for (const pg of [p, sp, tp]) await pg.close().catch(() => {});
  const m = await b.newPage({ ...devices['Pixel 7'] });
  watch(m, 'mobile');
  await m.goto(`${base}/#station/${process.env.SHOT_CRS || 'CBG'}`, { waitUntil: 'load', timeout: 60_000 });
  await m.waitForTimeout(9000);
  // Board summary: statuses, live platforms, reasons and disruption notices
  console.log('board:', JSON.stringify(await m.evaluate(() => {
    const rows = [...document.querySelectorAll('.ldb tr.call')];
    return {
      overdue: rows.filter((r) => r.querySelector('.od')?.textContent.trim()).length,
      rows: rows.length,
      withStatus: rows.filter((r) => r.querySelector('.e .st')).length,
      reasons: rows.filter((r) => r.querySelector('.reason')).length,
      platChanges: rows.filter((r) => r.querySelector('.plat.changed')).length,
      notices: document.querySelectorAll('.disruption p').length,
      sample: rows.slice(0, 40).map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent.trim()).join(' | ')).filter((x) => /:\d\d|Delayed|Cancelled/.test(x)).slice(0, 8),
    };
  })));
  await m.screenshot({ path: 'shots/4-mobile-board.png', timeout: 90_000 });
  const mlive = m.locator('.ldb tr.call:has(.livedot) td.hcode').first();
  if (await mlive.count()) {
    await mlive.click();
    await m.waitForTimeout(7000);
    await m.screenshot({ path: 'shots/9-mobile-train.png', timeout: 90_000 });
    console.log('mobile train:', (await m.textContent('#panel-body')).replace(/\s+/g, ' ').slice(0, 300));
  }
  await m.goto(`${base}/`, { waitUntil: 'load', timeout: 60_000 });
  await m.waitForTimeout(6000);
  await m.screenshot({ path: 'shots/5-mobile-home.png', timeout: 90_000 });
  // A train with formation data (GWR publishes coach loading): open it from the Paddington board
  await m.goto(`${base}/#station/PAD`, { waitUntil: 'load', timeout: 60_000 });
  await m.waitForTimeout(9000);
  const rowsWithCoaches = await m.locator('.ldb tr.call:has(.livedot)').count();
  console.log('PAD rows with coach counts:', rowsWithCoaches);
  if (rowsWithCoaches) {
    for (let k = 0; k < Math.min(rowsWithCoaches, 6); k++) {
      await m.locator('.ldb tr.call:has(.livedot) td.hcode').nth(k).click();
      await m.waitForTimeout(5000);
      const facts = await m.evaluate(() => ({ facts: document.querySelector('.train-facts')?.innerText, coaches: document.querySelectorAll('.formation .coach').length }));
      console.log('train facts:', JSON.stringify(facts));
      if (facts.coaches) {
        await m.locator('.formation').scrollIntoViewIfNeeded().catch(() => {});
        await m.screenshot({ path: 'shots/8-train-formation.png', timeout: 90_000 });
        break;
      }
      await m.goBack().catch(() => {});
      await m.waitForTimeout(3000);
    }
  }
  console.log('errors:\n' + [...new Set(errs)].slice(0, 25).join('\n'));
  // Also print screenshots into the log as JPEG/base64 (artifacts are not always downloadable)
  const q = await b.newPage();
  for (const f of fs.readdirSync('shots').filter((x) => x.endsWith('.png')).sort()) {
    const data = fs.readFileSync(`shots/${f}`).toString('base64');
    await q.setContent(`<img id=i src="data:image/png;base64,${data}">`);
    const jpg = await q.locator('#i').screenshot({ type: 'jpeg', quality: 60 });
    const b64 = jpg.toString('base64');
    for (let i = 0; i < b64.length; i += 8000) console.log(`IMG ${f} ${i / 8000} ${b64.slice(i, i + 8000)}`);
  }
  await b.close();
})();
