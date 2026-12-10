#include <Arduino.h>
#include <ArduinoJson.h>
#include <NimBLEDevice.h>
#include <Preferences.h>
#include <atomic>
#include <deque>
#include "RobotCore.h"

using namespace cubotino;

namespace {
constexpr char kService[] = "e35b1000-75bb-4e92-87c0-10aabeef0001";
constexpr char kRx[] = "e35b1001-75bb-4e92-87c0-10aabeef0001";
constexpr char kTx[] = "e35b1002-75bb-4e92-87c0-10aabeef0001";
constexpr std::size_t kLineSize = 1024;
constexpr int kLidChannel = 0, kCubeChannel = 1;

struct Command { uint32_t session; char text[kLineSize]; };
struct Notification { uint32_t session; std::string text; std::size_t offset = 0; };
QueueHandle_t commands;
NimBLECharacteristic* tx = nullptr;
Preferences preferences;
bool storageAvailable = false;
std::atomic<bool> connected{false}, fault{false};
std::atomic<uint32_t> session{0};
LineReader<kLineSize> bleReader, serialReader;
std::deque<Notification> outgoing;
uint32_t lastNotify = 0;
Upload upload;

void publish(JsonDocument& message);
void event(const char* name);
struct Hardware : IO {
  void write(Servo servo, int us) override {
    // Values are bounded in the portable engine / config validator.
    const int channel = servo == Servo::Lid ? kLidChannel : kCubeChannel;
    const uint32_t duty = us == 0 ? 0 : (static_cast<uint32_t>(us) * 65535u + 10000u) / 20000u;
    ledcWrite(channel, duty);
  }
  void event(const char* name) override { ::event(name); }
} hardware;
Engine engine(hardware);

void addState(JsonDocument& message) {
  auto state = message["state"].to<JsonObject>();
  state["busy"] = engine.busy();
  state["homed"] = engine.homed;
  state["positionKnown"] = engine.positionKnown;
  state["holderPosition"] = engine.holderPosition();
  state["calibrated"] = engine.calibrated;
  state["done"] = engine.done;
  state["total"] = engine.total;
}
void publish(JsonDocument& message) {
  addState(message);
  std::string text;
  serializeJson(message, text);
  Serial.println(text.c_str());
  if (!connected) return;
  // A slow subscriber must never accumulate unbounded progress messages.
  if (outgoing.size() >= 8) { fault = true; return; }
  outgoing.push_back({session.load(), text + '\n', 0});
}
void event(const char* name) {
  JsonDocument response;
  response["event"] = name;
  publish(response);
}
void settingsJson(JsonObject target, const Config& config) {
  for (const auto& field : kFields) target[field.name] = config.*(field.member);
}
const char* readConfig(JsonVariantConst source, Config& result, bool allowLegacy = false) {
  const bool original = allowLegacy && source.size() == 14 && source["settleMs"].isNull() && source["lidAccel"].isNull();
  const bool previous = allowLegacy && source.size() == 15 && source["lidAccel"].isNull();
  if (!source.is<JsonObjectConst>() || (source.size() != kFields.size() && !original && !previous))
    return "Send all 16 calibration settings";
  for (const auto& field : kFields) {
    // Saved records gain defaults; older clients preserve current new fields.
    if ((original && field.member == &Config::settleMs) ||
        ((original || previous) && field.member == &Config::lidAccel)) continue;
    if (!source[field.name].is<int>()) return "Calibration settings must be integers";
    result.*(field.member) = source[field.name].as<int>();
  }
  return validateConfig(result);
}
bool persist(const Config& config, bool calibrated) {
  if (!storageAvailable) return false;
  JsonDocument record;
  record["version"] = 3;
  record["calibrated"] = calibrated;
  settingsJson(record["settings"].to<JsonObject>(), config);
  String text;
  serializeJson(record, text);
  return preferences.putString("settings", text) == text.length();
}
void loadSettings() {
  storageAvailable = preferences.begin("cubotino-ble", false);
  if (!storageAvailable) return;
  const String saved = preferences.getString("settings", "");
  JsonDocument record;
  Config candidate;
  if (saved.length() && !deserializeJson(record, saved) &&
      ((record["version"] == 1 && record["settings"].size() == 14) ||
       (record["version"] == 2 && record["settings"].size() == 15) ||
       (record["version"] == 3 && record["settings"].size() == 16)) &&
      record["calibrated"].is<bool>() &&
      !readConfig(record["settings"], candidate, record["version"] != 3)) {
    engine.config = candidate;
    engine.calibrated = record["calibrated"].as<bool>();
  }
}

void enqueue(LineReader<kLineSize>& reader, const uint8_t* bytes, std::size_t size) {
  for (std::size_t i = 0; i < size; ++i) {
    const auto result = reader.push(static_cast<char>(bytes[i]));
    if (result == LineReader<kLineSize>::Oversized) { fault = true; continue; }
    if (result == LineReader<kLineSize>::Complete && reader.buffer[0]) {
      Command command{};
      command.session = session.load();
      std::strncpy(command.text, reader.buffer.data(), sizeof(command.text) - 1);
      if (xQueueSend(commands, &command, 0) != pdTRUE) fault = true;
    }
  }
}
class RxCallbacks : public NimBLECharacteristicCallbacks {
  void onWrite(NimBLECharacteristic* characteristic, NimBLEConnInfo&) override {
    const auto value = characteristic->getValue();
    enqueue(bleReader, value.data(), value.size());
  }
} rxCallbacks;
class ServerCallbacks : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer* server, NimBLEConnInfo& info) override {
    ++session; bleReader.clear(); connected = true;
    server->updateConnParams(info.getConnHandle(), 24, 40, 0, 400);
  }
  void onDisconnect(NimBLEServer*, NimBLEConnInfo&, int) override {
    connected = false; ++session; bleReader.clear(); fault = true;
    NimBLEDevice::startAdvertising();
  }
} serverCallbacks;

