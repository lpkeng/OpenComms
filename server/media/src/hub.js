// SPDX-License-Identifier: AGPL-3.0-or-later
// Who is talking, who hears them, and which of a listener's audio slots
// carries which talker. No networking in here, so it can be tested alone.

export const MAX_TALKERS = 3;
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
  }

  has(channel) {
    return this.channels.some((c) => c.id === channel);
  }

  add(client) {
    client.listen = new Set(this.channels.slice(0, 1).map((c) => c.id));
    client.talk = null;
    client.talkSince = 0;
    client.slots = [];
    this.clients.add(client);
  }

  remove(client) {
    if (!this.clients.delete(client)) return;
    client.talk = null;
    this.rebalance();
  }

  setSlots(client, slots) {
    client.slots = slots;
    this.rebalance();
  }

  setListen(client, channel, on) {
    if (!this.has(channel)) return false;
    if (on) client.listen.add(channel);
    else client.listen.delete(channel);
    this.rebalance();
    return true;
  }

  /** channel = null releases the key. */
  setTalk(client, channel) {
    if (channel !== null && !this.has(channel)) return false;
    if (client.talk === channel) return true;
    client.talk = channel;
    client.talkSince = ++this.clock;
    this.rebalance();
    return true;
  }

  /** Give every listener their most recent talkers, never themselves. */
  rebalance() {
    const talkers = [...this.clients].filter((c) => c.talk !== null).sort((a, b) => b.talkSince - a.talkSince);
    for (const listener of this.clients) {
      const want = talkers.filter((t) => t !== listener && listener.listen.has(t.talk)).slice(0, listener.slots.length);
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
    for (const listener of this.clients) {
      for (const s of listener.slots) if (s.from === client) s.forward(pkt);
    }
  }

  snapshot() {
    return [...this.clients].map((c) => ({ id: c.id, name: c.name, listen: [...c.listen], talk: c.talk }));
  }
}
