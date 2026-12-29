# OpenComms media relay and talk page

Hold-to-talk voice between phones and computers, in the browser. It is a prototype for proving the sound and delay before the native iPhone app and the beltpack firmware.

- Audio is Opus over WebRTC. The relay forwards each talker's packets without re-encoding, never back to the talker, and each listener hears at most the 3 most recent talkers.
- One access code for everyone. Channels come from a setting.
- Two private test channels: **Loopback live** plays you to yourself as you talk (use headphones), and **Loopback replay** plays it back when you let go.
- **Stats** shows delay, loss, jitter, data use and the route, with a button to copy them. Estimated voice delay is the round trip, plus the playback buffer, plus one 20 ms audio frame. It leaves out the phone's own mic, speaker and Bluetooth delay.
- The page must stay open with the screen on. iOS stops the mic when the phone locks.

Not yet: beltpack UDP audio, channels and people from the portal's comms plan, separate logins, talker priority.

This prototype is written in Node (werift). The architecture doc still plans Go and Pion for the production relay.

## Run it on an Unraid NAS

You need Tailscale on the NAS itself and on each phone, because iPhones only allow the mic on an HTTPS page and Tailscale supplies the certificate. HTTPS certificates must be turned on in the Tailscale admin console (DNS page).

In the Unraid terminal, download and build:

```bash
mkdir -p /tmp/opencomms && cd /tmp/opencomms
curl -L https://github.com/lpkeng/OpenComms/archive/refs/heads/talk-page.tar.gz | tar xz --strip-components=1
docker build -t opencomms-media server/media
```

Start it, with your own access code (8 characters or more):

```bash
docker run -d --name opencomms-media --restart unless-stopped --network host \
  -e OC_ACCESS_CODE='change-this-code' \
  -e OC_CHANNELS='Pit,Engineers,Driver' \
  opencomms-media
```

Give it an HTTPS address inside your tailnet:

```bash
tailscale serve --bg --https=8443 http://127.0.0.1:8090
```

That prints an address such as `https://your-nas.your-tailnet.ts.net:8443`. Open it in Safari on each phone, with Tailscale connected.

To update, run the download and build again, then `docker rm -f opencomms-media` and the `docker run` line.

Do not forward these ports on your router. The access code is the only login.

## Settings

| Variable | Default | Purpose |
|---|---|---|
| `OC_ACCESS_CODE` | random, printed in the log | Code everyone types to join |
| `OC_CHANNELS` | `Pit,Engineers,Driver` | Channel names, comma separated |
| `OC_PORT` | `8090` | Web page and signalling (TCP) |
| `OC_UDP_PORTS` | `40000-40100` | Audio ports. Each person uses several |
| `OC_ADDRESSES` | none | Extra IP addresses to offer phones. Only needed without `--network host` |

## If it doesn't connect

- **"The mic only works over HTTPS":** use the `https://` address, not the NAS's IP.
- **Stuck on "Connecting audio…":** the page loaded but UDP isn't getting through. Check that the container uses host networking, and look at `docker logs opencomms-media`.

## Develop

```bash
cd server/media
npm install
OC_ACCESS_CODE=testcode1 npm start   # http://localhost:8090, where the mic works without HTTPS
npm test
```