void handle(const char* line) {
  JsonDocument request, response;
  const auto parseError = deserializeJson(request, line);
  if (parseError || !request.is<JsonObject>() || !request["id"].is<uint32_t>() ||
      !request["cmd"].is<const char*>()) {
    response["error"] = "Expected JSON object with integer id and string cmd";
    publish(response); return;
  }
  response["id"] = request["id"].as<uint32_t>();
  const std::string cmd = request["cmd"].as<const char*>();
  const char* error = nullptr;
  if (cmd == "stop") {
    upload.clear(); engine.stop();
  } else if (cmd == "hello") {
    response["protocol"] = 1;
    response["firmware"] = "phone-first-0.1.3";
    response["settingsVersion"] = 3;
    response["lidPin"] = kLidPin; response["cubePin"] = kCubePin;
    settingsJson(response["settings"].to<JsonObject>(), engine.config);
  } else if (engine.busy()) {
    error = "Robot busy; stop or wait for completion";
  } else if (cmd == "home") {
    upload.clear(); error = engine.home();
  } else if (cmd == "center") {
    upload.clear(); error = engine.center();
  } else if (cmd == "jog") {
    const std::string servo = request["servo"] | "";
    if ((servo != "lid" && servo != "cube") || !request["us"].is<int>()) error = "Specify lid/cube and integer us";
    else { upload.clear(); error = engine.jog(servo == "lid" ? Servo::Lid : Servo::Cube, request["us"].as<int>()); }
  } else if (cmd == "config") {
    Config candidate = engine.config;
    error = readConfig(request["settings"], candidate, true);
    const bool positionsUnchanged = samePositions(candidate, engine.config);
    const bool calibrated = engine.calibrated && positionsUnchanged;
    if (!error && !persist(candidate, calibrated)) error = "Could not save settings to flash";
    if (!error) {
      upload.clear(); engine.config = candidate; engine.calibrated = calibrated;
      if (!positionsUnchanged) engine.invalidatePosition();
      settingsJson(response["settings"].to<JsonObject>(), engine.config);
    }
  } else if (cmd == "calibrated") {
    if (!persist(engine.config, true)) error = "Could not save calibration to flash";
    else { upload.clear(); engine.calibrated = true; }
  } else if (cmd == "begin") {
    if (!engine.homed || !engine.calibrated) error = "Calibrate and home before uploading";
    else if (!request["length"].is<uint32_t>() || !request["hash"].is<uint32_t>()) error = "Expected integer length and checksum";
    else error = upload.begin(request["length"].as<uint32_t>(), request["hash"].as<uint32_t>());
  } else if (cmd == "data") {
    if (!request["offset"].is<uint32_t>() || !request["data"].is<const char*>()) error = "Expected offset and action data";
    else error = upload.append(request["offset"].as<uint32_t>(), request["data"].as<const char*>());
  } else if (cmd == "commit") {
    error = upload.commit();
  } else if (cmd == "start") {
    if (!upload.committed) error = "No committed program";
    else {
      error = engine.start(upload.data);
      // Consume on successful start; duplicate start cannot replay the program.
      if (!error) upload.clear();
    }
  } else if (cmd == "test") {
    const std::string move = request["move"] | "";
    const char* program = move == "flip" ? "F"
        : move == "spin" ? (engine.holderPosition() > 0 ? "sS" : "Ss")
        : move == "layer" ? (engine.holderPosition() > 0 ? "rR" : "Rr")
        : move == "spinCW" ? "S" : move == "spinCCW" ? "s"
        : move == "layerCW" ? "R" : move == "layerCCW" ? "r" : nullptr;
    if (!program) error = "Unknown movement test";
    else { upload.clear(); error = engine.startTest(program); }
  } else {
    error = "Unknown command";
  }
  if (error) response["error"] = error;
  else response["ok"] = cmd;
  publish(response);
}

