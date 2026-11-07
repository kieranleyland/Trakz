// Opens the live site, exercises the main flows and saves screenshots (used by the "Screenshot live site" workflow).
const { chromium, devices } = require('playwright');
const fs = require('fs');
(async () => {
  const base = process.argv[2] || 'https://trakz.pages.dev';
  fs.mkdirSync('shots', { recursive: true });
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const errs = [];
  const watch = (p, tag) => {
    p.on('pageerror', (e) => errs.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errs.push(`${tag} console ${m.type()}: ${m.text().slice(0, 200)}`); });
  };
  const p = await b.newPage({ viewport: { width: 1366, height: 860 } });
  watch(p, 'desktop');
  await p.goto(base, { waitUntil: 'networkidle' });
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
  const rows = await p.$$eval('.board-list li.call', (ls) => ls.map((l) => l.innerText.replace(/\s+/g, ' ')));
  console.log('rows:', rows.length, '| with status:', rows.filter((r) => /Departed|Exp|On time|Cancelled/.test(r)).length, '| live:', rows.filter((r) => /live/.test(r)).length);
  console.log(rows.slice(0, 6).join('\n'));
  const live = p.locator('.board-list li.call', { hasText: 'live' }).first();
  if (await live.count()) {
    await live.click();
    await p.waitForTimeout(6000);
    await p.screenshot({ path: 'shots/3-train.png' });
    console.log('train:', (await p.textContent('#panel-body')).replace(/\s+/g, ' ').slice(0, 400));
  }
  // Signals overlay, zoomed in at Clapham Junction
  await p.goto(`${base}/#station/CLJ`, { waitUntil: 'networkidle' });
  await p.waitForTimeout(4000);
  await p.evaluate(() => window.__trakzMap.jumpTo({ center: [-0.1705, 51.4642], zoom: 16 }));
  await p.waitForTimeout(9000);
  await p.screenshot({ path: 'shots/6-signals.png' });

  const m = await b.newPage({ ...devices['Pixel 7'] });
  watch(m, 'mobile');
  await m.goto(`${base}/#station/WIM`, { waitUntil: 'networkidle' });
  await m.waitForTimeout(9000);
  await m.screenshot({ path: 'shots/4-mobile-board.png' });
  await m.goto(`${base}/`, { waitUntil: 'networkidle' });
  await m.waitForTimeout(6000);
  await m.screenshot({ path: 'shots/5-mobile-home.png' });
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
