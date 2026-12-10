# ESP32 phone-first BLE firmware

Target: existing **classic ESP32-WROOM 30-pin development board, 4MB flash**.
Lid is **GPIO23**, cube holder **GPIO22**. No touch plate or Wi-Fi is used.
The phone handles scanning, validity checks, solving, and movement planning.

This replaces MicroPython, not an extra script installed inside MicroPython.
Calibration from the original Python text file is not imported. No startup,
connection, or reconnect motion is commanded. The saved settings survive reboot;
the homed/armed position does not. There is no physical position feedback.

## Build / flash

Install PlatformIO Core on the development computer, then from the repository:

```sh
pio run --project-dir firmware
# When ready for hardware testing, with servo power disconnected:
pio run --project-dir firmware --target upload --upload-port /dev/ttyUSB0
pio device monitor --port /dev/ttyUSB0 --baud 115200
```

Close the serial monitor before flashing or using other USB tools. PlatformIO
6.1.19 and the versions in `platformio.ini` were used for this branch. If an
existing PlatformIO environment reports missing `intelhex`, install
`intelhex==2.3.0` into that environment. CI compiles the firmware and publishes
the application/bootloader/partition binaries as artifacts; these are separate
images, not a single merged image.

To restore the manual's MicroPython setup, erase flash and write the repository's
`MicropythonBin/esp32-20210902-v1.17.bin` at `0x1000`, then upload its Python
files. This firmware's NVS calibration is independent of those files.

## Initial hardware test

The compiler/native/browser tests do not replace testing your actual mechanism.
The firmware has now been flashed onto the user's ESP32. USB status, centering,
individual 1500/1700µs jogs, completion events, and STOP responses were checked.
The user verified phone BLE control, STOP, disconnect/reconnect, both layer-turn
directions, home returns, and individual spin/flip tests. Calibration survived a
firmware update. Full solves have ejected the cube during a flip; the settling
pause below addresses that transition and still needs a physical solve test.

1. Flash with servo power disconnected. Verify boot prints a JSON `boot` event
   with `busy:false`, `homed:false`; no PWM position is requested.
2. Open https://wesparish.github.io/CUBOTino_base_version/ in Android Chrome.
   Tap **Connect robot**, choose **CUBOTino-BLE**. Check settings load and the
   display says calibration is needed. No Android settings pairing is required.
3. With both servo shafts free, connect servo power (use the working USB-A to
   USB-C cable). **Center free shafts** should position both to 1500µs. Test
   **Move selected servo** in small steps to verify D23 is lid and D22 is holder.
   STOP should release both PWM outputs. A disconnect should also release them.
4. Fit the mechanism following the manual, then tune positions with no cube
   first. The defaults are estimates for 0.5–2.5ms servos, not calibrated values.
   Use manual µs control / position tests; preserve `lidFlip < lidOpen < lidClose`
   and `cubeCCW < cubeHome < cubeCW`. CW/CCW are from the servo's viewpoint.
5. Tune the holder's end release and home overtravel so the cube's layers align.
   Tune lid close/release so it constrains the top two layers without binding.
   Start with long delays. Saving changed position/release values clears the
   calibration flag and known position; timing/acceleration-only saves retain them.
6. Mark calibration complete. Home with the cube removed, then test one flip,
   spin out/back, and layer out/back (layer test with a cube), re-homing with
   cube removed when homing is needed. On v0.1.3, completed tests retain a known
   holder position so valid tests can repeat without homing between each one.
7. Scan a cube, calculate, home with the cube removed, then load it with original
   U up and F toward you. Send the solution. Keep the phone tab visible. Test
   STOP/disconnect behavior before attempting a complete solve.

STOP and disconnect release PWM and discard work rather than automatically
moving an uncertain mechanism to home. A servo may coast or hold briefly after
PWM is removed; these commands do not cut its supply. After interruption, remove
the cube, re-home, restore the scan orientation, and scan again. The software
cannot know whether a movement completed after servo power is unplugged; re-home
after any servo-power interruption too.

