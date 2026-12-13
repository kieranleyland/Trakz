// Passenger Train Allocation and Consist (Rail Data Marketplace, TAF/TSI PassengerTrainConsistMessage
// XML): which units/vehicles work each train. One message per train carries its whole allocation,
// so a newer message replaces the older one.

const tag = (xml, name) => xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([^<]*)</${name}>`))?.[1] ?? null;
const block = (xml, name) => xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`))?.[1] ?? '';
const hhmm = (dt) => (dt && /T(\d\d:\d\d)/.exec(dt)?.[1]) || null;

/**
 * Parse one message -> { key: uid@date, hc, uid, d, at, segs: [{ f, t, fd, td, u: [[unit, fleet, vehicles, seats, reversed]] }] }
 * f/t are TIPLOCs and fd/td times (HH:MM) of each section; units in position order (1 first).
 */
export function parseConsist(xml) {
  if (!xml || !xml.includes('PassengerTrainConsistMessage')) return null;
  const hc = tag(xml, 'OperationalTrainNumber');
  const core = tag(xml, 'Core');
  const d = tag(xml, 'StartDate');
  const m = core && /^\w{4}([A-Z ]\d{5})\d*$/.exec(core);
  if (!m || !d) return null;
  const uid = m[1].replace(' ', '0');
  const sections = new Map();
  for (const a of xml.matchAll(/<Allocation>([\s\S]*?)<\/Allocation>/g)) {
    const x = a[1];
    const f = tag(block(x, 'AllocationOriginLocation'), 'LocationSubsidiaryCode');
    const t = tag(block(x, 'AllocationDestinationLocation'), 'LocationSubsidiaryCode');
    const fd = hhmm(tag(x, 'AllocationOriginDateTime'));
    const td = hhmm(tag(x, 'AllocationDestinationDateTime'));
    const g = block(x, 'ResourceGroup');
    const unit = tag(g, 'ResourceGroupId');
    if (!unit) continue;
    // Passenger vehicles only: power packs (class 755/756) and HST power cars carry no seat count
    const all = [...g.matchAll(/<Vehicle>([\s\S]*?)<\/Vehicle>/g)].map((v) => v[1]);
    const seated = all.filter((v) => /<NumberOfSeats>/.test(v));
    const vehicles = seated.length ? seated : all;
    const seats = vehicles.reduce((s, v) => s + (Number(tag(v, 'NumberOfSeats')) || 0), 0);
    const key = `${f}|${t}|${fd}|${td}`;
    if (!sections.has(key)) sections.set(key, { f, t, fd, td, u: [] });
    sections.get(key).u.push([Number(tag(x, 'ResourceGroupPosition')) || 0, unit, tag(g, 'FleetId'), vehicles.length, seats, tag(x, 'Reversed') === 'Y' ? 1 : 0]);
  }
  const segs = [...sections.values()]
    .map((s) => ({ ...s, u: s.u.sort((a, b) => a[0] - b[0]).map(([, ...rest]) => rest) }))
    .sort((a, b) => String(a.fd).localeCompare(String(b.fd)));
  return { key: `${uid}@${d}`, hc, uid, d, at: tag(xml, 'MessageDateTime'), segs };
}

/** Passenger coaches in a section: every unit's vehicles. */
export const coaches = (seg) => seg.u.reduce((n, u) => n + (u[2] || 0), 0);

export class ConsistBook {
  constructor() {
    this.trains = new Map(); // uid@date -> record
    this.byUnit = new Map(); // unit -> latest uid@date it works
  }

  add(rec) {
    if (!rec) return false;
    const old = this.trains.get(rec.key);
    if (old && old.at && rec.at && old.at > rec.at) return false; // out of order
    // The first allocation seen for a train is its plan (coaches per section, "from|to"): a later one with
    // fewer coaches is a shorter train than planned (a 2-car unit in place of a 3-car one)
    rec.p = old?.p || Object.fromEntries((old || rec).segs.map((x) => [`${x.f}|${x.t}`, coaches(x)]));
    this.trains.set(rec.key, rec);
    for (const s of rec.segs) for (const [unit] of s.u) this.byUnit.set(unit, rec.key);
    return true;
  }

  get(key) { return this.trains.get(key) || null; }

  lookup(keys) {
    const out = {};
    for (const k of keys) {
      if (k.startsWith('unit:')) {
        const key = this.byUnit.get(k.slice(5));
        if (key) out[k] = this.trains.get(key);
      } else if (this.trains.has(k)) out[k] = this.trains.get(k);
    }
    return out;
  }

  /** Drop trains that started before `date` (YYYY-MM-DD). Returns the removed keys. */
  prune(date) {
    const gone = [];
    for (const [k, r] of this.trains) if (r.d < date) { this.trains.delete(k); gone.push(k); }
    if (gone.length) {
      this.byUnit.clear();
      for (const [k, r] of this.trains) for (const s of r.segs) for (const [unit] of s.u) this.byUnit.set(unit, k);
    }
    return gone;
  }
}

/** "707/0" -> "Class 707". */
export const fleetClass = (fleet) => (fleet && /^\d{2,3}/.test(fleet) ? `Class ${fleet.match(/^\d{2,3}/)[0]}` : fleet || null);
