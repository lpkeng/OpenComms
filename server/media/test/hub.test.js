// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Hub, LOOPBACK, Slot } from '../src/hub.js';

const pkt = (sequenceNumber, timestamp) => ({ header: { sequenceNumber, timestamp } });
function setup(names) {
  const hub = new Hub([{ id: 1, name: 'Pit' }, { id: 2, name: 'Driver' }, ...LOOPBACK]);
  return [hub, ...names.map((name) => {
    const c = { id: name, name, heard: [] };
    hub.add(c);
    hub.setSlots(c, Array.from({ length: 3 }, () => new Slot((_p, seq) => c.heard.push(seq))));
    return c;
  })];
}
const hearing = (c) => c.slots.map((s) => s.from?.name).filter(Boolean).sort();

test('audio only flows while the key is down, and never back to the talker', () => {
  const [hub, a, b] = setup(['a', 'b']);
  hub.audio(a, pkt(1, 0));
  hub.setTalk(a, 1);
  hub.audio(a, pkt(2, 960));
  hub.setTalk(a, null);
  hub.audio(a, pkt(3, 1920));
  assert.equal(b.heard.length, 1);
  assert.equal(a.heard.length, 0);
});

test('only people listening to the channel hear it', () => {
  const [hub, a, b, c] = setup(['a', 'b', 'c']);
  hub.setListen(c, 2, true);
  hub.setTalk(a, 2);
  assert.deepEqual(hearing(b), []);
  assert.deepEqual(hearing(c), ['a']);
  hub.setListen(b, 2, true); // joins mid-sentence
  assert.deepEqual(hearing(b), ['a']);
});

test('the three most recent talkers are heard, and a displaced one comes back', () => {
  const [hub, a, b, c, d, e] = setup(['a', 'b', 'c', 'd', 'e']);
  for (const t of [a, b, c, d]) hub.setTalk(t, 1);
  assert.deepEqual(hearing(e), ['b', 'c', 'd']);
  hub.setTalk(d, null);
  assert.deepEqual(hearing(e), ['a', 'b', 'c']);
  hub.remove(c);
  assert.deepEqual(hearing(e), ['a', 'b']);
});

test('unknown channels are refused', () => {
  const [hub, a] = setup(['a']);
  assert.equal(hub.setTalk(a, 9), false);
  assert.equal(hub.setTalk(a, undefined), false);
  assert.equal(a.talk, null);
});

test('sequence and timestamps stay continuous across talkers and wraparound', () => {
  const out = [];
  const slot = new Slot((_p, seq, ts, start) => out.push([seq, ts, start]));
  slot.assign('a');
  slot.forward(pkt(65534, 4294966000), 1000);
  slot.forward(pkt(65535, 4294966960), 1020);
  slot.forward(pkt(0, 624), 1040);
  slot.assign('b');
  slot.forward(pkt(500, 7), 2040);
  const seqs = out.map((o) => o[0]);
  assert.deepEqual(seqs, [1, 2, 3, 4]);
  assert.deepEqual(out.map((o) => o[2]), [true, false, false, true]);
  assert.equal(out[2][1] - out[1][1], 960);
  assert.equal(out[3][1] - out[2][1], 48000); // one second of silence
});

test('live loopback is heard only by the talker', () => {
  const [hub, a, b] = setup(['a', 'b']);
  assert.equal(hub.setListen(b, 'loop-live', true), false);
  hub.setTalk(a, 'loop-live');
  hub.audio(a, pkt(1, 0));
  assert.equal(a.heard.length, 1);
  assert.equal(b.heard.length, 0);
});

test('replay loopback plays back after release, and a new press cancels it', async () => {
  const [hub, a, b] = setup(['a', 'b']);
  const done = new Promise((r) => (hub.onChange = r));
  const say = () => {
    hub.setTalk(a, 'loop-replay');
    for (let i = 0; i < 5; i++) hub.audio(a, pkt(i, i * 960));
  };
  say();
  assert.equal(a.heard.length, 0);
  hub.setTalk(a, null);
  await done;
  assert.equal(a.heard.length, 5);
  assert.equal(b.heard.length, 0);
  assert.deepEqual(hearing(a), []);
  say();
  hub.setTalk(a, null);
  hub.setTalk(a, 1);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(a.heard.length, 5);
  assert.deepEqual(hearing(b), ['a']);
});
