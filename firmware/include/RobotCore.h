#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <string>

namespace cubotino {

constexpr int kLidPin = 23;
constexpr int kCubePin = 22;
constexpr std::size_t kMaxProgram = 2048;
constexpr int kMinUs = 500;
constexpr int kMaxUs = 2500;

struct Config {
  int lidOpen = 1180, lidClose = 1500, lidFlip = 650, lidRelease = 0;
  int cubeHome = 1500, cubeCCW = 550, cubeCW = 2450;
  int sideRelease = 50, homeExtra = 50;
  int lidMs = 800, flipMs = 1000, spinMs = 1100, rotateMs = 1200, releaseMs = 200;
  int settleMs = 750;
};

struct Field {
  const char* name;
  int Config::*member;
  int min, max;
};
constexpr std::array<Field, 15> kFields{{
    {"lidOpen", &Config::lidOpen, 500, 2500},
    {"lidClose", &Config::lidClose, 500, 2500},
    {"lidFlip", &Config::lidFlip, 500, 2500},
    {"lidRelease", &Config::lidRelease, 0, 200},
    {"cubeHome", &Config::cubeHome, 500, 2500},
    {"cubeCCW", &Config::cubeCCW, 500, 2500},
    {"cubeCW", &Config::cubeCW, 500, 2500},
    {"sideRelease", &Config::sideRelease, 0, 200},
    {"homeExtra", &Config::homeExtra, 0, 200},
    {"lidMs", &Config::lidMs, 200, 3000},
    {"flipMs", &Config::flipMs, 200, 3000},
    {"spinMs", &Config::spinMs, 200, 3000},
    {"rotateMs", &Config::rotateMs, 200, 3000},
    {"releaseMs", &Config::releaseMs, 50, 1000},
    {"settleMs", &Config::settleMs, 0, 5000},
}};

inline const char* validateConfig(const Config& c) {
  for (const auto& f : kFields)
    if (c.*(f.member) < f.min || c.*(f.member) > f.max) return "Setting out of range";
  if (!(c.lidFlip < c.lidOpen && c.lidOpen < c.lidClose))
    return "Require lidFlip < lidOpen < lidClose";
  if (c.lidClose - c.lidRelease < c.lidOpen) return "Lid release passes open position";
  if (!(c.cubeCCW < c.cubeHome && c.cubeHome < c.cubeCW))
    return "Require cubeCCW < cubeHome < cubeCW";
  if (c.cubeCCW + c.sideRelease >= c.cubeHome ||
      c.cubeCW - c.sideRelease <= c.cubeHome) return "Side release passes home";
  if (c.cubeHome - c.homeExtra <= c.cubeCCW ||
      c.cubeHome + c.homeExtra >= c.cubeCW) return "Home overtravel passes endpoints";
  return nullptr;
}

inline uint32_t checksum(const std::string& text) {
  uint32_t hash = 0x811c9dc5;
  for (const unsigned char c : text) hash = (hash ^ c) * 0x01000193u;
  return hash;
}

inline const char* validateProgram(const std::string& text) {
  if (text.empty() || text.size() > kMaxProgram) return "Program length must be 1..2048";
  int holder = 0;
  for (const char op : text) {
    switch (op) {
      case 'F': break;
      case 'S': case 'R': ++holder; break;
      case 's': case 'r': --holder; break;
      default: return "Unknown robot action";
    }
    if (holder < -1 || holder > 1) return "Program exceeds holder travel";
  }
  return nullptr;
}

class Upload {
 public:
  std::string data;
  bool active = false, committed = false;
  std::size_t expected = 0;
  uint32_t hash = 0;

  void clear() { data.clear(); active = committed = false; expected = 0; hash = 0; }
  const char* begin(std::size_t length, uint32_t wantedHash) {
    clear();
    if (!length || length > kMaxProgram) return "Program length must be 1..2048";
    expected = length; hash = wantedHash; active = true;
    data.reserve(length);
    return nullptr;
  }
  const char* append(std::size_t offset, const std::string& chunk) {
    if (!active || committed) return "No open upload";
    if (offset != data.size()) { clear(); return "Upload offset mismatch; begin again"; }
    if (chunk.empty() || chunk.size() > 80 || data.size() + chunk.size() > expected) {
      clear(); return "Invalid data chunk; begin again";
    }
    data += chunk;
    return nullptr;
  }
  const char* commit() {
    if (!active || committed) return "No open upload";
    if (data.size() != expected || checksum(data) != hash) {
      clear(); return "Upload length/checksum mismatch; begin again";
    }
    if (const char* error = validateProgram(data)) { clear(); return error; }
    committed = true;
    return nullptr;
  }
};

// Separate framers are used for serial and BLE. An oversized line is discarded
// all the way through its newline; a truncated suffix can never become a command.
template <std::size_t Capacity> class LineReader {
 public:
  enum Result { Waiting, Complete, Oversized };
  std::array<char, Capacity> buffer{};
  std::size_t length = 0;
  bool dropping = false;
  void clear() { length = 0; dropping = false; }
  Result push(char c) {
    if (c == '\r') return Waiting;
    if (dropping) {
      if (c == '\n') clear();
      return Waiting;
    }
    if (c == '\n') { buffer[length] = '\0'; length = 0; return Complete; }
    if (length + 1 >= Capacity) { length = 0; dropping = true; return Oversized; }
    buffer[length++] = c;
    return Waiting;
  }
};

enum class Servo { Lid, Cube };
struct IO {
  virtual ~IO() = default;
  virtual void write(Servo servo, int microseconds) = 0; // 0 = PWM off
  virtual void event(const char* name) = 0;
};

// Timed steps are advanced from loop(), never from a BLE callback. The hardware
// timer generates PWM independently, so browser/radio timing cannot distort it.
class Engine {
 public:
  Config config;
  bool calibrated = false, homed = false;
  std::size_t done = 0, total = 0;
  explicit Engine(IO& io) : io_(io) {}
  bool busy() const { return mode_ != Mode::Idle; }

