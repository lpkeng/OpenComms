// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomBytes } from 'node:crypto';
import { startServer } from './server.js';

const env = process.env;
const list = (s) => (s ?? '').split(',').map((x) => x.trim()).filter(Boolean);

let code = env.OC_ACCESS_CODE?.trim();
if (!code) {
  code = randomBytes(5).toString('hex');
  console.log(`No OC_ACCESS_CODE set. Using this one until the next restart: ${code}`);
} else if (code.length < 8) {
  console.error('OC_ACCESS_CODE must be at least 8 characters.');
  process.exit(1);
}

const channels = [...new Set(list(env.OC_CHANNELS ?? 'Pit,Engineers,Driver'))].map((name, i) => ({ id: i + 1, name }));
const udpPorts = (env.OC_UDP_PORTS ?? '40000-40100').split('-').map(Number);
if (!channels.length || udpPorts.length !== 2 || !(udpPorts[0] < udpPorts[1])) {
  console.error('Check OC_CHANNELS and OC_UDP_PORTS (for example 40000-40100).');
  process.exit(1);
}

const server = await startServer({
  port: Number(env.OC_PORT ?? 8090),
  code,
  channels,
  udpPorts,
  addresses: list(env.OC_ADDRESSES),
});
console.log(`OpenComms talk page on port ${server.port}, audio on UDP ${udpPorts.join('-')}`);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close().then(() => process.exit(0)));
