// SPDX-License-Identifier: AGPL-3.0-or-later
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { MediaStreamTrack, RTCPeerConnection, RTCRtpCodecParameters } from 'werift';
import { WebSocketServer } from 'ws';
import { Hub, LOOPBACK, MAX_TALKERS, Slot } from './hub.js';

const WEB = new URL('../web/', import.meta.url);
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
const HEADERS = {
  'Cache-Control': 'no-cache',
  'Content-Security-Policy': "default-src 'self'; connect-src 'self' ws: wss:; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const digest = (s) => createHash('sha256').update(s).digest();

/** Every IPv4 address a phone might reach us on, LAN and Tailscale included. */
function localAddresses() {
  return Object.entries(networkInterfaces())
    .filter(([name]) => !/^(lo|docker|veth|virbr|br-)/.test(name))
    .flatMap(([, list]) => list)
    .filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))
    .map((a) => a.address);
}

export function startServer({ port = 8090, code, channels, udpPorts = [40000, 40100], addresses = [], log = console.log }) {
  const hub = new Hub([...channels, ...LOOPBACK]);
  const secret = digest(code);
  let nextTry = 0; // wrong codes are limited to one a second, across everyone

  const http = createServer((req, res) => {
    const path = req.url.split('?')[0];
    if (path === '/healthz') return res.writeHead(200).end('ok');
    const file = Object.hasOwn(FILES, path) && FILES[path];
    if (!file || req.method !== 'GET') return res.writeHead(404).end();
    res.writeHead(200, { ...HEADERS, 'Content-Type': file[1] }).end(readFileSync(new URL(file[0], WEB)));
  });

  const wss = new WebSocketServer({
    server: http,
    path: '/ws',
    maxPayload: 64 * 1024,
    verifyClient: ({ origin, req }) => {
      try {
        const { host } = new URL(origin);
        return host === req.headers.host || host === req.headers['x-forwarded-host'];
      } catch {
        return false;
      }
    },
  });

  const send = (c, msg) => c.ws.readyState === 1 && c.ws.send(JSON.stringify(msg));
  const broadcast = () => {
    const msg = { type: 'state', users: hub.snapshot() };
    for (const c of hub.clients) send(c, msg);
  };
  hub.onChange = broadcast;

  async function connectAudio(client, sdp) {
    const opus = new RTCRtpCodecParameters({
      mimeType: 'audio/opus',
      clockRate: 48000,
      channels: 2,
      parameters: 'minptime=10;useinbandfec=1',
    });
    const pc = new RTCPeerConnection({
      codecs: { audio: [opus], video: [] },
      iceServers: [],
      iceUseDefaultStunServer: false,
      iceUseIpv6: false,
      iceUseTcp: false,
      icePortRange: udpPorts,
      iceAdditionalHostAddresses: [...new Set([...localAddresses(), ...addresses])],
    });
    client.pc = pc;
    pc.onTrack.subscribe((track) => track.onReceiveRtp.subscribe((pkt) => hub.audio(client, pkt)));
    pc.connectionStateChange.subscribe((s) => {
      log(`${client.name}: audio ${s}`);
      if (s === 'failed') client.ws.close(4000, 'audio failed');
    });
    await pc.setRemoteDescription({ type: 'offer', sdp });
    // The page offers its mic, plus one receive-only line per talker slot.
    // werift reports offerDirection from our side, so those read 'sendonly'.
    const out = pc.getTransceivers().filter((t) => t.offerDirection === 'sendonly');
    const slots = [];
    for (const t of out.slice(0, MAX_TALKERS)) {
      const track = new MediaStreamTrack({ kind: 'audio' });
      await t.sender.replaceTrack(track);
      t.setDirection('sendonly');
      slots.push(
        new Slot((pkt, seq, ts, marker) => {
          const copy = pkt.clone();
          Object.assign(copy.header, { sequenceNumber: seq, timestamp: ts, marker, extension: false, extensions: [] });
          track.writeRtp(copy);
        }),
      );
    }
    await pc.setLocalDescription(await pc.createAnswer());
    if (!hub.clients.has(client)) return pc.close();
    hub.setSlots(client, slots);
    send(client, { type: 'answer', sdp: pc.localDescription.sdp });
  }

  function join(ws, msg) {
    if (Date.now() < nextTry) return ws.close(4008, 'try again');
    if (typeof msg.code !== 'string' || !timingSafeEqual(digest(msg.code.trim()), secret)) {
      nextTry = Date.now() + 1000;
      return ws.close(4003, 'wrong code');
    }
    const name = String(msg.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 24) || 'Guest';
    const client = { id: randomUUID(), name, ws };
    hub.add(client);
    if (Array.isArray(msg.listen)) {
      client.listen = new Set(msg.listen.filter((c) => hub.has(c) && !hub.find(c).loop));
    }
    log(`${name} joined`);
    send(client, { type: 'welcome', id: client.id, channels: hub.channels });
    broadcast();
    return client;
  }

  function handle(client, msg) {
    if (msg.type === 'offer' && !client.pc && typeof msg.sdp === 'string') {
      connectAudio(client, msg.sdp).catch((e) => {
        log(`${client.name}: could not set up audio: ${e.message}`);
        client.ws.close(4000, 'audio failed');
      });
    } else if (msg.type === 'talk') {
      if (msg.channel !== null && !client.slots.length) return;
      if (hub.setTalk(client, msg.channel ?? null)) broadcast();
    } else if (msg.type === 'listen') {
      if (hub.setListen(client, msg.channel, !!msg.on)) broadcast();
    }
  }

  wss.on('connection', (ws) => {
    let client;
    ws.alive = true;
    const joinTimer = setTimeout(() => client ?? ws.close(4001, 'no join'), 10_000);
    ws.on('pong', () => (ws.alive = true));
    ws.on('error', () => {});
    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(data);
      } catch {
        return ws.close(1007);
      }
      if (!msg || typeof msg !== 'object') return ws.close(1007);
      if (client) handle(client, msg);
      else if (msg.type === 'join') client = join(ws, msg);
    });
    ws.on('close', () => {
      clearTimeout(joinTimer);
      if (!client) return;
      hub.remove(client);
      client.pc?.close();
      log(`${client.name} left`);
      broadcast();
    });
  });

  // A phone that drops off the network must not leave its key stuck down.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) ws.terminate();
      ws.alive = false;
      ws.ping();
    }
  }, 4000);

  return new Promise((resolve, reject) => {
    http.once('error', reject);
    http.listen(port, () =>
      resolve({
        port: http.address().port,
        hub,
        close: () => {
          clearInterval(heartbeat);
          for (const ws of wss.clients) ws.terminate();
          return new Promise((r) => http.close(r));
        },
      }),
    );
  });
}
