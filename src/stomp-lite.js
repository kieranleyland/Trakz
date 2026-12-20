// Minimal STOMP 1.2 client over a web-streams socket ({ readable, writable }).
// Works with Cloudflare Workers' `connect()` (cloudflare:sockets) and with Node via Duplex.toWeb().
// Only what the Network Rail feeds need: CONNECT, SUBSCRIBE (ack:auto), MESSAGE, ERROR, heart-beats.

const enc = new TextEncoder();
const dec = new TextDecoder();

function frame(command, headers = {}, body = '') {
  const head = Object.entries(headers)
    .map(([k, v]) => `${k}:${String(v).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/:/g, '\\c')}`)
    .join('\n');
  return enc.encode(`${command}\n${head}\n\n${body}\0`);
}

const unescape = (v) => v.replace(/\\(.)/g, (_, c) => ({ n: '\n', c: ':', '\\': '\\', r: '\r' })[c] ?? c);

/** Incremental STOMP frame parser over bytes. Calls onFrame({command, headers, body}). */
export class FrameParser {
  constructor(onFrame) {
    this.onFrame = onFrame;
    this.buf = new Uint8Array(0);
  }

  push(chunk) {
    const merged = new Uint8Array(this.buf.length + chunk.length);
    merged.set(this.buf);
    merged.set(chunk, this.buf.length);
    this.buf = merged;
    for (;;) {
      // Skip heart-beat EOLs between frames
      let start = 0;
      while (start < this.buf.length && (this.buf[start] === 0x0a || this.buf[start] === 0x0d)) start++;
      if (start) this.buf = this.buf.subarray(start);
      if (!this.buf.length) return;
      // Find end of headers (\n\n)
      let hdrEnd = -1;
      for (let i = 0; i < this.buf.length - 1; i++) {
        if (this.buf[i] === 0x0a && (this.buf[i + 1] === 0x0a || (this.buf[i + 1] === 0x0d && this.buf[i + 2] === 0x0a))) {
          hdrEnd = i;
          break;
        }
      }
      if (hdrEnd < 0) return;
      const bodyStart = hdrEnd + (this.buf[hdrEnd + 1] === 0x0d ? 3 : 2);
      const lines = dec.decode(this.buf.subarray(0, hdrEnd)).split(/\r?\n/);
      const command = lines.shift();
      const headers = {};
      for (const line of lines) {
        const idx = line.indexOf(':');
        if (idx < 0) continue;
        const k = unescape(line.slice(0, idx));
        if (!(k in headers)) headers[k] = unescape(line.slice(idx + 1));
      }
      let bodyEnd;
      if (headers['content-length'] !== undefined) {
        bodyEnd = bodyStart + Number(headers['content-length']);
        if (this.buf.length < bodyEnd + 1) return;
      } else {
        bodyEnd = this.buf.indexOf(0, bodyStart);
        if (bodyEnd < 0) return;
      }
      const body = dec.decode(this.buf.subarray(bodyStart, bodyEnd));
      this.buf = this.buf.subarray(bodyEnd + 1);
      this.onFrame({ command, headers, body });
    }
  }
}

/**
 * Connect, subscribe and stream messages. Resolves when the connection ends; rejects on error.
 * @param {{readable: ReadableStream, writable: WritableStream}} socket
 */
export async function runStomp(socket, { login, passcode, destination, clientId, heartbeatMs = 15000, onConnected, onMessage, signal }) {
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  let hb;
  let lastRx = Date.now();
  let failure = null;
  const send = (bytes) => writer.write(bytes);

  const parser = new FrameParser((f) => {
    if (f.command === 'CONNECTED') {
      const [, serverWants] = (f.headers['heart-beat'] || '0,0').split(',').map(Number);
      const every = serverWants ? Math.max(serverWants, heartbeatMs) : heartbeatMs;
      hb = setInterval(() => {
        send(enc.encode('\n')).catch(() => {});
        if (Date.now() - lastRx > every * 3) {
          failure = new Error('STOMP heart-beat timeout');
          reader.cancel().catch(() => {});
        }
      }, every);
      send(frame('SUBSCRIBE', { id: '1', destination, ack: 'auto' }));
      onConnected?.(f.headers);
    } else if (f.command === 'MESSAGE') {
      onMessage(f.body, f.headers);
    } else if (f.command === 'ERROR') {
      failure = new Error(`STOMP ERROR: ${f.headers.message || ''} ${f.body}`.trim());
      reader.cancel().catch(() => {});
    }
  });

  // Closing on purpose (rotation): say goodbye, so Network Rail frees the session at once instead of holding it
  // (sessions it still holds count against the account and new logins fail with "AMQ339009 Exception getting session")
  signal?.addEventListener('abort', () => {
    send(frame('DISCONNECT', {})).catch(() => {}).finally(() => setTimeout(() => reader.cancel().catch(() => {}), 500));
  });

  const headers = { 'accept-version': '1.2', host: '/', login, passcode, 'heart-beat': `${heartbeatMs},${heartbeatMs}` };
  if (clientId) headers['client-id'] = clientId;
  await send(frame('CONNECT', headers));

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      lastRx = Date.now();
      parser.push(value);
    }
  } finally {
    clearInterval(hb);
    try { await writer.close(); } catch { /* already closed */ }
    try { socket.close?.(); } catch { /* already closed */ }
  }
  if (failure) throw failure;
}
