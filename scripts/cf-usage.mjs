// Durable Objects usage against Cloudflare's free daily limits (read-only; prints counts only).
const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: id = '' } = process.env;
const acct = id.replace(/\s/g, '');
const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const api = (path, init) => fetch(`https://api.cloudflare.com/client/v4${path}`, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } }).then((r) => r.json());
const gql = async (name, query) => {
  const r = await api('/graphql', { method: 'POST', body: JSON.stringify({ query, variables: { a: acct, d: day(6), t: `${day(1)}T00:00:00Z` } }) });
  if (r.errors?.length) { console.log(name, 'not available:', r.errors.map((e) => e.message).join('; ').replaceAll(acct, '…').slice(0, 300)); return []; }
  return r.data?.viewer?.accounts?.[0]?.x || [];
};
const ns = await api(`/accounts/${acct}/workers/durable_objects/namespaces`).catch(() => ({}));
const names = new Map((ns.result || []).map((n) => [n.id, `${n.script || '?'}/${n.class || n.name}`]));
const who = (n) => names.get(n) || `namespace ${String(n).slice(0, 6)}`;

console.log('Per day (free limits: 5,000,000 rows read, 100,000 rows written, 13,000 GB-s, 100,000 requests)');
for (const r of await gql('daily', `query($a: String!, $d: Date!) { viewer { accounts(filter: { accountTag: $a }) { x: durableObjectsPeriodicGroups(limit: 200, filter: { date_geq: $d }, orderBy: [date_ASC]) { dimensions { date namespaceId } sum { rowsRead rowsWritten duration cpuTime storageReadUnits storageWriteUnits exceededCpuErrors exceededMemoryErrors fatalInternalErrors } } } } }`)) {
  console.log(r.dimensions.date, who(r.dimensions.namespaceId), JSON.stringify(r.sum));
}
console.log('Per hour since yesterday');
for (const r of await gql('hourly', `query($a: String!, $t: Time!) { viewer { accounts(filter: { accountTag: $a }) { x: durableObjectsPeriodicGroups(limit: 500, filter: { datetimeHour_geq: $t }, orderBy: [datetimeHour_ASC]) { dimensions { datetimeHour namespaceId } sum { rowsRead rowsWritten exceededCpuErrors exceededMemoryErrors } } } } }`)) {
  console.log(r.dimensions.datetimeHour, who(r.dimensions.namespaceId), JSON.stringify(r.sum));
}
