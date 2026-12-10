# Phone-first branch: testing the webpage

Preview: **https://wesparish.github.io/CUBOTino_base_version/**

The `feat-phone-first-ble` branch publishes `web/` through GitHub Actions.
This is the fork's Pages site, not a separate preview per pull request. `main`
is unchanged. GitHub Pages must be enabled with **GitHub Actions** as its source;
the `github-pages` environment must allow this branch to deploy.

## What works without new ESP32 firmware

Use Chrome on your Android phone. No APK, developer account, or desktop
application is needed. Allow camera access when asked.

1. Open the Pages URL. You can test camera capture and local solving without
   connecting to Bluetooth. The ESP32 is still running MicroPython and will
   **not appear as the new BLE robot yet**.
2. First tap **Load solved cube (demo)**, then **Validate & solve on phone**.
   It should report zero moves / already solved.
3. Test the rear camera. The white square and grid are the area sampled.
   Put one whole cube face inside it, aligned straight-on. Each sample uses
   the middle of a sticker, so avoid glare and a center logo.
4. Use a fixed reference (standard cube: white U, green F). Capture faces in
   URFDLB order. The page tells you which adjacent face belongs at the top of
   each image: **U→B, R→U, F→U, D→F, L→U, B→U**. Face orientation matters,
   not just the order in which faces are photographed.
5. Tap **Classify six faces**. Samples are compared in CIELAB color space
   against the six captured center stickers. Classification is a simple first
   version; lighting changes can confuse it. It does not force counts to nine.
6. Inspect the unfolded cube. Select a paint color and tap any non-center
   sticker to correct it. Select a face and use **Rotate captured face** to
   correct an accidentally rotated capture. Classifying again replaces manual
   edits with the current captured samples.
7. **Validate & solve on phone** checks sticker counts, unique cubies, corner
   twist, edge flip, and permutation parity before launching the solver worker.
   The first scrambled solve builds tables and can take several seconds or
   longer depending on the phone. The UI remains usable; Cancel terminates
   the worker. The returned solution is checked against the scanned cube.

All image sampling, classification, and solving happen on the phone. Camera
images are not uploaded or stored. The page currently does not persist scans
or implement offline caching. Keep the tab open to retain captures and tables.

## Robot integration

The page already has a BLE client, progress display, calibration form, and
buffered-program upload UI. These are **not hardware-validated**. The C++
[firmware](../firmware/README.md) implements protocol 1 and compiles for the ESP32;
it must be flashed before robot controls work. It uses the custom BLE GATT
service `e35b1000-75bb-4e92-87c0-10aabeef0001`, RX `...1001...`, TX `...1002...`.

Requests are newline-terminated JSON with an integer `id` and `cmd`. Replies
echo the `id`, or include `error`. Notifications can contain partial lines;
the client fragments writes to 20 bytes and reassembles replies. Commands:
`hello`, `stop`, `home`, `center`, `jog`, `config`, `calibrated`, `begin`,
`data`, `commit`, `start`, `test`. Programs are ASCII `F` (front falls to bottom),
`S`/`s` (whole-cube +90/−90 viewed from below), `R`/`r` (bottom layer +90/−90).
The browser searches the orientation/holder-position graph so the holder
remains within −90…+90 degrees. Programs start at holder home, original U up,
original F toward the viewer. Each flip returns the lid to open.

Upload begins with length and unsigned FNV-1a checksum, data chunks carry
explicit offsets, commit validates the entire buffer, and start is separate.
The ESP32 must validate the whole program, execute timings locally, and report
progress. No servo motion should occur at boot. Lid is GPIO23 and holder is
GPIO22, matching this build/manual (the old Python driver's variable names
assign those pins differently). Calibration values are microseconds rather
than old 10-bit duty counts. Starting values are not calibrated positions.

For an assembled robot, home with no cube first, wait for the homed response,
then load the cube. Do not use free-shaft centering with the mechanism fitted.
Firmware v0.1.3 lets movement tests repeat from a known holder position; full
solves still require homing and the original cube orientation.

Firmware **v0.1.2** adds **Flip settling dwell ms** in calibration (default 750ms,
range 0–5000ms). It pauses after the lifter retracts to the existing **Lid open**
position, before closing to seat the cube. The lid's normal travel wait is added
before the dwell. Refresh the page and reconnect after updating firmware to load
the new field. Older firmware can still use the updated page, but this field is
disabled. Saved position settings survive the firmware upgrade. See the
[firmware notes](../firmware/README.md#flip-settling-adjustment-v012) for timing
and settings migration details.

Firmware **v0.1.3** adds the **Acceleration speed (lid)** slider. Lower non-zero
values give gentler acceleration/braking (default 6000µs/s²); 0 restores instant
position targets. Save to apply; timing-only changes no longer clear calibration
or known test position. After one home, movement tests can repeat; single CW/CCW
spin/layer buttons gray out at holder travel limits. Stop/disconnect or manual
jogs require homing again. Position targets, dwell timings, and existing saved
calibration survive the upgrade. See the
[firmware notes](../firmware/README.md#lid-acceleration-and-repeatable-tests-v013)
for first-command behavior and the distinction between known test position and
a full solve's required cube orientation.

## Development

The site itself has no build step. Core tests require Node 20+ and a C++17
compiler (the firmware core runs under ASan/UBSan); browser tests use Playwright:

```sh
npm test
npm ci
npx playwright install chromium
npm run test:browser
npm run serve
```

Open `http://localhost:8080` on the development computer. On a phone, an ordinary
HTTP LAN IP does not grant live-camera or BLE access; use the HTTPS Pages URL.

The static site vendors the MIT cubejs solver at a pinned revision. See
`web/vendor/README.md` for provenance. Original project files are not modified.
