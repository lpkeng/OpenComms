// SPDX-License-Identifier: AGPL-3.0-or-later
// Who is talking, who hears them, and which of a listener's audio slots
// carries which talker. No networking in here, so it can be tested alone.

export const MAX_TALKERS = 3;
const REPLAY_MAX = 1500; // packets kept for the replay loopback, 30 s at 20 ms
const REPLAY_WAIT_MS = 300;

/** Private test channels: each person only ever hears themselves. */
export const LOOPBACK = [
  { id: 'loop-live', name: 'Loopback live', loop: 'live' },
  { id: 'loop-replay', name: 'Loopback replay', loop: 'replay' },
];
const CLOCK = 48000; // Opus RTP clock

/** One outgoing audio stream to a listener. Successive talkers share it, so
 *  sequence numbers and timestamps are rewritten to stay continuous. */
export class Slot {
  constructor(write) {
    this.write = write;
    this.from = null;
    this.fresh = false;
    this.seq = 0;
    this.ts = 0;
    this.at = 0;
    this.seqOff = 0;
    this.tsOff = 0;
  }

  assign(talker) {
    this.from = talker;
    this.fresh = true;
  }

  forward(pkt, now = performance.now()) {
    const { sequenceNumber: seq, timestamp: ts } = pkt.header;
    const start = this.fresh;
    if (start) {
      const gap = this.at ? Math.max(960, Math.round(((now - this.at) * CLOCK) / 1000)) : 960;
      this.seqOff = (this.seq + 1 - seq) & 0xffff;
      this.tsOff = (this.ts + gap - ts) >>> 0;
      this.fresh = false;
    }
    const outSeq = (seq + this.seqOff) & 0xffff;
    const outTs = (ts + this.tsOff) >>> 0;
    // Only move forward: a late packet must not rewind the next talker's start.
    if (start || ((outSeq - this.seq) & 0xffff) < 0x8000) {
      this.seq = outSeq;
      this.ts = outTs;
      this.at = now;
    }
    this.write(pkt, outSeq, outTs, start);
  }
}

export class Hub {
  constructor(channels) {
    this.channels = channels;
    this.clients = new Set();
    this.clock = 0;
    this.onChange = () => {};
  }

  find(channel) {
    return this.channels.find((c) => c.id === channel);
  }

  has(channel) {
    return !!this.find(channel);
  }

  add(client) {
    client.listen = new Set(this.channels.slice(0, 1).map((c) => c.id));
    client.talk = null;
    client.talkSince = 0;
    client.slots = [];
    client.recording = [];
    client.replaying = false;
    this.clients.add(client);
  }

  remove(client) {
    if (!this.clients.delete(client)) return;
    client.talk = null;
    this.stopReplay(client);
    this.rebalance();
  }

  setSlots(client, slots) {
    client.slots = slots;
    this.rebalance();
  }

  setListen(client, channel, on) {
    if (!this.has(channel) || this.find(channel).loop) return false;
    if (on) client.listen.add(channel);
    else client.listen.delete(channel);
    this.rebalance();
    return true;
  }

  /** channel = null releases the key. */
  setTalk(client, channel) {
    if (channel !== null && !this.has(channel)) return false;
    if (client.talk === channel) return true;
    const replay = channel === null && this.find(client.talk)?.loop === 'replay';
    this.stopReplay(client);
    client.talk = channel;
    client.talkSince = ++this.clock;
    if (replay && client.recording.length) this.startReplay(client);
    else client.recording = [];
    this.rebalance();
    return true;
  }

  /** Play a recording back to the person who made it, at its original pace. */
  startReplay(client) {
    const packets = client.recording;
    client.recording = [];
    client.replaying = true;
    const first = packets[0].header.timestamp;
    const begin = performance.now() + REPLAY_WAIT_MS;
    let i = 0;
    const step = () => {
      const now = performance.now();
      const due = (p) => begin + ((p.header.timestamp - first) | 0) / (CLOCK / 1000);
      while (i < packets.length && due(packets[i]) <= now) {
        for (const s of client.slots) if (s.from === client) s.forward(packets[i], now);
        i++;
      }
      if (i < packets.length) {
        client.replayTimer = setTimeout(step, Math.max(1, due(packets[i]) - performance.now()));
      } else {
        this.stopReplay(client);
        this.rebalance();
        this.onChange();
      }
    };
    client.replayTimer = setTimeout(step, REPLAY_WAIT_MS);
  }

  stopReplay(client) {
    clearTimeout(client.replayTimer);
    client.replaying = false;
  }

  hears(listener, talker) {
    const loop = this.find(talker.talk)?.loop;
    if (talker === listener) return loop === 'live' || talker.replaying;
    return !loop && listener.listen.has(talker.talk);
  }

  /** Give every listener their most recent talkers. Only loopback plays you to yourself. */
  rebalance() {
    const talkers = [...this.clients].filter((c) => c.talk !== null || c.replaying).sort((a, b) => b.talkSince - a.talkSince);
    for (const listener of this.clients) {
      const want = talkers.filter((t) => this.hears(listener, t)).slice(0, listener.slots.length);
      for (const s of listener.slots) if (s.from && !want.includes(s.from)) s.from = null;
      for (const t of want) {
        if (listener.slots.some((s) => s.from === t)) continue;
        listener.slots.find((s) => !s.from).assign(t);
      }
    }
  }

  /** Audio from a client. Dropped unless their key is down. */
  audio(client, pkt) {
    if (client.talk === null) return;
    if (this.find(client.talk).loop === 'replay') {
      if (client.recording.length < REPLAY_MAX) client.recording.push(pkt);
      return;
    }
    for (const listener of this.clients) {
      for (const s of listener.slots) if (s.from === client) s.forward(pkt);
    }
  }

  snapshot() {
    return [...this.clients].map((c) => ({ id: c.id, name: c.name, listen: [...c.listen], talk: c.talk, replaying: c.replaying }));
  }
}
