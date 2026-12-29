// SPDX-License-Identifier: GPL-3.0-or-later
// OpenComms Bluetooth talk button for ESP32 boards with Bluetooth LE.
//
// Notifies one byte to the iPhone app: 1 pressed, 0 released.
// Wire the switch between PTT_PIN and GND. The board's own BOOT button works
// too, so you can try it with nothing wired up.
#include <BLEDevice.h>
#include <BLEServer.h>
#if __has_include(<BLE2902.h>)
#include <BLE2902.h>  // removed in version 4 of the ESP32 core, which adds it by itself
#define ADD_2902
#endif

#define SERVICE_UUID "7b1a0001-5c0d-4e0b-9c1e-0c0a4f50454e"
#define STATE_UUID "7b1a0002-5c0d-4e0b-9c1e-0c0a4f50454e"

#if CONFIG_IDF_TARGET_ESP32S3 || CONFIG_IDF_TARGET_ESP32
constexpr int BOOT_BUTTON = 0;
#else  // ESP32-C3 and C6
constexpr int BOOT_BUTTON = 9;
#endif
constexpr int PTT_PIN = 4;  // change to suit your wiring
constexpr uint32_t DEBOUNCE_MS = 15;

BLECharacteristic *state;
volatile bool restartAdvertising = false;

class Link : public BLEServerCallbacks {
  void onDisconnect(BLEServer *) override { restartAdvertising = true; }
};

void setup() {
  pinMode(PTT_PIN, INPUT_PULLUP);
  pinMode(BOOT_BUTTON, INPUT_PULLUP);

  BLEDevice::init("OpenComms PTT");
  BLEServer *server = BLEDevice::createServer();
  server->setCallbacks(new Link());
  BLEService *service = server->createService(SERVICE_UUID);
  state = service->createCharacteristic(STATE_UUID, BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY);
#ifdef ADD_2902
  state->addDescriptor(new BLE2902());
#endif
  uint8_t up = 0;
  state->setValue(&up, 1);
  service->start();

  BLEAdvertising *advertising = BLEDevice::getAdvertising();
  advertising->addServiceUUID(SERVICE_UUID);
  advertising->setScanResponse(true);
  BLEDevice::startAdvertising();
}

void loop() {
  static bool sent = false;
  static uint32_t changedAt = 0;
  bool down = digitalRead(PTT_PIN) == LOW || digitalRead(BOOT_BUTTON) == LOW;
  uint32_t now = millis();

  // Act on the first edge straight away, then ignore contact bounce.
  if (down != sent && now - changedAt >= DEBOUNCE_MS) {
    sent = down;
    changedAt = now;
    uint8_t value = down;
    state->setValue(&value, 1);
    state->notify();
  }
  if (restartAdvertising) {
    restartAdvertising = false;
    delay(100);
    BLEDevice::startAdvertising();
  }
  delay(2);
}