## Motion and protocol

* Standard BLE GATT: service `e35b1000-75bb-4e92-87c0-10aabeef0001`, RX WRITE
  `e35b1001-75bb-4e92-87c0-10aabeef0001`, TX NOTIFY
  `e35b1002-75bb-4e92-87c0-10aabeef0001`.
* UTF-8 newline JSON requests: `{"id":1,"cmd":"hello"}`. Replies echo `id`;
  failures include `error`. Unsolicited events include `event`. All output
  records carry `state:{busy,homed,calibrated,done,total}`.
* Writes and notifications are fragmented to 20 bytes and reassembled by line.
  RX's GATT attribute is limited to 20 bytes (not the full JSON line). Each TX
  fragment is sent as a copied payload, not a deferred characteristic-update
  event, which can coalesce updates and lose fragments on the real BLE stack.
  Receive lines are bounded at 1023 bytes. Command / notification queues are
  bounded, and a transport overflow stops the engine. Notifications drain
  without blocking servo timing. BLE callbacks only enqueue commands.
* `hello` returns `protocol:1`, firmware version, physical pins, settings/state.
  In v0.1.3, state also includes `positionKnown` and `holderPosition` (-1/0/+1).
  `home` opens the lid then homes the holder. `center` positions free shafts.
  `jog` accepts `servo:"lid"|"cube"` and integer `us:500..2500`.
* `config` accepts all 16 fields under `settings`, validates both individual
  ranges and release/overtravel relationships, and persists a versioned record.
  Original 14-field and v0.1.2 15-field clients are also accepted, preserving
  current new fields rather than resetting them. `hello` reports `settingsVersion:3`.
  `calibrated` persists the user's completed-calibration flag.
* `begin` requires `length:1..2048` and unsigned `hash` (FNV-1a); `data` requires
  exact `offset` and an ASCII `data` chunk of 1..80 actions; `commit` checks the
  entire buffer, checksum, action alphabet, and holder travel before arming it.
  `start` consumes the committed program once. Nothing moves during upload.
* `test` accepts `move:"flip"|"spin"|"layer"|"spinCW"|"spinCCW"|"layerCW"|"layerCCW"`,
  using the same calibrated engine. It starts from the tracked holder position,
  rejects paths outside -1..+1 before issuing any movement, and emits `tested`
  on completion. Out-and-back tests reverse their order at the CW endpoint.
  `stop` always discards the program and releases PWM.
* `F`: flip, retract to **lidOpen** (lid clear, lifter below holder), wait for
  travel plus **settleMs**, then close gently to square the landed cube, apply
  the close-release offset, and reopen before the next action. Firmware
  `phone-first-0.1.2` adds this gravity-settling pause; `v0.1.1` closed directly
  after flipping. The holder stays stationary through the entire sequence.
  `S`/`s`: rotate the whole
  cube +90/−90 degrees as viewed from below, lid open. `R`/`r`: rotate the bottom
  layer +90/−90, lid closed then released, holder overshoot and settle, lid open.
  Holder starts at 0 and must stay in −1..+1 quarter turns. The browser uses a
  shortest-path orientation search for each requested quarter turn. It prioritizes
  correctness over speed and can use more flips than the original converter.
* 50Hz, 16-bit hardware PWM. Motion waits use wrap-safe `millis()` arithmetic;
  BLE or browser event timing does not generate servo pulses. The same JSON
  protocol is available on USB serial for diagnostics (115200 baud).

### Flip settling adjustment (v0.1.2)

In the phone calibration form, **Flip settling dwell ms** is an additional
0–5000ms pause, default **750ms**. Try 500–1000ms initially. It is added **after**
the `lidMs` travel allowance, not substituted for it. Setting it to zero removes
only that extra pause; the lifter still retracts and gets its travel allowance.

