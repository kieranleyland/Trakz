import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

export const config = {
  root,
  dataDir: process.env.TRAKZ_DATA_DIR ? path.resolve(process.env.TRAKZ_DATA_DIR) : path.join(root, 'data'),
  publicDir: path.join(root, 'public'),
  port: num(process.env.PORT, 3000),
  nr: {
    username: process.env.NR_USERNAME || '',
    password: process.env.NR_PASSWORD || '',
    host: process.env.NR_STOMP_HOST || 'publicdatafeeds.networkrail.co.uk',
    port: num(process.env.NR_STOMP_PORT, 61618),
    topic: process.env.NR_TD_TOPIC || '/topic/TD_ALL_SIG_AREA',
    // TRUST train movements: adds train details. Set NR_TRUST_TOPIC=off to disable.
    trustTopic: process.env.NR_TRUST_TOPIC || '/topic/TRAIN_MVT_ALL_TOC',
    supportingFileUrl:
      process.env.NR_SUPPORTING_FILE_URL ||
      'https://publicdatafeeds.networkrail.co.uk/ntrod/SupportingFileAuthenticate',
  },
  record: process.env.TRAKZ_RECORD || '',
  replay: process.env.TRAKZ_REPLAY || '',
  replaySpeed: num(process.env.TRAKZ_REPLAY_SPEED, 1),
  staleMinutes: num(process.env.TRAKZ_STALE_MINUTES, 20),
  refdataMaxAgeDays: num(process.env.TRAKZ_REFDATA_MAX_AGE_DAYS, 7),
  broadcastMs: num(process.env.TRAKZ_BROADCAST_MS, 2000),
};
