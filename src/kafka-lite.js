// Minimal Kafka consumer over web-streams sockets ({ readable, writable }): enough to read a
// topic from Confluent Cloud (Rail Data Marketplace) with SASL/PLAIN over TLS, without consumer
// groups (partitions are read directly; the caller keeps the offsets).
// Works with Cloudflare Workers' `connect()` (cloudflare:sockets) and with Node via Duplex.toWeb().
// Protocol versions used are all non-"flexible" and still supported by Kafka 4:
// Metadata v4, ListOffsets v2, Fetch v4, SaslHandshake v1, SaslAuthenticate v0.

const enc = new TextEncoder();
const dec = new TextDecoder();

class Writer {
  constructor() { this.parts = []; this.len = 0; }
  bytes(b) { this.parts.push(b); this.len += b.length; return this; }
  i8(v) { return this.bytes(Uint8Array.of(v & 0xff)); }
  i16(v) { const b = new Uint8Array(2); new DataView(b.buffer).setInt16(0, v); return this.bytes(b); }
  i32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, v); return this.bytes(b); }
  i64(v) { const b = new Uint8Array(8); new DataView(b.buffer).setBigInt64(0, BigInt(v)); return this.bytes(b); }
  str(s) { if (s === null) return this.i16(-1); const b = enc.encode(s); return this.i16(b.length).bytes(b); }
  blob(b) { return this.i32(b.length).bytes(b); }
  array(items, fn) { this.i32(items.length); for (const x of items) fn(this, x); return this; }
  done() { const out = new Uint8Array(this.len); let o = 0; for (const p of this.parts) { out.set(p, o); o += p.length; } return out; }
}

export class Reader {
  constructor(buf, pos = 0) { this.buf = buf; this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); this.pos = pos; }
  get left() { return this.buf.length - this.pos; }
  i8() { return this.dv.getInt8(this.pos++); }
  i16() { const v = this.dv.getInt16(this.pos); this.pos += 2; return v; }
  i32() { const v = this.dv.getInt32(this.pos); this.pos += 4; return v; }
  u32() { const v = this.dv.getUint32(this.pos); this.pos += 4; return v; }
  i64() { const v = this.dv.getBigInt64(this.pos); this.pos += 8; return v; }
  take(n) { const b = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return b; }
  str() { const n = this.i16(); return n < 0 ? null : dec.decode(this.take(n)); }
  blob() { const n = this.i32(); return n < 0 ? null : this.take(n); }
  array(fn) { const n = this.i32(); const out = []; for (let i = 0; i < n; i++) out.push(fn(this)); return out; }
  uvarint() { let v = 0; let shift = 0; for (;;) { const b = this.buf[this.pos++]; v += (b & 0x7f) * 2 ** shift; if (!(b & 0x80)) return v; shift += 7; } }
  varint() { const u = this.uvarint(); return u % 2 ? -(u + 1) / 2 : u / 2; }
  vbytes() { const n = this.varint(); return n < 0 ? null : this.take(n); }
}

const COMPRESSION = ['none', 'gzip', 'snappy', 'lz4', 'zstd'];

async function gunzip(b) {
  const out = new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip')));
  return new Uint8Array(await out.arrayBuffer());
}

/** Raw snappy block decoder. */
export function unsnappyBlock(src) {
  const r = new Reader(src);
  const len = r.uvarint();
  const out = new Uint8Array(len);
  let o = 0;
  while (r.pos < src.length) {
    const tag = src[r.pos++];
    const type = tag & 3;
    if (type === 0) {
      let n = tag >> 2;
      if (n >= 60) { const bytes = n - 59; n = 0; for (let i = 0; i < bytes; i++) n |= src[r.pos++] << (8 * i); }
      n += 1;
      out.set(src.subarray(r.pos, r.pos + n), o);
      r.pos += n; o += n;
      continue;
    }
    let n; let off;
    if (type === 1) { n = ((tag >> 2) & 7) + 4; off = ((tag >> 5) << 8) | src[r.pos++]; }
    else if (type === 2) { n = (tag >> 2) + 1; off = src[r.pos] | (src[r.pos + 1] << 8); r.pos += 2; }
    else { n = (tag >> 2) + 1; off = (src[r.pos] | (src[r.pos + 1] << 8) | (src[r.pos + 2] << 16) | (src[r.pos + 3] << 24)) >>> 0; r.pos += 4; }
    for (let i = 0; i < n; i++, o++) out[o] = out[o - off];
  }
  return out;
}

