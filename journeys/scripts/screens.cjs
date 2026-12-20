// Screenshots of the live site (phone and desktop, light and dark) for reviewing designs.
// Run by .github/workflows/screens.yml; pictures go to the `screenshots` branch.
const { chromium, devices } = require('playwright');
const BASE = process.env.BASE || 'https://trakz-journeys.pages.dev';
const ROUTE = process.env.ROUTE || 'EUS/MAN';
const OUT = process.env.OUT || 'shots';

(async () => {
  const b = await chromium.launch();
  const runs = [
    ['desktop-light', { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }, 'light'],
    ['desktop-dark', { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }, 'dark'],
    ['phone-light', { ...devices['Pixel 7'] }, 'light'],
    ['phone-dark', { ...devices['Pixel 7'] }, 'dark'],
  ];
  for (const [name, opts, mode] of runs) {
    const p = await b.newPage(opts);
    p.on('pageerror', (e) => console.log(name, 'page error:', e.message));
    await p.addInitScript((m) => { localStorage.setItem('trakz.design', '"lists"'); localStorage.setItem('trakz.mode', JSON.stringify(m)); }, mode);
    const shot = async (what) => { await p.screenshot({ path: `${OUT}/${name}-${what}.png` }); console.log(name, what); };
    try {
      // Home: greeting and Your day for two favourites
      await p.goto(`${BASE}/#home`, { waitUntil: 'networkidle' });
      await p.evaluate(() => localStorage.setItem('trakz.favRoutes', JSON.stringify([{ from: 'WAT', to: 'BMH' }, { from: 'LST', to: 'ELY' }])));
      await p.reload({ waitUntil: 'networkidle' });
      await p.waitForTimeout(5000);
      await p.locator('.jp-yday').scrollIntoViewIfNeeded().catch(() => {});
      await shot('0-home');
      console.log(name, 'your day', await p.evaluate(() => [...document.querySelectorAll('.jp-yday li')].map((li) => `${li.className}: ${li.textContent.replace(/\s+/g, ' ').trim()}`)));
      await p.goto(`${BASE}/#route/${ROUTE}`, { waitUntil: 'networkidle' });
      await p.waitForSelector('.conn', { timeout: 30000 });
      await p.waitForTimeout(2500);
      await shot('1-search');
      // A train that is running now, if any (its live position shows on the map), else the first
      const conns = p.locator('.conn');
      await conns.first().click();
      await p.waitForTimeout(6000);
      await shot('2-connection');
      if (name.startsWith('phone')) {
        await p.click('[data-act="jmap"]');
        await p.waitForTimeout(6000);
        await shot('3-journey-map');
        await p.click('[data-act="jmap-back"]');
        await p.waitForTimeout(800);
      }
      await p.locator('[data-info]').first().click();
      await p.waitForTimeout(6000);
      await shot('4-journey-info');
      if (name.startsWith('phone')) {
        await p.click('header [data-tab="map"]');
        await p.waitForTimeout(6000);
        await shot('5-map');
      }
      // Departures board at the first station, then its arrivals
      const crs = ROUTE.split('/')[0];
      await p.goto(`${BASE}/#board/${crs}`, { waitUntil: 'networkidle' });
      await p.waitForSelector('.bd-row', { timeout: 30000 });
      await p.waitForTimeout(4000);
      await shot('6-departures');
      await p.locator('[data-row]').nth(1).click();
      await p.waitForSelector('.db-calls li', { timeout: 30000 });
      await p.waitForTimeout(3000);
      await shot('7b-train-info');
      await p.click('[data-act="info-back"]');
      await p.waitForSelector('.bd-row', { timeout: 30000 });
      await p.click('[data-view="arr"]');
      await p.waitForTimeout(4000);
      await shot('8-arrivals');
      // Everything: passing trains, freight and not in service
      await p.click('[data-view="dep"]');
      await p.click('[data-panel="filter"]');
      for (const k of ['pass', 'freight', 'ecs']) await p.click(`.bd-tog:has([data-show="${k}"])`);
      await p.waitForTimeout(5000);
      await shot('9-board-everything');
      console.log(name, 'board', await p.evaluate(() => ({ rows: document.querySelectorAll('.bd-row').length, other: document.querySelectorAll('.bd-row.other').length, tags: [...new Set([...document.querySelectorAll('.bd-tag')].map((x) => x.textContent))] })));
      console.log(name, await p.evaluate(() => ({ stops: document.querySelectorAll('.tm-stop').length, train: !!document.querySelector('.tm-train'), note: document.querySelector('.tm-note')?.textContent || '' })));
    } catch (e) {
      console.log(name, 'failed:', e.message.split('\n')[0]);
      await shot('error').catch(() => {});
    }
    await p.close();
  }
  await b.close();
})();
