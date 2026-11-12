// Search box: stations (by name or CRS code) and live trains (by headcode).
import { state, emit } from './state.js';
import { esc, storage, classLabel, punctualityOf, PUNCTUALITY } from './util.js';

const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
let indexed = null;

function stationIndex() {
  indexed ??= state.stations.map((s) => ({ s, key: norm(s.n), words: norm(s.n).split(' ') }));
  return indexed;
}

function findStations(q) {
  const nq = norm(q);
  if (!nq) return [];
  const upper = q.trim().toUpperCase();
  const scored = [];
  for (const { s, key, words } of stationIndex()) {
    let score = 0;
    if (s.c === upper) score = 100;
    else if (key === nq) score = 90;
    else if (key.startsWith(nq)) score = 70;
    else if (words.some((w) => w.startsWith(nq))) score = 50;
    else if (nq.split(' ').every((part) => words.some((w) => w.startsWith(part)))) score = 40;
    else if (key.includes(nq)) score = 20;
    if (score) scored.push([score - key.length / 100, s]);
  }
  return scored.sort((a, b) => b[0] - a[0]).slice(0, 8).map(([, s]) => s);
}

function findTrains(q) {
  const u = q.trim().toUpperCase();
  if (!/^[0-9][A-Z0-9]{0,3}$/.test(u)) return [];
  return [...state.trains.values()].filter((t) => t.descr.startsWith(u)).slice(0, 6);
}

export function initSearch(root) {
  const input = root.querySelector('input');
  const list = root.querySelector('.results');
  let items = [];
  let active = -1;

  const choose = (i) => {
    const it = items[i];
    if (!it) return;
    if (it.type === 'station') {
      const recent = storage.get('trakz.recent', []).filter((c) => c !== it.s.c);
      storage.set('trakz.recent', [it.s.c, ...recent].slice(0, 5));
      emit('select-station', { crs: it.s.c, fly: true });
    } else {
      emit('select-train', { id: it.t.id, fly: true });
    }
    input.value = '';
    input.blur();
    close();
  };

  const close = () => { list.hidden = true; active = -1; input.setAttribute('aria-expanded', 'false'); };

  const show = () => {
    const q = input.value;
    if (!q.trim()) {
      const recent = storage.get('trakz.recent', []).map((c) => state.stationByCrs.get(c)).filter(Boolean);
      items = recent.map((s) => ({ type: 'station', s, recent: true }));
    } else {
      items = [...findStations(q).map((s) => ({ type: 'station', s })), ...findTrains(q).map((t) => ({ type: 'train', t }))];
    }
    if (!items.length) {
      list.innerHTML = q.trim() ? '<li class="none">No stations or trains found</li>' : '';
      list.hidden = !q.trim();
      return;
    }
    list.innerHTML = (input.value.trim() ? '' : '<li class="hint">Recent stations</li>') + items.map((it, i) => it.type === 'station'
      ? `<li role="option" id="opt-${i}" data-i="${i}" class="${i === active ? 'active' : ''}"><span class="ico st"></span><span><b>${esc(it.s.n)}</b><small>${esc(it.s.c)} · station</small></span></li>`
      : `<li role="option" id="opt-${i}" data-i="${i}" class="${i === active ? 'active' : ''}"><span class="hc ${punctualityOf(it.t.details)}" style="--cls:${PUNCTUALITY[punctualityOf(it.t.details)].color}">${esc(it.t.descr)}</span><span><b>${esc(it.t.location || 'Train')}</b><small>${esc(classLabel(it.t.descr[0]))} · ${esc(it.t.area)}</small></span></li>`).join('');
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };

  input.addEventListener('input', () => { active = items.length ? 0 : -1; show(); active = 0; show(); });
  input.addEventListener('focus', show);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { active = Math.min(items.length - 1, active + 1); show(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); show(); e.preventDefault(); }
    else if (e.key === 'Enter') { choose(Math.max(0, active)); e.preventDefault(); }
    else if (e.key === 'Escape') { close(); input.blur(); }
  });
  list.addEventListener('mousedown', (e) => {
    const li = e.target.closest('li[data-i]');
    if (li) { e.preventDefault(); choose(Number(li.dataset.i)); }
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement === document.body) { e.preventDefault(); input.focus(); }
  });
}

export const resetSearchIndex = () => { indexed = null; };
