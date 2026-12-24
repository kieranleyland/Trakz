/**
 * Where the hub keeps its learned berth positions: many to a value ("learn:<i>"), so saving all of them costs about
 * ten rows. One row each cost up to 17,000 rows an hour, and the free tier allows 100,000 a day for everything.
 */
const PER_VALUE = 2000; // ~80 bytes each: ~160 KB a value, well under the 2 MB limit

export class LearnedStore {
  /**
   * @param storage Durable Object storage
   * @param learner BerthLearner
   * @param older () => rows saved the old way, for the first start after the change
   */
  constructor(storage, learner, older = () => []) {
    this.storage = storage;
    this.learner = learner;
    this.older = older;
    this.loaded = false;
    this.unsaved = false;
  }

  /** Positions learned since starting (when loading failed at first) win over the saved ones. */
  async load() {
    const saved = await this.storage.list({ prefix: 'learn:' });
    const rows = saved.size ? [...saved.values()].flat() : this.older();
    this.learner.load(rows.filter(([key]) => !this.learner.get(key) && !this.learner.forgotten.has(key)));
    this.loaded = true;
    if (!saved.size && rows.length) this.unsaved = true; // move them to the new form at the next save
    return rows.length;
  }

  /** Save everything if anything changed. Never before the saved positions are in: that would overwrite them. */
  async save() {
    if (!this.loaded) await this.load();
    if (this.learner.takeForgotten().length) this.unsaved = true;
    if (this.learner.takeDirty().length) this.unsaved = true;
    if (!this.unsaved) return 0;
    const rows = this.learner.all();
    const entries = {};
    for (let i = 0; i * PER_VALUE < rows.length; i++) entries[`learn:${i}`] = rows.slice(i * PER_VALUE, (i + 1) * PER_VALUE);
    if (rows.length) await this.storage.put(entries);
    const stale = [...(await this.storage.list({ prefix: 'learn:' })).keys()].filter((k) => !(k in entries));
    if (stale.length) await this.storage.delete(stale);
    this.unsaved = false;
    return Object.keys(entries).length;
  }
}
