// The live map zoomed in on London, light and dark, desktop and phone: for checking train labels and the look.
const { chromium, devices } = require('playwright');
const fs = require('fs');
(async () => {
  const base = process.argv[2] || 'https://trakz.pages.dev';
  fs.mkdirSync('shots', { recursive: true });
  const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  const b = await chromium.launch({ args }).catch(() => chromium.launch({ args, channel: 'chrome' }));
  const shots = [
    ['desktop-light', { viewport: { width: 1366, height: 860 } }, 'light'],
    ['desktop-dark', { viewport: { width: 1366, height: 860 } }, 'dark'],
    ['phone-light', { ...devices['Pixel 7'] }, 'light'],
  ];
  for (const [name, ctx, mode] of shots) {
    const c = await b.newContext(ctx);
    const p = await c.newPage();
    p.on('pageerror', (e) => console.log(name, 'pageerror', e.message));
    await p.goto(`${base}/?mode=${mode}`, { waitUntil: 'load', timeout: 60_000 });
    await p.waitForTimeout(6000);
    await p.screenshot({ path: `shots/${name}-home.png` });
    await p.evaluate(() => window.__trakzMap.jumpTo({ center: [-0.125, 51.515], zoom: 12.6 }));
    await p.waitForTimeout(9000);
    await p.screenshot({ path: `shots/${name}-labels.png` });
    await c.close();
  }
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
