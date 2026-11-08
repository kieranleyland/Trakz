import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEdges, tileEdges, CELL } from '../src/raillines.js';

// Synthetic OSM: a curved main line (an arc) as two ways meeting at node 50, and a branch from node 50
function osm() {
  const els = [];
  const main = [];
  for (let i = 0; i <= 100; i++) {
    const ang = (Math.PI * i) / 100; // half circle, radius ~5 km
    els.push({ type: 'node', id: i, lon: -0.1 + 0.07 * Math.cos(ang), lat: 51.5 + 0.045 * Math.sin(ang) });
    main.push(i);
  }
  els.push({ type: 'way', id: 1000, nodes: main.slice(0, 51) });
  els.push({ type: 'way', id: 1001, nodes: main.slice(50) });
  for (let i = 0; i < 10; i++) els.push({ type: 'node', id: 200 + i, lon: -0.1, lat: 51.545 + 0.003 * (i + 1) });
  els.push({ type: 'way', id: 1002, nodes: [50, ...Array.from({ length: 10 }, (_, i) => 200 + i)] });
  return els;
}

test('rail graph splits ways at junctions and tiles them', () => {
  const edges = buildEdges(osm());
  assert.equal(edges.length, 3);
  assert.ok(edges.every((e) => e.pts.length >= 2));
  const cells = tileEdges(edges);
  assert.ok(cells.size >= 1);
  assert.ok([...cells.keys()].every((k) => /^-?\d+_-?\d+$/.test(k)));
  assert.equal(CELL, 0.2);
});

test('route follows the curved track instead of a straight line', async () => {
  const cells = tileEdges(buildEdges(osm()));
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/rail/index.json')) return new Response(JSON.stringify({ cell: CELL, cells: [...cells.keys()] }));
    const k = /\/rail\/(.+)\.json$/.exec(u)?.[1];
    return cells.has(k) ? new Response(JSON.stringify({ e: cells.get(k) })) : new Response('', { status: 404 });
  };
  const { route, meters } = await import('../public/js/rail.js');
  // From near one end of the arc (angle 10%) to the other side (angle 90%), across the junction
  const p = (i) => { const a = (Math.PI * i) / 100; return [-0.1 + 0.07 * Math.cos(a), 51.5 + 0.045 * Math.sin(a)]; };
  const from = p(10), to = p(90);
  const path = await route(from, to);
  assert.ok(path, 'route found');
  let len = 0;
  for (let i = 1; i < path.length; i++) len += meters(path[i - 1], path[i]);
  const straight = meters(from, to);
  assert.ok(len > straight * 1.3, `follows the arc (${Math.round(len)} m vs straight ${Math.round(straight)} m)`);
  // Every point lies on the circle (allowing simplification tolerance)
  for (const [lon, lat] of path) {
    const r = Math.hypot((lon + 0.1) / 0.07, (lat - 51.5) / 0.045);
    assert.ok(Math.abs(r - 1) < 0.01, 'on track');
  }
  // Starts and ends at the requested points (snapped)
  assert.ok(meters(path[0], from) < 30 && meters(path.at(-1), to) < 30);
  // Off the network: no route
  assert.equal(await route([-0.1, 51.2], to), null);
});
