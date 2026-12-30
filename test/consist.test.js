import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConsist, ConsistBook, eachStored, fleetClass } from '../src/consist.js';

const loc = (name, tpl) => `<${name}><CountryCodeISO>GB</CountryCodeISO><LocationPrimaryCode>1</LocationPrimaryCode><LocationSubsidiaryIdentification><LocationSubsidiaryCode n1:LocationSubsidiaryTypeCode="0">${tpl}</LocationSubsidiaryCode><AllocationCompany>0070</AllocationCompany></LocationSubsidiaryIdentification></${name}>`;
const veh = (id, seats) => `<Vehicle><VehicleId>${id}</VehicleId><ResourcePosition>1</ResourcePosition><NumberOfSeats>${seats}</NumberOfSeats></Vehicle>`;
const alloc = (seq, pos, f, t, fd, td, unit, n) => `<Allocation><AllocationSequenceNumber>${seq}</AllocationSequenceNumber><ResourceGroupPosition>${pos}</ResourceGroupPosition>${loc('AllocationOriginLocation', f)}<AllocationOriginDateTime>2026-12-11T${fd}:00</AllocationOriginDateTime>${loc('AllocationDestinationLocation', t)}<AllocationDestinationDateTime>2026-12-11T${td}:00</AllocationDestinationDateTime><Reversed>N</Reversed><ResourceGroup><ResourceGroupId>${unit}</ResourceGroupId><TypeOfResource>U</TypeOfResource><FleetId>707/0</FleetId>${Array.from({ length: n }, (_, i) => veh(`42${i}`, 46)).join('')}</ResourceGroup></Allocation>`;
const msg = (at, allocs) => `<?xml version="1.0"?><PassengerTrainConsistMessage xmlns="x"><MessageHeader><MessageReference><MessageDateTime>${at}</MessageDateTime></MessageReference></MessageHeader><TrainOperationalIdentification><TransportOperationalIdentifiers><Core>2C52P8684517</Core><StartDate>2026-12-11</StartDate></TransportOperationalIdentifiers></TrainOperationalIdentification><OperationalTrainNumberIdentifier><OperationalTrainNumber>2C52</OperationalTrainNumber></OperationalTrainNumberIdentifier>${allocs}</PassengerTrainConsistMessage>`;

test('parse a consist message: sections and units in position order', () => {
  const c = parseConsist(msg('2026-12-11T13:10:55', alloc(1, 2, 'DARTFD', 'ELTHAM', '17:23', '17:42', '707004', 5) + alloc(2, 1, 'DARTFD', 'ELTHAM', '17:23', '17:42', '707023', 5) + alloc(3, 1, 'ELTHAM', 'CHRX', '17:42', '18:16', '707023', 5)));
  assert.equal(c.key, 'P86845@2026-12-11');
  assert.equal(c.hc, '2C52');
  assert.equal(c.segs.length, 2);
  assert.deepEqual(c.segs[0].u.map((u) => u[0]), ['707023', '707004']);
  assert.deepEqual(c.segs[0].u[0], ['707023', '707/0', 5, 230, 0]);
  assert.equal(c.segs[1].f, 'ELTHAM');
  assert.equal(fleetClass('707/0'), 'Class 707');
});

test('power packs and power cars (no seats) are not counted as coaches', () => {
  const pp = '<Vehicle><VehicleId>971001</VehicleId><ResourcePosition>3</ResourcePosition><SpecificType>EV5020A</SpecificType></Vehicle>';
  const x = msg('2026-12-11T13:10:55', alloc(1, 1, 'DARTFD', 'ELTHAM', '17:23', '17:42', '755401', 4).replace('</ResourceGroup>', `${pp}</ResourceGroup>`));
  assert.deepEqual(parseConsist(x).segs[0].u[0].slice(0, 4), ['755401', '707/0', 4, 184]);
});

test('book: newer replaces older, unit lookup, prune', () => {
  const b = new ConsistBook();
  b.add(parseConsist(msg('2026-12-11T13:10:55', alloc(1, 1, 'A', 'B', '10:00', '11:00', '707004', 5))));
  b.add(parseConsist(msg('2026-12-11T12:00:00', alloc(1, 1, 'A', 'B', '10:00', '11:00', '700001', 12)))); // older: ignored
  assert.equal(b.get('P86845@2026-12-11').segs[0].u[0][0], '707004');
  assert.equal(b.lookup(['unit:707004'])['unit:707004'].hc, '2C52');
  assert.deepEqual(b.prune('2026-12-12'), ['P86845@2026-12-11']);
  assert.equal(b.trains.size, 0);
});

test('book: the first allocation is the plan, kept when a shorter train replaces it', () => {
  const b = new ConsistBook();
  b.add(parseConsist(msg('2026-12-11T08:00:00', alloc(1, 1, 'A', 'B', '10:00', '11:00', '170101', 3))));
  assert.deepEqual(b.get('P86845@2026-12-11').p, { 'A|B': 3 });
  b.add(parseConsist(msg('2026-12-11T09:00:00', alloc(1, 1, 'A', 'B', '10:00', '11:00', '170501', 2))));
  const r = b.get('P86845@2026-12-11');
  assert.equal(r.segs[0].u[0][0], '170501');
  assert.deepEqual(r.p, { 'A|B': 3 });
});

test('book: saved records (object or text) keep their plan; paged storage walk sees every value', async () => {
  const b = new ConsistBook();
  b.add(parseConsist(msg('2026-12-11T08:00:00', alloc(1, 1, 'A', 'B', '10:00', '11:00', '170101', 3))));
  b.add(parseConsist(msg('2026-12-11T09:00:00', alloc(1, 1, 'A', 'B', '10:00', '11:00', '170102', 2))));
  const [text] = b.trains.values();
  assert.equal(typeof text, 'string');
  for (const saved of [text, JSON.parse(text)]) {
    const c = new ConsistBook();
    c.add(saved);
    assert.deepEqual(c.get('P86845@2026-12-11').p, { 'A|B': 3 });
    c.prune('2026-12-12');
    assert.deepEqual(c.lookup(['unit:170102', 'P86845@2026-12-11']), {});
  }
  const all = new Map(Array.from({ length: 25 }, (_, i) => [`csb:${String(i).padStart(2, '0')}`, i]));
  const storage = { list: async ({ prefix, limit, startAfter }) => new Map([...all].filter(([k]) => k.startsWith(prefix) && (!startAfter || k > startAfter)).slice(0, limit)) };
  const seen = [];
  await eachStored(storage, 'csb:', (k, v) => { seen.push(v); });
  assert.deepEqual(seen, [...all.values()]);
});