void flushNotifications(uint32_t now) {
  while (!outgoing.empty() && (!connected || outgoing.front().session != session.load())) outgoing.pop_front();
  if (outgoing.empty() || static_cast<uint32_t>(now - lastNotify) < 10) return;
  auto& item = outgoing.front();
  const auto count = std::min<std::size_t>(20, item.text.size() - item.offset);
  // Send an immutable copy of this fragment. notify() without a payload queues
  // a characteristic-update event, which can coalesce/read a later fragment.
  if (tx->notify(reinterpret_cast<const uint8_t*>(item.text.data() + item.offset), count)) {
    item.offset += count;
    if (item.offset == item.text.size()) outgoing.pop_front();
  }
  lastNotify = now;
}
}  // namespace

void setup() {
  Serial.begin(115200);
  // Zero duty before attaching outputs: neither servo moves during boot.
  ledcSetup(kLidChannel, 50, 16); ledcSetup(kCubeChannel, 50, 16);
  ledcWrite(kLidChannel, 0); ledcWrite(kCubeChannel, 0);
  ledcAttachPin(kLidPin, kLidChannel); ledcAttachPin(kCubePin, kCubeChannel);
  loadSettings();
  commands = xQueueCreate(4, sizeof(Command));
  if (!commands) { Serial.println("Command queue allocation failed"); return; }
  NimBLEDevice::init("CUBOTino-BLE");
  NimBLEDevice::setMTU(185);
  auto* server = NimBLEDevice::createServer();
  server->setCallbacks(&serverCallbacks, false);
  auto* service = server->createService(kService);
  // Each ATT write is one <=20-byte fragment; only our application framer
  // buffers the full JSON line. NimBLE allocates the attribute's max length on
  // its host-task stack during writes, so do not use kLineSize here.
  auto* rx = service->createCharacteristic(kRx, NIMBLE_PROPERTY::WRITE, 20);
  rx->setCallbacks(&rxCallbacks);
  tx = service->createCharacteristic(kTx, NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY, 512);
  service->start();
  auto* advertising = NimBLEDevice::getAdvertising();
  advertising->addServiceUUID(kService);
  advertising->enableScanResponse(true);
  advertising->setName("CUBOTino-BLE");
  advertising->start();
  event("boot");
}

void loop() {
  if (!commands) { delay(1000); return; }
  if (fault.exchange(false)) {
    upload.clear(); outgoing.clear(); xQueueReset(commands);
    engine.stop();
  }
  // Bounded serial intake prevents a noisy UART starving motion / STOP handling.
  for (int i = 0; i < 80 && Serial.available(); ++i) {
    const uint8_t byte = Serial.read();
    enqueue(serialReader, &byte, 1);
  }
  Command command;
  if (xQueueReceive(commands, &command, 0) == pdTRUE && command.session == session.load()) handle(command.text);
  engine.tick(millis());
  flushNotifications(millis());
  delay(1);
}
