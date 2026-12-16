/**
 * Look-back store for TRUST records of trains that have left memory (finished or gone quiet).
 *
 * Built to keep storage writes tiny (the Durable Objects free tier allows 100k rows written a day):
 * retired trains wait in memory and are written every few minutes as a handful of large values,
 * "h:<runDate>:<batch>-<i>" holding up to CHUNK trains each, plus one index value per run date
 * ("hi:<runDate>" = { "uid@date": chunk name }). A day of ~20k trains costs a few hundred writes.
 * Lookups read only the chunks they need, with a small cache.
 */
const CHUNK = 150;
const CACHE = 16;
const MAX_PENDING = 40_000;

export class TrustHistory {
  /**
   * @param storage Durable Object storage (get/put/delete with single keys or arrays/objects)
   * @param opts { keepDays, now }
   */
  constructor(storage, { keepDays = 3, now = () => Date.now() } = {}) {
    this.storage = storage;
    this.keepDays = keepDays;
    this.now = now;
    this.index = new Map(); // uid@date -> chunk name
    this.pending = new Map(); // uid@date -> view (not yet written)
    this.cache = new Map(); // chunk name -> { key: view } (insertion order = age)
    this.stats = { written: 0, chunks: 0, flushes: 0, failed: 0, reads: 0 };
  }

  dates() {
    const out = [];
    for (let i = 0; i < this.keepDays; i++) out.push(new Date(this.now() - i * 86_400_000).toISOString().slice(0, 10));
    return out;
  }

  add(key, view) {
    const d = key.split('@')[1];
    if (!d || !this.dates().includes(d)) return;
    if (this.pending.size >= MAX_PENDING) return;
    this.pending.set(key, view);
  }

  async restore() {
    const names = this.dates().map((d) => `hi:${d}`);
    const got = await this.storage.get(names);
    // Stored without the "h:<date>:" prefix (keeps each index value small)
    for (const idx of got.values()) for (const [k, c] of Object.entries(idx || {})) this.index.set(k, `h:${k.split('@')[1]}:${c}`);
    return this.index.size;
  }

  /** Write waiting trains. A failed write keeps them waiting (tried again next time). */
  async flush() {
    await this.expire();
    if (!this.pending.size) return 0;
    const byDate = new Map();
    for (const [k, v] of this.pending) {
      const d = k.split('@')[1];
      if (!byDate.has(d)) byDate.set(d, []);
      byDate.get(d).push([k, v]);
    }
    const batch = this.now().toString(36);
    const entries = {};
    const placed = [];
    for (const [d, list] of byDate) {
      for (let i = 0; i * CHUNK < list.length; i++) {
        const name = `h:${d}:${batch}-${i}`;
        const part = list.slice(i * CHUNK, (i + 1) * CHUNK);
        entries[name] = Object.fromEntries(part);
        for (const [k] of part) placed.push([k, name]);
      }
    }
    // The index after this write, one value per date touched
    const next = new Map(this.index);
    for (const [k, name] of placed) next.set(k, name);
    for (const d of byDate.keys()) {
      entries[`hi:${d}`] = Object.fromEntries([...next].filter(([k]) => k.endsWith(`@${d}`)).map(([k, c]) => [k, c.slice(d.length + 3)]));
    }
    const list = Object.entries(entries);
    for (let i = 0; i < list.length; i += 100) await this.storage.put(Object.fromEntries(list.slice(i, i + 100)));
    this.index = next;
    for (const [k] of placed) this.pending.delete(k);
    for (const [name, value] of list) if (name.startsWith('h:')) this.#remember(name, value);
    this.stats.written += placed.length;
    this.stats.chunks += list.length;
    this.stats.flushes++;
    return placed.length;
  }

  /** Forget run dates older than keepDays (their chunks and index). */
  async expire() {
    const keep = new Set(this.dates());
    const old = new Set();
    const names = new Set();
    for (const [k, c] of this.index) {
      const d = k.split('@')[1];
      if (keep.has(d)) continue;
      old.add(d);
      names.add(c);
    }
    if (!old.size) return;
    const del = [...names, ...[...old].map((d) => `hi:${d}`)];
    for (let i = 0; i < del.length; i += 128) await this.storage.delete(del.slice(i, i + 128));
    for (const [k] of this.index) if (old.has(k.split('@')[1])) this.index.delete(k);
    for (const c of names) this.cache.delete(c);
  }

  /** Views for keys not found in memory; reads at most maxChunks chunks. */
  async lookup(keys, maxChunks = 24) {
    const out = {};
    const need = new Map(); // chunk -> keys
    for (const k of keys) {
      if (this.pending.has(k)) { out[k] = this.pending.get(k); continue; }
      const c = this.index.get(k);
      if (!c) continue;
      if (this.cache.has(c)) {
        const v = this.cache.get(c)[k];
        if (v) out[k] = v;
        continue;
      }
      if (!need.has(c)) need.set(c, []);
      need.get(c).push(k);
    }
    const names = [...need.keys()].slice(0, maxChunks);
    if (names.length) {
      const got = await this.storage.get(names);
      this.stats.reads += names.length;
      for (const [name, value] of got) {
        if (!value) continue;
        this.#remember(name, value);
        for (const k of need.get(name)) if (value[k]) out[k] = value[k];
      }
    }
    return out;
  }

  #remember(name, value) {
    this.cache.delete(name);
    this.cache.set(name, value);
    while (this.cache.size > CACHE) this.cache.delete(this.cache.keys().next().value);
  }

  summary() {
    return { ...this.stats, indexed: this.index.size, pending: this.pending.size, cached: this.cache.size };
  }
}
