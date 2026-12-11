// Side-view drawing of a train: one carriage per coach, a driving cab at each end of every unit,
// windows, doors, first-class band, how busy each coach is, toilets and unit numbers.

// Rough operator colours: [body, accent (doors and lower band)]
const LIVERIES = {
  GN: ['#F4F6F8', '#1E3A8A'], TL: ['#F4F6F8', '#C0267A'], LE: ['#F4F6F8', '#C8102E'], GW: ['#0F3D2E', '#D9DDD4'],
  XR: ['#5B3F9A', '#EDE9FE'], SW: ['#23356B', '#D9DDE6'], SN: ['#F4F6F8', '#2E7D32'], SE: ['#F4F6F8', '#1E40AF'],
  NT: ['#2B2E5E', '#B9BCD6'], SR: ['#1F2A5A', '#E8EAF2'], VT: ['#1F2937', '#14A5C9'], GR: ['#F4F6F8', '#B91C1C'],
  XC: ['#4B2E39', '#C9A9B2'], TP: ['#1D4ED8', '#DCE6FB'], EM: ['#4C1D95', '#E4DAF7'], LO: ['#F4F6F8', '#EA6A1C'],
  CC: ['#F4F6F8', '#7C3AED'], CH: ['#F4F6F8', '#2563EB'], AW: ['#B91C1C', '#F4F6F8'], ME: ['#F2C230', '#2B2B2B'],
  LM: ['#E8E8E8', '#E5731F'], HX: ['#4C1D95', '#DDD6FE'], GX: ['#B91C1C', '#F4F6F8'], LD: ['#1D4ED8', '#E0E7FF'],
  GC: ['#1A1A1A', '#E5731F'], HT: ['#1E40AF', '#E0E7FF'], CS: ['#1F3B4D', '#D9C7A0'], IL: ['#F4F6F8', '#2563EB'],
};
const DEFAULT = ['#E5E7EB', '#6B7280'];
export const liveryOf = (op) => LIVERIES[op] || DEFAULT;

const W = 64;        // coach length
const H = 30;        // body height
const GAP = 4;       // gangway between coaches in a unit
const UNIT_GAP = 10; // coupling between units
const TOP = 18;      // room for unit numbers
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const loadColour = (v) => (v >= 80 ? '#EF4444' : v >= 50 ? '#F59E0B' : '#10B981');
const dark = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return (((n >> 16) & 255) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 < 140;
};

/**
 * units:   [{ label, cars }]   unit numbers and coaches per unit, front first (labels may be '')
 * coaches: [{ no, first, load, wc }] one per coach, front first (fields optional)
 * op:      operator code, for colours
 */
export function trainDiagram({ units, coaches, op }) {
  const total = coaches.length;
  if (!total) return '';
  const groups = units?.length && units.reduce((a, u) => a + u.cars, 0) === total ? units : [{ label: '', cars: total }];
  const [body, accent] = liveryOf(op);
  const ink = dark(body) ? '#F4F6F8' : '#15131F';
  const hasLoad = coaches.some((c) => Number.isFinite(c.load));
  const hasNo = coaches.some((c) => c.no);
  const parts = [];
  let x = 4;
  let i = 0;
  for (const g of groups) {
    const ux = x;
    for (let k = 0; k < g.cars; k++, i++) {
      const c = coaches[i] || {};
      const cabL = k === 0;
      const cabR = k === g.cars - 1;
      parts.push(coach(x, c, { cabL, cabR, body, accent, ink }));
      if (hasLoad && Number.isFinite(c.load)) {
        const w = Math.max(3, Math.round(((W - 12) * Math.min(100, c.load)) / 100));
        parts.push(`<rect x="${x + 6}" y="${TOP + H + 12}" width="${W - 12}" height="4" rx="2" fill="#E2E0EC"/><rect x="${x + 6}" y="${TOP + H + 12}" width="${w}" height="4" rx="2" fill="${loadColour(c.load)}"/>`);
      }
      if (hasNo && c.no) parts.push(`<text x="${x + W / 2}" y="${TOP + H + (hasLoad ? 30 : 22)}" class="no">${esc(c.no)}</text>`);
      x += W + (k === g.cars - 1 ? 0 : GAP);
    }
    if (g.label) parts.push(`<text x="${(ux + x) / 2}" y="12" class="unit">${esc(g.label)}</text>`);
    if (groups.length > 1 && g !== groups.at(-1)) parts.push(`<rect x="${x + 1}" y="${TOP + H - 10}" width="${UNIT_GAP - 2}" height="3" fill="#6B7280"/>`);
    x += UNIT_GAP;
  }
  const width = x - UNIT_GAP + 4;
  const height = TOP + H + (hasLoad ? 20 : 8) + (hasNo ? 14 : 0);
  const label = `${total} coach${total === 1 ? '' : 'es'}${groups.some((g) => g.label) ? `: unit${groups.length > 1 ? 's' : ''} ${groups.map((g) => g.label).filter(Boolean).join(' + ')}` : ''}`;
  return `<svg class="train-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(label)}">${parts.join('')}</svg>`;
}

