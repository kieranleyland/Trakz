// Measures how long the live site takes to show trains (desktop, and a phone with a 4x slower CPU).
const { chromium, devices } = require('playwright');
(async () => {
  const base = process.argv[2] || 'https://trakz.pages.dev';
  const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  const b = await chromium.launch({ args }).catch(() => chromium.launch({ args, channel: 'chrome' }));
  for (const [label, opts, cpu] of [['desktop', { viewport: { width: 1366, height: 860 } }, 1], ['phone (4x slower CPU)', { ...devices['Pixel 7'] }, 4]]) {
    const ctx = await b.newContext(opts);
    const p = await ctx.newPage();
    const cdp = await ctx.newCDPSession(p);
    if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
    const t0 = Date.now();
    const marks = {};
    p.on('request', (r) => { const u = r.url(); if (u.includes('/api/map')) marks.mapRequested ??= Date.now() - t0; });
    p.on('response', (r) => { const u = r.url(); if (u.includes('/api/map')) marks.mapResponse ??= Date.now() - t0; if (u.includes('/ws')) marks.ws ??= Date.now() - t0; });
    await p.goto(base, { waitUntil: 'domcontentloaded' });
    marks.domReady = Date.now() - t0;
    // Wait for trains to be drawn
    for (let i = 0; i < 240; i++) {
      const n = await p.evaluate(() => window.__trakzMap?.getSource('trains')?._data?.features?.length || 0).catch(() => 0);
      if (!marks.mapStyle && await p.evaluate(() => Boolean(window.__trakzMap?.isStyleLoaded())).catch(() => false)) marks.mapStyle = Date.now() - t0;
      if (n > 0 && !marks.firstTrains) { marks.firstTrains = Date.now() - t0; marks.trains = n; }
      if (marks.firstTrains) break;
      await p.waitForTimeout(250);
    }
    // Long tasks over the next 10 s (main-thread jank)
    const jank = await p.evaluate(() => new Promise((res) => {
      let total = 0, n = 0, worst = 0;
      new PerformanceObserver((l) => { for (const e of l.getEntries()) { total += e.duration; n++; worst = Math.max(worst, e.duration); } }).observe({ type: 'longtask', buffered: true });
      setTimeout(() => res({ longTasks: n, longTaskMs: Math.round(total), worstMs: Math.round(worst) }), 10000);
    }));
    const ours = await p.evaluate(() => {
      const q = window.__trakzPerf || {};
      return { refreshes: q.refreshes, refreshMs: Math.round(q.refreshMs || 0), animFrames: q.frames, animMs: Math.round(q.frameMs || 0) };
    });
    const res = await p.evaluate(() => performance.getEntriesByType('resource').filter((e) => e.duration > 300).map((e) => `${new URL(e.name).pathname.slice(0, 40)} ${Math.round(e.startTime)}+${Math.round(e.duration)}ms`).slice(0, 12));
    console.log(`== ${label}: ${JSON.stringify(marks)}`);
    console.log(`   main thread over the next 10 s: ${JSON.stringify(jank)}`);
    console.log(`   of which our map code (since load): ${JSON.stringify(ours)}`);
    console.log(`   slow requests: ${res.join(' | ')}`);
    await ctx.close();
  }
  await b.close();
})();
