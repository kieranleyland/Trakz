import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMsn } from '../src/mct.js';

// Builds an MSN 'A' record with the fields at their RSPS5046 columns
const rec = (name, tiploc, sub, crs, mct) => {
  const a = Array(82).fill(' ');
  const put = (col, s) => { for (let i = 0; i < s.length; i++) a[col - 1 + i] = s[i]; };
  put(1, 'A'); put(6, name.padEnd(30)); put(36, '1'); put(37, tiploc.padEnd(7)); put(44, sub); put(50, crs); put(53, '15241'); put(59, '62218'); put(64, String(mct).padStart(2));
  return a.join('');
};

test('parseMsn reads the minimum change time per CRS, the station record first', () => {
  const text = ['/!! Start of file', rec('STEVENAGE', 'STEVNGE', 'SVG', 'SVG', 4), rec('LONDON KINGS CROSS', 'KNGX', 'KGX', 'KGX', 15), rec('KINGS CROSS SIDINGS', 'KNGXSDG', 'KGX', 'KGX', 3), rec('ODD ONE', 'ODD', 'XXX', 'ODY', 6), rec('ODD TWO', 'ODD2', 'XXY', 'ODY', 8)].join('\r\n');
  assert.deepEqual(parseMsn(text), { SVG: 4, KGX: 15, ODY: 8 });
});

test('parseTsi reads company-specific interchange times', async () => {
  const { parseTsi } = await import('../src/mct.js');
  assert.deepEqual(parseTsi('STP,TL,TL,5,FS #51025 new interchange time\r\nAFK,SE,SN,6,(Ashford International)\r\n\r\n'), { 'STP|TL|TL': 5, 'AFK|SE|SN': 6 });
});
