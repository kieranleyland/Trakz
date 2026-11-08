// Diagnostic: fetch GB running lines from Overpass and report size, timing and tiling stats.
import fs from 'node:fs/promises';
import { fetchRailRaw, buildEdges, tileEdges } from '../src/raillines.js';

let t = Date.now();
const raw = await fetchRailRaw({ log: console.log, budgetMs: 90 * 60_000 });
const els = raw.elements || [];
const ways = els.filter((e) => e.type === 'way').length;
console.log(`overpass: ${((Date.now() - t) / 1000).toFixed(0)} s, ${els.length} elements (${ways} ways), remark: ${raw.remark || 'none'}`);
t = Date.now();
const edges = buildEdges(els);
const cells = tileEdges(edges);
let bytes = 0;
let maxCell = 0;
for (const list of cells.values()) { const n = JSON.stringify({ e: list }).length; bytes += n; maxCell = Math.max(maxCell, n); }
const pts = edges.reduce((s, e) => s + e.pts.length, 0);
console.log(`graph: ${edges.length} edges, ${pts} points after simplification, ${cells.size} cells, ${(bytes / 1e6).toFixed(1)} MB total, largest cell ${(maxCell / 1e3).toFixed(0)} KB, ${((Date.now() - t) / 1000).toFixed(1)} s`);
const usage = {};
for (const e of els) if (e.type === 'way') { const u = e.tags?.usage || (e.tags?.service ? `service=${e.tags.service}` : 'none'); usage[u] = (usage[u] || 0) + 1; }
console.log('usage:', JSON.stringify(usage));
await fs.writeFile('/tmp/rail.json', JSON.stringify(els));
console.log('raw MB:', ((await fs.stat('/tmp/rail.json')).size / 1e6).toFixed(0));
