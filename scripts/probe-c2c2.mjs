// c2c live formation: how records group per train, planned vs assigned coaches (no secrets printed)
const key = (process.env.RDM_C2C_FORMATION_KEY || '').trim();
const r = await fetch('https://api1.raildata.org.uk/1075-live-train-formation-and-capacity1_/api/DSAService', { headers: { 'x-apikey': key, accept: 'application/json' } });
const j = await r.json();
const recs = j.dsaRecords || [];
console.log('records', recs.length, 'keys', Object.keys(recs[0] || {}).join(','));
const by = new Map();
for (const x of recs) { const k = `${x.UID}|${x.Date}`; if (!by.has(k)) by.set(k, []); by.get(k).push(x); }
console.log('trains', by.size, 'dates', [...new Set(recs.map((x) => x.Date))].join(','));
const stat = {};
const odd = [];
for (const [k, xs] of by) {
  const planned = Math.max(...xs.map((x) => x.Total_Planned_Coaches_For_Service || 0));
  const units = xs[0].Total_Trains_in_Formation_For_Service;
  const assigned = xs.filter((x) => x.Asset_Assigned);
  const actual = assigned.reduce((n, x) => n + (x.Coaches || 0), 0);
  const tag = `recs=${xs.length} units=${units} assigned=${assigned.length} ${!assigned.length ? 'none' : actual < planned ? 'SHORT' : actual === planned ? 'same' : 'LONGER'}`;
  stat[tag] = (stat[tag] || 0) + 1;
  if ((actual && actual !== planned) && odd.length < 8) odd.push(`${k} planned=${planned} actual=${actual} ${assigned.map((x) => `${x.Asset_Assigned}/${x.Train_Class}x${x.Coaches}`).join('+')} dep=${xs[0].Departure_Time}`);
}
console.log(JSON.stringify(stat, null, 1));
for (const o of odd) console.log('ODD', o);
const ex = [...by.values()].find((xs) => xs.some((x) => x.Asset_Assigned));
console.log('EXAMPLE', JSON.stringify(ex).slice(0, 1200));