function coach(x, c, { cabL, cabR, body, accent, ink }) {
  const y = TOP;
  const nose = 12;
  // Body outline with sloped cab ends
  const d = [
    `M${x + (cabL ? nose : 3)} ${y}`,
    `L${x + W - (cabR ? nose : 3)} ${y}`,
    cabR ? `Q${x + W - 1} ${y + 2} ${x + W} ${y + 14} L${x + W} ${y + H - 3}` : `Q${x + W} ${y} ${x + W} ${y + 3} L${x + W} ${y + H - 3}`,
    `Q${x + W} ${y + H} ${x + W - 3} ${y + H}`,
    `L${x + 3} ${y + H}`,
    `Q${x} ${y + H} ${x} ${y + H - 3}`,
    cabL ? `L${x} ${y + 14} Q${x + 1} ${y + 2} ${x + nose} ${y}` : `L${x} ${y + 3} Q${x} ${y} ${x + 3} ${y}`,
    'Z',
  ].join(' ');
  const out = [`<path d="${d}" fill="${body}" stroke="rgba(0,0,0,.35)" stroke-width="1"/>`];
  // Lower band and doors in the accent colour
  out.push(`<rect x="${x + (cabL ? 2 : 1)}" y="${y + H - 8}" width="${W - (cabL ? 2 : 1) - (cabR ? 2 : 1)}" height="4" fill="${accent}"/>`);
  for (const dx of [W * 0.27, W * 0.73]) out.push(`<rect x="${x + dx - 4}" y="${y + 5}" width="8" height="${H - 7}" rx="1.5" fill="${accent}" stroke="rgba(0,0,0,.3)" stroke-width=".6"/>`);
  // Windows between the doors and the ends
  const wins = [];
  const from = x + (cabL ? nose + 4 : 5);
  const to = x + W - (cabR ? nose + 4 : 5);
  for (let wx = from; wx + 6 <= to; wx += 9) {
    const mid = wx + 3;
    if (Math.abs(mid - (x + W * 0.27)) < 7 || Math.abs(mid - (x + W * 0.73)) < 7) continue;
    wins.push(`<rect x="${wx}" y="${y + 7}" width="6" height="8" rx="1.5" fill="#1F2937" opacity=".85"/>`);
  }
  out.push(...wins);
  // Cab windscreens
  if (cabL) out.push(`<path d="M${x + 2} ${y + 13} Q${x + 3} ${y + 5} ${x + 10} ${y + 3} L${x + 10} ${y + 13} Z" fill="#1F2937" opacity=".9"/>`);
  if (cabR) out.push(`<path d="M${x + W - 2} ${y + 13} Q${x + W - 3} ${y + 5} ${x + W - 10} ${y + 3} L${x + W - 10} ${y + 13} Z" fill="#1F2937" opacity=".9"/>`);
  // First class: yellow band above the windows (as painted on UK trains)
  if (c.first) out.push(`<rect x="${x + (cabL ? nose : 3)}" y="${y + 3}" width="${W - (cabL ? nose : 3) - (cabR ? nose : 3)}" height="2" fill="#F2C230"/>`);
  if (c.first) out.push(`<text x="${x + W / 2}" y="${y + H - 11}" class="tag" fill="${ink}">1st</text>`);
  else if (c.wc) out.push(`<text x="${x + W / 2}" y="${y + H - 11}" class="tag" fill="${ink}">${c.wc === 'Accessible' ? '♿' : 'WC'}</text>`);
  // Bogies
  for (const bx of [x + 12, x + W - 12]) out.push(`<circle cx="${bx - 4}" cy="${y + H + 3}" r="2.6" fill="#374151"/><circle cx="${bx + 4}" cy="${y + H + 3}" r="2.6" fill="#374151"/>`);
  return out.join('');
}
