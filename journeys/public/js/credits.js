// The footer credits only the sources of what's on screen (each licence asks for its credit where its data is
// shown). The full list is on the privacy page, under Data sources.
const OP = { LE: 'Greater Anglia', EM: 'Transport UK East Midlands Limited', LM: 'West Midlands Trains', TP: 'TransPennine Express', SE: 'Southeastern', GW: 'GWR', SW: 'South Western Railway', TL: 'GTR', SN: 'GTR', GN: 'GTR', GX: 'GTR', ME: 'Merseyrail', NT: 'Northern', CC: 'c2c' };
const RAIL = '.bd-row, .hm-deps li:not(.na), .db-stop, li.conn, .hm-trip, .jl, .jp-saved li, .db-coachpage, [data-map="train"], [data-map="journey"]';
const OGL = '<a href="https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/" target="_blank" rel="noopener">Open Government Licence v3.0</a>';
const LINKS = '<a href="/privacy.html#sources">Data sources</a>. Open source on <a href="https://github.com/kieranleyland/trakz-journeys" target="_blank" rel="noopener">GitHub</a>. <a href="/privacy.html">Privacy</a>.';

/** The credit lines for what's in `root` now. */
export function creditsFor(root) {
  const out = [];
  const tags = new Set();
  root.querySelectorAll('[data-credit]').forEach((e) => e.dataset.credit.split(' ').forEach((t) => t && tags.add(t)));
  if (root.querySelector(RAIL)) out.push(`Train times from National Rail and Network Rail via <a href="https://trakz.pages.dev/" target="_blank" rel="noopener">Trakz</a>. Contains public sector information licensed under the ${OGL}.`);
  if (tags.has('tfl')) out.push('Tube: Powered by TfL Open Data.');
  if (tags.has('transitous')) out.push('Buses and trams: <a href="https://transitous.org/sources/" target="_blank" rel="noopener">Transitous</a>.');
  const names = (kind) => [...new Set([...tags].filter((t) => t.startsWith(`${kind}:`)).map((t) => OP[t.slice(kind.length + 1)]).filter(Boolean))];
  const coach = names('coach');
  if (coach.length) out.push(`Formation and facilities: ${coach.join('; ')}.`);
  const load = names('load');
  if (load.length) out.push(`Passenger counts: ${load.join('; ')}.`);
  return out;
}

/** Keep the footer in step with the page. */
export function watchCredits() {
  const foot = document.querySelector('.site-foot');
  const main = foot?.parentElement;
  if (!foot || !main) return;
  let queued = false;
  const update = () => {
    queued = false;
    const html = ['Trakz Journeys.', ...creditsFor(main), LINKS].join(' ');
    if (foot.innerHTML !== html) foot.innerHTML = html;
  };
  new MutationObserver((list) => {
    if (queued || list.every((m) => foot.contains(m.target))) return;
    queued = true;
    requestAnimationFrame(update);
  }).observe(main, { childList: true, subtree: true });
  update();
}

/** Full-page maps fill exactly the space between what's above them and the bottom bar (headers vary in height). */
export function fitMaps() {
  const fit = () => {
    const bar = document.querySelector('.db-tabbar');
    const barH = bar && getComputedStyle(bar).display !== 'none' && getComputedStyle(bar).bottom === '0px' ? bar.getBoundingClientRect().height : 0;
    const vh = window.visualViewport?.height || window.innerHeight;
    document.querySelectorAll('.db-mapslot.full').forEach((m) => {
      const top = m.getBoundingClientRect().top + window.scrollY;
      const h = Math.max(320, Math.floor(vh - top - barH));
      if (m.style.height !== `${h}px`) m.style.height = `${h}px`;
    });
  };
  let queued = false;
  const later = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; fit(); }); } };
  new MutationObserver(later).observe(document.body, { childList: true, subtree: true });
  window.addEventListener('resize', later);
  fit();
}