  void stop() {
    mode_ = Mode::Idle; homed = false;
    program_.clear(); stepCount_ = stepIndex_ = 0; runningStep_ = false;
    io_.write(Servo::Lid, 0); io_.write(Servo::Cube, 0);
    io_.event("stopped");
  }
  const char* home() {
    if (busy()) return "Robot busy";
    reset(Mode::Home);
    add(Servo::Lid, config.lidOpen, config.lidMs);
    add(Servo::Cube, config.cubeHome, config.spinMs);
    return nullptr;
  }
  const char* center() {
    if (busy()) return "Robot busy";
    reset(Mode::Manual);
    add(Servo::Lid, 1500, 1000); add(Servo::Cube, 1500, 1000);
    return nullptr;
  }
  const char* jog(Servo servo, int us) {
    if (busy()) return "Robot busy";
    if (us < kMinUs || us > kMaxUs) return "Pulse must be 500..2500 us";
    reset(Mode::Manual); add(servo, us, 1000);
    return nullptr;
  }
  const char* start(const std::string& program) {
    if (busy()) return "Robot busy";
    if (!calibrated) return "Calibrate and save settings first";
    if (!homed) return "Home with cube removed before loading cube";
    if (const char* error = validateProgram(program)) return error;
    reset(Mode::Program); program_ = program; total = program.size(); holder_ = 0;
    return nullptr;
  }
  void tick(uint32_t now) {
    if (!busy()) return;
    if (runningStep_) {
      if (static_cast<uint32_t>(now - began_) < steps_[stepIndex_].wait) return;
      runningStep_ = false; ++stepIndex_;
    }
    if (stepIndex_ == stepCount_) {
      stepIndex_ = stepCount_ = 0;
      if (mode_ == Mode::Program) {
        if (primitiveRunning_) {
          primitiveRunning_ = false; ++done; io_.event("progress");
        }
        if (done == total) { finish("complete"); return; }
        primitive(program_[done]); primitiveRunning_ = true;
      } else {
        const bool wasHome = mode_ == Mode::Home;
        homed = wasHome; holder_ = 0;
        finish(wasHome ? "homed" : "positioned"); return;
      }
    }
    const auto& step = steps_[stepIndex_];
    io_.write(step.servo, step.us); began_ = now; runningStep_ = true;
  }

 private:
  enum class Mode { Idle, Home, Manual, Program };
  struct Step { Servo servo; int us; uint32_t wait; };
  IO& io_;
  Mode mode_ = Mode::Idle;
  std::array<Step, 8> steps_{};
  std::size_t stepCount_ = 0, stepIndex_ = 0;
  bool runningStep_ = false, primitiveRunning_ = false;
  uint32_t began_ = 0;
  int holder_ = 0;
  std::string program_;

  void add(Servo servo, int us, int wait) {
    steps_[stepCount_++] = {servo, us, static_cast<uint32_t>(wait)};
  }
  void reset(Mode mode) {
    mode_ = mode; homed = false; done = total = 0;
    stepCount_ = stepIndex_ = 0; runningStep_ = primitiveRunning_ = false;
    program_.clear();
  }
  void finish(const char* name) {
    mode_ = Mode::Idle; program_.clear(); io_.event(name);
  }
  int settled(int position) const {
    if (position > 0) return config.cubeCW - config.sideRelease;
    if (position < 0) return config.cubeCCW + config.sideRelease;
    return config.cubeHome;
  }
  void primitive(char op) {
    if (op == 'F') {
      add(Servo::Lid, config.lidFlip, config.flipMs);
      // Lower the lifter below the holder without closing on the cube. Allow
      // travel time first, then an additional gravity-settling dwell.
      add(Servo::Lid, config.lidOpen, config.lidMs + config.settleMs);
      // Square the landed cube before any subsequent whole-cube spin. Merely
      // reopening can leave a loose cube twisted on a holder corner.
      add(Servo::Lid, config.lidClose, config.lidMs);
      add(Servo::Lid, config.lidClose - config.lidRelease, config.releaseMs);
      add(Servo::Lid, config.lidOpen, config.lidMs);
      return;
    }
    const int direction = (op == 'S' || op == 'R') ? 1 : -1;
    const int next = holder_ + direction;
    if (op == 'S' || op == 's') {
      add(Servo::Lid, config.lidOpen, config.lidMs);
      add(Servo::Cube, settled(next), config.spinMs);
    } else {
      add(Servo::Lid, config.lidClose, config.lidMs);
      add(Servo::Lid, config.lidClose - config.lidRelease, config.releaseMs);
      const int overtravel = next > 0 ? config.cubeCW : next < 0 ? config.cubeCCW
                                        : config.cubeHome + direction * config.homeExtra;
      add(Servo::Cube, overtravel, config.rotateMs);
      add(Servo::Cube, settled(next), config.releaseMs);
      add(Servo::Lid, config.lidOpen, config.lidMs);
    }
    holder_ = next;
  }
};
}  // namespace cubotino
