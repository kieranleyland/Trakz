import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { Duplex } from 'node:stream';
import { FrameParser, runStomp } from '../src/stomp-lite.js';

const enc = new TextEncoder();

test('parser handles split chunks, heart-beats, content-length and escapes', () => {
  const frames = [];
  const p = new FrameParser((f) => frames.push(f));
  const raw = '\n\nMESSAGE\ndestination:/topic/x\nweird\\cname:a\\nb\n\n[{"a":1}]\0\nMESSAGE\ncontent-length:5\n\nab\0cd\0';
  const bytes = enc.encode(raw);
  for (let i = 0; i < bytes.length; i += 7) p.push(bytes.subarray(i, i + 7));
  assert.equal(frames.length, 2);
  assert.equal(frames[0].headers['weird:name'], 'a\nb');
  assert.equal(frames[0].body, '[{"a":1}]');
  assert.equal(frames[1].body, 'ab\0cd');
});

test('runStomp connects, subscribes and delivers messages from a fake broker', async () => {
  const seen = [];
  const server = net.createServer((sock) => {
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString();
      if (buf.includes('CONNECT\n') && !sock.connected) {
        sock.connected = true;
        assert.match(buf, /login:user\n/);
        assert.match(buf, /passcode:p\\cw\n/);
        sock.write('CONNECTED\nversion:1.2\nheart-beat:0,0\n\n\0');
      }
      if (buf.includes('SUBSCRIBE\n') && !sock.subscribed) {
        sock.subscribed = true;
        assert.match(buf, /destination:\/topic\/TD_ALL_SIG_AREA/);
        sock.write('MESSAGE\ndestination:/topic/TD_ALL_SIG_AREA\nmessage-id:1\n\n[{"CT_MSG":{"area_id":"ZZ"}}]\0');
        sock.write('\nMESSAGE\ndestination:/topic/TD_ALL_SIG_AREA\nmessage-id:2\n\n[{"CT_MSG":{"area_id":"YY"}}]\0');
        setTimeout(() => sock.end(), 50);
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const sock = net.connect(server.address().port, '127.0.0.1');
  await new Promise((r) => sock.once('connect', r));
  await runStomp(Duplex.toWeb(sock), {
    login: 'user',
    passcode: 'p:w',
    destination: '/topic/TD_ALL_SIG_AREA',
    onMessage: (body) => seen.push(JSON.parse(body)[0].CT_MSG.area_id),
  });
  server.close();
  assert.deepEqual(seen, ['ZZ', 'YY']);
});
