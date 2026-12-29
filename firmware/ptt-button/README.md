# Bluetooth talk button

Firmware for an ESP32 board with Bluetooth LE (ESP32, S3, C3 or C6) that acts as the talk button for the [iPhone app](../../ios).

- Open `ptt-button.ino` in the Arduino IDE with Espressif's ESP32 boards installed, **version 3.3.x** (version 4 dropped the Bluetooth library this uses). Set **Partition Scheme** to **Huge APP**, then upload.
- The board's own **BOOT** button works as a talk button straight away. To use your own switch, wire it between **GPIO 4** and **GND**, or change `PTT_PIN`.
- In the app, open the **...** menu, choose **Talk button** and pick **OpenComms PTT**. Don't pair it in the iPhone's Bluetooth settings.

If the button loses its connection while pressed, the app lets go of the channel.

There is no pairing security yet: another phone nearby could connect to the button. Fine for testing, not for race day.

Service `7b1a0001-5c0d-4e0b-9c1e-0c0a4f50454e`, characteristic `7b1a0002-…`: one byte, `1` pressed, `0` released, by notification.
