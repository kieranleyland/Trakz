import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unsnappy, decodeRecords } from '../src/kafka-lite.js';

test('snappy literals and copies (raw and xerial-framed)', () => {
  const raw = Uint8Array.of(9, 8, 97, 98, 99, 9, 3); // "abc" + copy 6 from 3 back
  assert.equal(new TextDecoder().decode(unsnappy(raw)), 'abcabcabc');
  const framed = Uint8Array.of(0x82, 0x53, 0x4e, 0x41, 0x50, 0x50, 0x59, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, raw.length, ...raw);
  assert.equal(new TextDecoder().decode(unsnappy(framed)), 'abcabcabc');
});

test('record batch v2 decode', async () => {
  const zz = (n) => { let u = n >= 0 ? n * 2 : -n * 2 - 1; const out = []; do { let b = u & 0x7f; u = Math.floor(u / 128); if (u) b |= 0x80; out.push(b); } while (u); return out; };
  const val = [...new TextEncoder().encode('{"a":1}')];
  const recBody = [0, ...zz(5), ...zz(0), ...zz(-1), ...zz(val.length), ...val, ...zz(0)];
  const rec = [...zz(recBody.length), ...recBody];
  const head = new Uint8Array(61);
  const dv = new DataView(head.buffer);
  dv.setBigInt64(0, 42n);
  dv.setInt32(8, 49 + rec.length);
  dv.setInt8(16, 2);
  dv.setBigInt64(27, 1000n);
  dv.setInt32(57, 1);
  const buf = new Uint8Array([...head, ...rec]);
  const got = await decodeRecords(buf);
  assert.equal(got.length, 1);
  assert.equal(got[0].offset, 42n);
  assert.equal(got[0].timestamp, 1005);
  assert.equal(got[0].key, null);
  assert.equal(new TextDecoder().decode(got[0].value), '{"a":1}');
});
