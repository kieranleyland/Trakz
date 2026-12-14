// node scripts/build-mct.mjs RJTTFnnnMSN RJTTFnnnTSI -> public/data/mct.json
// From the Rail Delivery Group timetable (Timetable - Full Refresh, Rail Data Marketplace): each station's
// minimum connection time in minutes, and under "_tsi" the times for changes between particular companies.
import fs from 'node:fs/promises';
import { parseMsn, parseTsi } from '../src/mct.js';

const [msn, tsi] = process.argv.slice(2);
const mct = parseMsn(await fs.readFile(msn, 'latin1'));
const out = { ...mct, _tsi: tsi ? parseTsi(await fs.readFile(tsi, 'latin1')) : {} };
await fs.mkdir('public/data', { recursive: true });
await fs.writeFile('public/data/mct.json', JSON.stringify(out));
console.log(`${Object.keys(mct).length} stations, ${Object.keys(out._tsi).length} company-specific times; Stevenage ${mct.SVG} min`);