The pause position is the existing calibrated **lidOpen**, not a new midpoint
between servo pulse endpoints. On this build that means flip **600µs**, retract
to **1200µs**, wait **lidMs + settleMs**, close to **1570µs**, release, then return
to **1200µs**. Actual settling must be checked on the robot; a timed dwell is not
position/cube-presence feedback and does not slow the servo's travel itself.

Old version-1 NVS records load all fourteen original settings and the calibration
flag unchanged, adding the 750ms dwell in RAM. Version-2 records retain their
saved dwell. In v0.1.3, the next settings save writes version 3 including lid
acceleration. Cached old pages can save their original fields without overwriting
new ones. New pages disable unsupported controls on older firmware.

### Lid acceleration and repeatable tests (v0.1.3)

**Acceleration speed (lid)** is a slider in the phone calibration settings.
The default is **6000 pulse-µs/s²**; lower non-zero values are gentler, higher
values get up to speed sooner, and **0 disables profiling**. Range: 0–50000,
with 500-unit slider steps. It applies to both acceleration and braking. A
rest-to-rest trapezoid uses a high 5000µs/s velocity ceiling; short moves use a
triangle and may not reach that ceiling. This is not a torque controller or a
jerk-limited S-curve, and the actual shaft position is not measured. Holder
motion remains direct for this first experiment.

While the previous commanded lid position is known, the ESP32 sends intermediate
targets at 20ms intervals and finishes exactly at the calibrated target. All
existing waits, including the gravity-settling dwell, begin **after** the
trajectory finishes. This makes moves longer than the old instant-target code;
the waits remain additional mechanical settling allowances.

After boot or STOP/disconnect, the physical position cannot be measured and may
have changed while PWM was off. The first position command therefore goes
directly to its target, without pretending it can ramp from a known position.
Home with the cube removed to establish the starting position. No movement is
commanded at boot itself. STOP immediately releases PWM and cancels the profile;
it does not follow the braking ramp.

Home once, load the cube, then use **Test one flip** repeatedly. Single-step spin
and layer buttons move one quarter-turn and gray out at their respective travel
limits; the firmware independently enforces those limits. Completed tests retain
`positionKnown`, not `homed`: the latter is reserved for the original cube
orientation required by a full solve. A full solve still requires removing the
cube, homing, and restoring U-up/F-front orientation before loading.

STOP, disconnect, manual jogs, and changed position/release calibration invalidate
test position. Timing/acceleration-only saves while idle preserve calibration
and position, so you can move the slider, save, and try another flip immediately.
Version-1/2 settings records retain their original values/calibration flag and
gain the 6000 acceleration default. Version-3 records persist all sixteen fields.

## Automated checks

```sh
npm test
PLAYWRIGHT_CHROME_PATH=/usr/bin/google-chrome npm run test:browser
pio run --project-dir firmware
```

`npm test` compiles and runs the portable C++ core under ASan/UBSan (requires a
C++17 compiler), tests calibration limits, corrupted/truncated/replayed uploads,
framing overflow, motion order/delays, dwell at the lifter-clear position, STOP
throughout a move/dwell, zero-motion boot, and timer wraparound. Dwell tests cover
0, 500, 750, 1000, and 5000ms, including a wrapped timer and no early closure or
holder rotation. It feeds browser-generated programs to the C++ engine.
Profile tests measure velocity/acceleration bounds in both directions for short
and long moves, exercise 20ms updates and timer wrap, check dwell-after-arrival,
and ensure STOP cancels motion. Consecutive-test cases check both endpoints,
back-to-back flips, rejected out-of-range moves, and the full-solve homing rule.
Browser tests cover local solving, a generated six-face camera stream, editing,
cancellation, slider saves, position-aware test buttons, and mocked BLE. Physical
acceleration behavior, NVS persistence on power cycle, and
real-cube mechanical alignment remain hardware tests.
