// SPDX-License-Identifier: AGPL-3.0-or-later
const $ = (id) => document.getElementById(id);
const RECEIVE_SLOTS = 3;
const TAIL_MS = 150; // keep sending briefly after release so the last word isn't cut

const store = {
  get(k) { try { return localStorage.getItem('oc.' + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('oc.' + k, v); } catch { /* private mode */ } },
};

let joined = false; // the user wants to be in
let mic, ws, pc, me, retry, wakeLock, tail;
let audioUp = false;
let held = false;
let channels = [];
let users = [];
let selected = null;
let listen = null; // remembered across reconnects
const speakers = Array.from({ length: RECEIVE_SLOTS }, () => Object.assign(new Audio(), { autoplay: true, playsInline: true }));

$('name').value = store.get('name') ?? '';
$('code').value = store.get('code') ?? '';

const send = (msg) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));

async function openMic() {
  try { if (navigator.audioSession) navigator.audioSession.type = 'play-and-record'; } catch { /* older iOS */ }
  mic = (await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  })).getAudioTracks()[0];
  mic.enabled = false;
  const opened = mic;
  mic.onended = () => opened === mic && joined && restart();
}

function connect() {
  clearTimeout(retry);
  const sock = (ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`));
  sock.onopen = () => send({ type: 'join', name: $('name').value, code: $('code').value, ...(listen && { listen }) });
  sock.onmessage = (e) => sock === ws && receive(JSON.parse(e.data));
  sock.onclose = (e) => {
    if (sock !== ws) return;
    dropAudio();
    if (!joined) return;
    if (e.code === 4003) return leave('That access code is wrong.');
    status('Reconnecting…');
    retry = setTimeout(restart, 1500);
  };
}

async function receive(msg) {
  if (msg.type === 'welcome') {
    me = msg.id;
    channels = msg.channels;
    if (!channels.some((c) => c.id === selected)) selected = channels[0].id;
    $('join').hidden = true;
    $('room').hidden = false;
    store.set('name', $('name').value);
    store.set('code', $('code').value);
    status('Connecting audio…');
    await startAudio();
  } else if (msg.type === 'answer') {
    await pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
  } else if (msg.type === 'state') {
    users = msg.users;
    listen = users.find((u) => u.id === me)?.listen ?? listen;
    render();
  }
}

async function startAudio() {
  const sock = ws;
  const conn = (pc = new RTCPeerConnection());
  conn.addTransceiver(mic, { direction: 'sendonly', sendEncodings: [{ maxBitrate: 24000 }] });
  const inputs = speakers.map(() => conn.addTransceiver('audio', { direction: 'recvonly' }));
  conn.ontrack = ({ track, transceiver, receiver }) => {
    const i = inputs.indexOf(transceiver);
    if (i < 0) return;
    try { receiver.jitterBufferTarget = 40; } catch { /* not supported */ }
    speakers[i].srcObject = new MediaStream([track]);
    speakers[i].play().catch(() => ($('sound').hidden = false));
  };
  conn.onconnectionstatechange = () => {
    if (conn !== pc) return;
    audioUp = conn.connectionState === 'connected';
    if (audioUp) status('Connected');
    else release();
    if (conn.connectionState === 'failed') sock.close();
    render();
  };
  await conn.setLocalDescription(await conn.createOffer());
  // Sent without waiting for candidates: the server learns our address from
  // the first connectivity check.
  if (sock === ws) send({ type: 'offer', sdp: conn.localDescription.sdp });
}

function dropAudio() {
  release();
  if (mic) mic.enabled = false;
  audioUp = false;
  const old = pc;
  pc = null;
  old?.close();
  users = [];
  $('link').textContent = '';
  render();
}

async function restart() {
  if (!joined) return;
  clearTimeout(retry);
  const old = ws;
  ws = null;
  old?.close();
  dropAudio();
  status('Reconnecting…');
  try {
    if (mic?.readyState !== 'live') await openMic();
  } catch {
    status('Mic is off. Reload the page to turn it back on.');
    return;
  }
  if (joined && !ws) connect();
}

function leave(error = '') {
  joined = false;
  clearTimeout(retry);
  const old = ws;
  ws = null;
  old?.close();
  dropAudio();
  mic?.stop();
  mic = null;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  $('room').hidden = true;
  $('join').hidden = false;
  $('go').disabled = false;
  $('joinError').textContent = error;
}

async function keepAwake() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* low power mode */ }
}

/* Push to talk */
function press() {
  if (held || !audioUp) return;
  held = true;
  clearTimeout(tail);
  mic.enabled = true;
  send({ type: 'talk', channel: selected });
  render();
}

function release() {
  if (!held) return;
  held = false;
  render();
  clearTimeout(tail);
  tail = setTimeout(() => {
    if (mic) mic.enabled = false;
    send({ type: 'talk', channel: null });
  }, TAIL_MS);
}

/* Drawing */
const status = (t) => ($('status').textContent = t);

function el(tag, props, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}

function render() {
  const mine = users.find((u) => u.id === me);
  const onAir = held && mine?.talk != null;
  const ptt = $('ptt');
  ptt.disabled = !audioUp;
  ptt.classList.toggle('opening', held && !onAir);
  ptt.classList.toggle('live', onAir);
  $('pttState').textContent = onAir ? 'On air' : held ? 'Opening…' : 'Hold to talk';
  $('pttChannel').textContent = channels.find((c) => c.id === selected)?.name ?? '';

  $('channels').replaceChildren(
    ...channels.map((c) => {
      const talking = users.filter((u) => u.id !== me && u.talk === c.id).map((u) => u.name);
      const here = users.filter((u) => u.id !== me && u.listen.includes(c.id)).map((u) => u.name);
      const hears = !!mine?.listen.includes(c.id);
      const note = c.loop === 'live' ? 'Hear yourself as you talk. Use headphones'
        : mine?.replaying ? 'Playing back…' : 'Plays back when you let go, 30 seconds at most';
      const pick = el('button', { className: 'pick', onclick: () => choose(c.id) },
        el('b', { textContent: c.name }),
        el('span', { textContent: c.loop ? note : talking.length ? `${talking.join(', ')} talking` : here.length ? here.join(', ') : 'No one else listening' }));
      pick.setAttribute('aria-pressed', c.id === selected);
      const hear = el('button', { className: 'hear', textContent: hears ? 'Listening' : 'Muted', onclick: () => send({ type: 'listen', channel: c.id, on: !hears }) });
      hear.setAttribute('aria-pressed', hears);
      hear.setAttribute('aria-label', `Listen to ${c.name}`);
      const li = el('li', {}, pick, ...(c.loop ? [] : [hear]));
      li.classList.toggle('on', c.id === selected);
      li.classList.toggle('live', c.loop === 'replay' ? !!mine?.replaying : talking.length > 0 && hears);
      return li;
    }),
  );
}

function choose(id) {
  if (held) return;
  selected = id;
  if (!channels.find((c) => c.id === id)?.loop) send({ type: 'listen', channel: id, on: true });
  render();
}

setInterval(async () => {
  if (!audioUp || !pc) return;
  let rtt;
  for (const s of (await pc.getStats()).values()) {
    if (s.type === 'candidate-pair' && s.nominated && s.currentRoundTripTime != null) rtt = s.currentRoundTripTime;
  }
  if (audioUp && rtt != null) $('link').textContent = `${Math.round(rtt * 1000)} ms round trip`;
}, 2000);

/* Events */
$('join').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('joinError').textContent = '';
  if (!window.isSecureContext || !navigator.mediaDevices) {
    $('joinError').textContent = 'The mic only works over HTTPS. Open the https:// address instead.';
    return;
  }
  $('go').disabled = true;
  try {
    await openMic();
  } catch (err) {
    $('go').disabled = false;
    $('joinError').textContent = err.name === 'NotAllowedError'
      ? 'The microphone is blocked. Allow it for this site, and for this browser in your phone settings, then try again.'
      : `The microphone did not start (${err.name}: ${err.message}).`;
    return;
  }
  joined = true;
  keepAwake();
  connect();
});
$('leave').addEventListener('click', () => leave());
$('sound').addEventListener('click', () => {
  $('sound').hidden = true;
  for (const s of speakers) if (s.srcObject) s.play().catch(() => ($('sound').hidden = false));
});

const ptt = $('ptt');
ptt.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  ptt.setPointerCapture(e.pointerId);
  press();
});
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) ptt.addEventListener(ev, release);
ptt.addEventListener('contextmenu', (e) => e.preventDefault());

// The space bar is a talk key too, so a keyboard or a Bluetooth button that types a space works.
addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || $('room').hidden) return;
  e.preventDefault();
  if (!e.repeat) press();
});
addEventListener('keyup', (e) => {
  if (e.code !== 'Space' || $('room').hidden) return;
  e.preventDefault();
  release();
});
addEventListener('blur', release);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return release();
  if (!joined) return;
  keepAwake();
  if (!audioUp || mic?.readyState !== 'live' || ws?.readyState !== WebSocket.OPEN) restart();
});
