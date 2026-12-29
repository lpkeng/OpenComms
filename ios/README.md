# OpenComms iPhone app

Hold-to-talk against the same relay as the [talk page](../server/media), and it keeps working with the phone locked. You talk with the on-screen button or a Bluetooth [talk button](../firmware/ptt-button).

It is a prototype. Joining opens the mic and keeps the audio session running, because iOS does not let an app start the mic from the background. That means:

- The orange mic dot stays on while you're joined, and it uses more battery. Sound is only sent while a talk button is held.
- A phone call interrupts it. If the mic doesn't come back by itself, open the app.
- Swiping the app away ends the session.
- It doesn't use Apple's Push to Talk framework, so it needs no paid developer account and no push server.

Beeps: one short high beep means you're on air. A longer low one means you can't talk right now, or you held the button for 2 minutes and it let go.

## Install it without a Mac

1. On GitHub, sign in, open **Actions**, pick the latest green **iPhone app** run and download **OpenComms-ipa**. Unzip it to get `OpenComms.ipa`.
2. On a Windows PC, install [Sideloadly](https://sideloadly.io) and connect the iPhone by USB.
3. Drop in the `.ipa`, enter an Apple ID and start. A spare Apple ID is safest, since you're giving it to a third-party tool.
4. On the iPhone, trust the developer under **Settings > General > VPN & Device Management**, and turn on **Settings > Privacy & Security > Developer Mode**, which restarts the phone.

With a free Apple ID the app stops opening after 7 days. Install it again to renew it.

## Use it

Connect Tailscale, open the app and enter the server address (such as `your-nas.your-tailnet.ts.net:8443`), your name and the access code. For the Bluetooth button, use the **...** menu, then **Talk button**.

The **Event log** in the same menu records presses, time to on air, dropouts and mic interruptions. Copy it after a test.

## Build with a Mac

```bash
brew install xcodegen
cd ios && xcodegen generate && open OpenComms.xcodeproj
```