/** Kafka's snappy: either xerial framing (magic header + [len, block]...) or a raw block. */
export function unsnappy(src) {
  const xerial = [0x82, 0x53, 0x4e, 0x41, 0x50, 0x50, 0x59, 0];
  if (!xerial.every((b, i) => src[i] === b)) return unsnappyBlock(src);
  const r = new Reader(src, 16);
  const parts = [];
  while (r.left >= 4) parts.push(unsnappyBlock(r.take(r.i32())));
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Decode a Fetch "records" blob (v2 record batches) -> [{offset, timestamp, key, value, headers}]. */
export async function decodeRecords(buf) {
  const out = [];
  const r = new Reader(buf);
  while (r.left >= 61) {
    const start = r.pos;
    const baseOffset = r.i64();
    const batchLength = r.i32();
    if (r.left < batchLength) break; // partial batch at the end of the response
    const end = r.pos + batchLength;
    r.i32(); // partition leader epoch
    const magic = r.i8();
    if (magic !== 2) { r.pos = end; continue; }
    r.u32(); // crc
    const attributes = r.i16();
    r.i32(); // last offset delta
    const firstTimestamp = r.i64();
    r.i64(); r.i64(); r.i16(); r.i32(); // max ts, producer id/epoch, base sequence
    const count = r.i32();
    const control = Boolean(attributes & 0x20);
    let body = r.take(end - r.pos);
    const codec = COMPRESSION[attributes & 7];
    if (codec === 'gzip') body = await gunzip(body);
    else if (codec === 'snappy') body = unsnappy(body);
    else if (codec !== 'none') throw new Error(`Kafka compression ${codec} not supported`);
    r.pos = end;
    if (control) continue;
    const rr = new Reader(body);
    for (let i = 0; i < count && rr.left > 0; i++) {
      const len = rr.varint();
      const recEnd = rr.pos + len;
      rr.i8();
      const tsDelta = rr.varint();
      const offDelta = rr.varint();
      const key = rr.vbytes();
      const value = rr.vbytes();
      const headers = {};
      const nh = rr.varint();
      for (let h = 0; h < nh; h++) { const k = dec.decode(rr.vbytes()); headers[k] = rr.vbytes(); }
      rr.pos = recEnd;
      out.push({ offset: baseOffset + BigInt(offDelta), timestamp: Number(firstTimestamp) + tsDelta, key, value, headers });
    }
    if (start === r.pos) break;
  }
  return out;
}

/** One broker connection: request/response with correlation ids. */
class Conn {
  constructor(socket, clientId) {
    this.socket = socket;
    this.clientId = clientId;
    this.writer = socket.writable.getWriter();
    this.reader = socket.readable.getReader();
    this.buf = new Uint8Array(0);
    this.corr = 0;
  }

  async #readN(n) {
    while (this.buf.length < n) {
      const { value, done } = await this.reader.read();
      if (done) throw new Error('Kafka connection closed');
      const merged = new Uint8Array(this.buf.length + value.length);
      merged.set(this.buf);
      merged.set(value, this.buf.length);
      this.buf = merged;
    }
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }

  async request(apiKey, version, body) {
    const id = ++this.corr;
    const head = new Writer().i16(apiKey).i16(version).i32(id).str(this.clientId).done();
    const msg = new Writer().i32(head.length + body.length).bytes(head).bytes(body).done();
    await this.writer.write(msg);
    const size = new Reader(await this.#readN(4)).i32();
    const r = new Reader((await this.#readN(size)).slice());
    if (r.i32() !== id) throw new Error('Kafka correlation id mismatch');
    return r;
  }

  async saslPlain(username, password) {
    let r = await this.request(17, 1, new Writer().str('PLAIN').done());
    const err = r.i16();
    if (err) throw new Error(`SASL handshake failed (error ${err}): broker offers ${r.array((x) => x.str()).join(', ')}`);
    r = await this.request(36, 0, new Writer().blob(enc.encode(`\0${username}\0${password}`)).done());
    const e2 = r.i16();
    const msg = r.str();
    if (e2) throw new Error(`Kafka authentication failed (error ${e2}${msg ? `: ${msg}` : ''})`);
  }

  async metadata(topics) {
    const r = await this.request(3, 4, new Writer().array(topics, (w, t) => w.str(t)).i8(0).done());
    r.i32(); // throttle
    const brokers = r.array((x) => ({ id: x.i32(), host: x.str(), port: x.i32(), rack: x.str() }));
    r.str(); // cluster id
    r.i32(); // controller
    const out = r.array((x) => ({
      error: x.i16(),
      name: x.str(),
      internal: x.i8(),
      partitions: x.array((p) => ({ error: p.i16(), partition: p.i32(), leader: p.i32(), replicas: p.array((q) => q.i32()), isr: p.array((q) => q.i32()) })),
    }));
    return { brokers, topics: out };
  }

  /** timestamp: -1 latest, -2 earliest, or ms (first offset at or after it). */
  async listOffsets(topic, partitions, timestamp) {
    const r = await this.request(2, 2, new Writer().i32(-1).i8(0)
      .array([topic], (w, t) => w.str(t).array(partitions, (w2, p) => w2.i32(p).i64(timestamp))).done());
    r.i32(); // throttle
    const out = {};
    r.array((x) => {
      x.str();
      x.array((p) => {
        const partition = p.i32();
        const error = p.i16();
        p.i64();
        const offset = p.i64();
        out[partition] = error ? { error } : offset;
      });
    });
    return out;
  }

  /** offsets: {partition: bigint} -> {partition: {error, high, records: [...]}} */
  async fetch(topic, offsets, { maxWait = 500, maxBytes = 4 << 20, partitionMaxBytes = 1 << 20 } = {}) {
    const parts = Object.entries(offsets);
    const r = await this.request(1, 4, new Writer().i32(-1).i32(maxWait).i32(1).i32(maxBytes).i8(0)
      .array([topic], (w, t) => w.str(t).array(parts, (w2, [p, off]) => w2.i32(Number(p)).i64(off).i32(partitionMaxBytes))).done());
    r.i32(); // throttle
    const out = {};
    const raw = [];
    r.array((x) => {
      x.str();
      x.array((p) => {
        const partition = p.i32();
        const error = p.i16();
        const high = p.i64();
        p.i64(); // last stable offset
        const aborted = p.i32();
        for (let i = 0; i < aborted; i++) { p.i64(); p.i64(); }
        const records = p.blob();
        raw.push({ partition, error, high, records });
      });
    });
    for (const { partition, error, high, records } of raw) {
      out[partition] = { error, high, records: records ? await decodeRecords(records) : [] };
    }
    return out;
  }

  async close() {
    try { await this.writer.close(); } catch { /* already closed */ }
    try { this.socket.close?.(); } catch { /* ignore */ }
  }
}

/**
 * Consumer for one topic. open(host, port) must return a TLS socket { readable, writable, close? }.
 * offsets: {partition: bigint|null} to resume from (null/missing -> start).
 * start: 'earliest' | 'latest' | ms timestamp (offset of the first message at or after it).
 */
export class KafkaLite {
  constructor({ open, brokers, username, password, topic, clientId = 'trakz' }) {
    this.open = open;
    this.bootstrap = String(brokers).split(',').map((s) => s.trim()).filter(Boolean);
    this.username = username;
    this.password = password;
    this.topic = topic;
    this.clientId = clientId;
    this.conns = new Map(); // broker id -> Conn
    this.leaders = new Map(); // partition -> broker id
    this.brokers = new Map(); // id -> {host, port}
  }

  async #connect(host, port) {
    const c = new Conn(await this.open(host, port), this.clientId);
    await c.saslPlain(this.username, this.password);
    return c;
  }

  async init() {
    const [host, port] = this.bootstrap[0].replace(/^\w+:\/\//, '').split(':');
    const boot = await this.#connect(host, Number(port || 9092));
    const md = await boot.metadata([this.topic]);
    for (const b of md.brokers) this.brokers.set(b.id, b);
    const t = md.topics.find((x) => x.name === this.topic);
    if (!t) throw new Error(`Topic ${this.topic} not found`);
    if (t.error) throw new Error(`Topic ${this.topic}: error ${t.error}${t.error === 29 ? ' (not authorised: check the topic name and credentials)' : t.error === 3 ? ' (unknown topic)' : ''}`);
    for (const p of t.partitions) this.leaders.set(p.partition, p.leader);
    await boot.close();
    return [...this.leaders.keys()];
  }

  async #leaderConn(id) {
    if (!this.conns.has(id)) {
      const b = this.brokers.get(id);
      this.conns.set(id, await this.#connect(b.host, b.port));
    }
    return this.conns.get(id);
  }

  /** Byleader: {brokerId: [partitions]} */
  #byLeader(parts) {
    const out = new Map();
    for (const p of parts) {
      const id = this.leaders.get(Number(p));
      if (!out.has(id)) out.set(id, []);
      out.get(id).push(Number(p));
    }
    return out;
  }

  async offsetsAt(timestamp) {
    const out = {};
    for (const [id, parts] of this.#byLeader(this.leaders.keys())) {
      Object.assign(out, await (await this.#leaderConn(id)).listOffsets(this.topic, parts, timestamp));
    }
    return out;
  }

  /** One fetch round over all partitions. Returns {records, offsets (next to read), lag}. */
  async poll(offsets, opts) {
    const records = [];
    const next = { ...offsets };
    let lag = 0n;
    await Promise.all([...this.#byLeader(Object.keys(offsets))].map(async ([id, parts]) => {
      const c = await this.#leaderConn(id);
      const got = await c.fetch(this.topic, Object.fromEntries(parts.map((p) => [p, offsets[p]])), opts);
      for (const [p, res] of Object.entries(got)) {
        if (res.error === 1) { // offset out of range: restart from the earliest kept
          const e = await c.listOffsets(this.topic, [Number(p)], -2);
          next[p] = e[p];
          continue;
        }
        if (res.error) throw new Error(`Fetch partition ${p}: error ${res.error}`);
        for (const rec of res.records) {
          if (rec.offset < offsets[p]) continue; // batches can start before the requested offset
          records.push({ partition: Number(p), ...rec });
          if (rec.offset + 1n > next[p]) next[p] = rec.offset + 1n;
        }
        lag += res.high > next[p] ? res.high - next[p] : 0n;
      }
    }));
    return { records, offsets: next, lag };
  }

  async close() {
    for (const c of this.conns.values()) await c.close();
    this.conns.clear();
  }
}
