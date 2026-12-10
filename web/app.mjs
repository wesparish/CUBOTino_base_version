import { FACES, SOLVED, checksum, classify, planRobot, rotateFace, sampleGrid, validateCube } from './core.mjs';
import { Robot } from './ble.mjs';

const $ = id => document.getElementById(id);
const robot = new Robot();
const palette = { U:'#ffffff', R:'#e53935', F:'#29ad58', D:'#ffdf24', L:'#ff8b23', B:'#2774e8', '?':'#788391' };
const colorNames = { U:'white', R:'red', F:'green', D:'yellow', L:'orange', B:'blue' };
const topNeighbor = { U:'B', R:'U', F:'U', D:'F', L:'U', B:'U' };
let stickers = FACES.flatMap(face => Array.from({ length:9 }, (_, i) => i === 4 ? face : '?'));
let samples = Array(54).fill(null), stream = null, plan = null, worker = null, cancelCalculation = null;
let busySolving = false, uploading = false, robotState = {}, settings = {};

const fields = [
  ['lidOpen', 'Lid open µs', 500,2500,1180], ['lidClose','Lid close µs',500,2500,1500],
  ['lidFlip','Lid flip µs',500,2500,650], ['lidRelease','Lid release offset µs',0,200,0],
  ['cubeHome','Holder home µs',500,2500,1500], ['cubeCCW','Holder CCW µs',500,2500,550],
  ['cubeCW','Holder CW µs',500,2500,2450], ['sideRelease','Holder end release µs',0,200,50],
  ['homeExtra','Holder home overtravel µs',0,200,50], ['lidMs','Lid open/close wait ms',200,3000,800],
  ['flipMs','Flip wait ms',200,3000,1000], ['spinMs','Spin wait ms',200,3000,1100],
  ['rotateMs','Layer turn wait ms',200,3000,1200], ['releaseMs','Release wait ms',50,1000,200],
  ['settleMs','Flip settling dwell ms',0,5000,750],
  ['lidAccel','Acceleration speed (lid)',0,50000,6000]
];
const testMoves=['flip','spin','layer','spinCW','spinCCW','layerCW','layerCCW'];

function updateAccelerationLabel() {
  const value=Number($('setting-lidAccel').value);
  const text=value ? `${value.toLocaleString()} µs/s²` : 'Off — instant position targets';
  $('acceleration-value').value=text;
  $('setting-lidAccel').setAttribute('aria-valuetext',text);
}

function message(text = '') { $('message').textContent = text; }
function invalidate() {
  plan = null;
  if (busySolving) cancelCalculation?.();
  $('solution').textContent = '';
  $('solution-status').textContent = 'Cube changed. Validate and solve again.';
  controls();
}
function controls() {
  const connected = robot.connected;
  const moving = robotState.busy || uploading;
  $('connect').disabled = connected;
  $('disconnect').disabled = !connected;
  $('stop').disabled = !connected;
  $('run').disabled = !connected || !plan?.program || !robotState.calibrated || !robotState.homed || moving;
  $('solve').disabled = busySolving;
  $('cancel-solve').disabled = !busySolving;
  for (const id of ['read-settings','save-settings','calibrated','home','center','jog'])
    $(id).disabled = !connected || moving;
  for (const button of $('position-tests').querySelectorAll('button')) button.disabled = !connected || moving;
  const known=robotState.positionKnown ?? robotState.homed;
  for (const move of testMoves) {
    const single=move.endsWith('CW'); // also matches CCW
    const position=robotState.holderPosition;
    const invalid=single && (typeof position!=='number' ||
      (move.endsWith('CCW') ? position<=-1 : position>=1));
    $(`test-${move}`).disabled = !connected || moving || !robotState.calibrated || !known || invalid;
  }
  $('setting-settleMs').disabled = !connected || moving || !('settleMs' in settings);
  $('setting-lidAccel').disabled = !connected || moving || !('lidAccel' in settings);
}
function render() {
  for (const [f, face] of FACES.entries()) {
    const cells = $(`face-${face}`).querySelectorAll('button');
    for (let i = 0; i < 9; i++) {
      const value = stickers[f * 9 + i];
      cells[i].style.backgroundColor = palette[value];
      cells[i].textContent = i === 4 ? face : value === '?' ? '?' : '';
      cells[i].setAttribute('aria-label', `${face} sticker ${i + 1}: ${value === '?' ? 'unknown' : colorNames[value]}`);
    }
  }
  $('facelets').value = stickers.join('');
  const captured = FACES.filter((_, i) => samples[i * 9]);
  $('captured').textContent = captured.length ? `Captured: ${captured.join(', ')} (${captured.length}/6)` : 'No faces captured.';
  if (!captured.length) $('sample-preview').replaceChildren();
}
function orientation() {
  const face = $('face').value, top = topNeighbor[face];
  $('orientation').textContent = `Show ${face} (${colorNames[face]}) toward the camera, with the edge adjoining ${top} (${colorNames[top]}) at the TOP of the image. Do not mirror the face.`;
}

for (const face of FACES) {
  $('face').add(new Option(`${face} — ${colorNames[face]}`, face));
  $('paint').add(new Option(`${face} — ${colorNames[face]}`, face));
  const wrapper = document.createElement('div');
  wrapper.className = `face face-${face}`; wrapper.id = `face-${face}`;
  const title = document.createElement('h3'); title.textContent = face; wrapper.append(title);
  const grid = document.createElement('div'); grid.className = 'stickers';
  for (let i = 0; i < 9; i++) {
    const button = document.createElement('button'); button.className = 'sticker';
    button.addEventListener('click', () => {
      if (i === 4) return;
      stickers[FACES.indexOf(face) * 9 + i] = $('paint').value;
      invalidate(); render();
    });
    grid.append(button);
  }
  wrapper.append(grid); $('cube-net').append(wrapper);
}
for (const [key,label,min,max,value] of fields) {
  const field = document.createElement('label'); field.textContent = label;
  const input = document.createElement('input'); input.type = key==='lidAccel' ? 'range' : 'number'; input.id = `setting-${key}`;
  Object.assign(input, { min, max, value, step:1 }); field.append(input); $('settings').append(field);
  if(key==='lidAccel') {
    input.step=500; field.className='acceleration-control';
    const output=document.createElement('output');output.id='acceleration-value';output.setAttribute('for',input.id);
    field.append(output);input.addEventListener('input',updateAccelerationLabel);updateAccelerationLabel();
  }
}
for (const [key,label,servo] of [
  ['lidOpen','Test lid open','lid'], ['lidClose','Test lid close','lid'], ['lidFlip','Test lid flip','lid'],
  ['cubeHome','Test holder home','cube'], ['cubeCCW','Test holder CCW','cube'], ['cubeCW','Test holder CW','cube']
]) {
  const button = document.createElement('button'); button.textContent = label;
  button.addEventListener('click', () => action(async () => {
    await robot.request('jog', { servo, us:Number($(`setting-${key}`).value) });
  })); $('position-tests').append(button);
}

async function action(fn) {
  message();
  try { await fn(); } catch (error) { message(error.message); }
  finally { controls(); }
}
function closeCamera() {
  stream?.getTracks().forEach(track => track.stop()); stream = null;
  $('video').srcObject = null; $('capture').disabled = true;
}
$('camera-start').onclick = () => action(async () => {
  closeCamera();
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Live camera requires HTTPS. Open the GitHub Pages URL in Chrome.');
  stream = await navigator.mediaDevices.getUserMedia({ audio:false, video:{ facingMode:{ ideal:'environment' }, width:{ ideal:1280 }, height:{ ideal:720 } } });
  $('video').srcObject = stream;
  await $('video').play(); $('capture').disabled = false;
});
$('camera-stop').onclick = closeCamera;
$('capture').onclick = () => action(async () => {
  const video = $('video');
  if (!video.videoWidth) throw new Error('Wait for the camera preview.');
  // Match the square object-fit:cover preview exactly, including portrait cameras.
  const side = Math.min(video.videoWidth, video.videoHeight);
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 480;
  const ctx = canvas.getContext('2d', { willReadFrequently:true });
  ctx.drawImage(video, (video.videoWidth-side)/2, (video.videoHeight-side)/2, side, side, 0, 0, 480, 480);
  const index = FACES.indexOf($('face').value);
  const patches=sampleGrid(ctx, 480, 480);
  samples.splice(index*9, 9, ...patches);
  const caption=document.createElement('p'); caption.textContent=`Sampled ${FACES[index]} face:`;
  const preview=document.createElement('div'); preview.className='sample-grid';
  for (const rgb of patches) {
    const swatch=document.createElement('span'); swatch.style.backgroundColor=`rgb(${rgb.join(',')})`; preview.append(swatch);
  }
  $('sample-preview').replaceChildren(caption,preview);
  invalidate(); render();
  $('face').selectedIndex = (index + 1) % 6; orientation();
  if (samples.every(Boolean)) $('captured').textContent += ' — ready to classify.';
});
$('face').onchange = orientation;
$('rotate').onclick = () => {
  const index = FACES.indexOf($('face').value) * 9;
  samples.splice(index, 9, ...rotateFace(samples.slice(index, index+9)));
  stickers.splice(index, 9, ...rotateFace(stickers.slice(index,index+9)));
  invalidate(); render();
};
$('classify').onclick = () => action(async () => { stickers = [...classify(samples)]; invalidate(); render(); });
$('reset').onclick = () => {
  samples = Array(54).fill(null);
  stickers = FACES.flatMap(f => Array.from({ length:9 }, (_, i) => i === 4 ? f : '?'));
  invalidate(); render();
};
$('solved').onclick = () => { samples=Array(54).fill(null); stickers = [...SOLVED]; invalidate(); render(); };
$('scrambled').onclick = () => {
  samples=Array(54).fill(null);
  stickers=[...new window.Cube().move("R U R' U' F2 D").asString()];
  invalidate(); render(); message('Demo cube loaded (R U R′ U′ F2 D). Tap Validate & solve on phone.');
};
$('apply-state').onclick = () => action(async () => {
  const value = $('facelets').value.replace(/\s/g,'').toUpperCase();
  if (!/^[URFDLB?]{54}$/.test(value)) throw new Error('Paste exactly 54 U/R/F/D/L/B letters.');
  for (const [i,f] of FACES.entries()) if (value[i*9+4] !== f) throw new Error(`Center ${f} must remain ${f}.`);
  stickers = [...value]; invalidate(); render();
});

async function solve() {
  const facelets = stickers.join('');
  validateCube(facelets, window.Cube);
  plan = null; busySolving = true; controls();
  $('solution-status').textContent = 'Starting local solver…';
  try {
    const solution = await new Promise((resolve,reject) => {
      worker ||= new Worker('./solver-worker.js');
      const timer = setTimeout(() => abort('Calculation timed out. Retry or check the scan.'), 180000);
      function abort(reason) {
        clearTimeout(timer); worker?.terminate(); worker=null;
        reject(new Error(reason));
      }
      cancelCalculation = () => abort('Calculation cancelled.');
      worker.onerror = event => abort(event.message || 'Solver worker failed.');
      worker.onmessage = ({data}) => {
        if (data.status) $('solution-status').textContent = data.status;
        else {
          clearTimeout(timer);
          data.error ? reject(new Error(data.error)) : resolve(data.solution);
        }
      };
      worker.postMessage({ facelets });
    });
    const moves = planRobot(solution);
    plan = { ...moves, solution, facelets };
    $('solution').textContent = solution || '(already solved)';
    $('solution-status').textContent = `${solution ? solution.split(/\s+/).length : 0} face turns · ${moves.program.length} robot actions. Verified locally.`;
  } finally { busySolving=false; cancelCalculation=null; controls(); }
}
$('solve').onclick = () => action(solve);
$('cancel-solve').onclick = () => cancelCalculation?.();

function updateRobot(data) {
  if (data.state) robotState = { ...robotState, ...data.state };
  if (data.settings) {
    settings = data.settings;
    for (const [key] of fields) if (key in settings) $(`setting-${key}`).value = settings[key];
    updateAccelerationLabel();
    $('acceleration-help').textContent = 'lidAccel' in settings
      ? 'Lower non-zero acceleration is gentler; higher values reach speed sooner. 0 disables smoothing. Acceleration and braking are limited; lid targets update every 20ms. Save to apply. Timing/acceleration-only changes retain calibration and test position. The first command after boot/STOP has no known shaft position and cannot be ramped.'
      : 'Lid acceleration and repeatable single-direction tests require firmware v0.1.3 or newer.';
    $('settle-help').textContent = 'settleMs' in settings
      ? 'After a flip, the lid moves to its open position (lifter below holder), waits for lid travel plus this extra dwell, then closes to seat the cube and reopens. Try 500–1000ms; 0 removes only the extra dwell.'
      : 'Flip settling dwell requires firmware v0.1.2 or newer. Existing settings can still be saved to this older firmware.';
  }
  $('progress').max = robotState.total || 1; $('progress').value = robotState.done || 0;
  if (robot.connected) {
    const holder=robotState.positionKnown ? ` · holder ${robotState.holderPosition*90}°` : '';
    $('robot-status').textContent = `${data.event || 'Connected'} · ${robotState.busy ? 'moving' : 'idle'} · ${robotState.homed ? 'homed' : 'not homed'} · ${robotState.calibrated ? 'calibrated' : 'calibration needed'}${holder}`;
    $('calibration-status').textContent = robotState.calibrated ? 'Settings calibrated on robot.' : 'Tune and save settings, then mark calibration complete.';
  }
  if (['stopped','complete','tested'].includes(data.event)) {
    plan = null;
    $('solution-status').textContent = data.event === 'complete' ? 'Robot program complete. Inspect the physical cube.'
      : data.event === 'tested' ? 'Movement test complete. Valid test buttons can be used again; re-home before a full solve.'
      : 'Stopped. Re-home with cube removed and scan again.';
  }
  controls();
}
robot.addEventListener('message', event => updateRobot(event.detail));
robot.addEventListener('error', event => message(event.detail.message));
robot.addEventListener('disconnect', () => {
  robotState={}; plan=null; uploading=false;
  $('robot-status').textContent='Disconnected. Reconnect and home before another run.'; controls();
});
$('connect').onclick = () => action(async () => { updateRobot(await robot.connect()); });
$('disconnect').onclick = () => robot.disconnect();
$('stop').onclick = () => action(async () => { plan=null; await robot.request('stop'); });
$('read-settings').onclick = () => action(async () => updateRobot(await robot.request('hello')));
$('home').onclick = () => action(async () => { await robot.request('home'); });
$('center').onclick = () => action(async () => { await robot.request('center'); });
$('jog').onclick = () => action(async () => { await robot.request('jog', { servo:$('jog-servo').value, us:Number($('jog-us').value) }); });
$('save-settings').onclick = () => action(async () => {
  const values={};
  for (const [key,,min,max] of fields) {
    if (['settleMs','lidAccel'].includes(key) && !(key in settings)) continue;
    const value=Number($(`setting-${key}`).value);
    if (!Number.isInteger(value) || value<min || value>max) throw new Error(`${key}: enter an integer ${min}–${max}.`);
    values[key]=value;
  }
  updateRobot(await robot.request('config', { settings:values }));
});
$('calibrated').onclick = () => action(async () => updateRobot(await robot.request('calibrated')));
for (const move of testMoves) $(`test-${move}`).onclick = () => action(async () => {
  plan=null;
  await robot.request('test', { move });
});
$('run').onclick = () => action(async () => {
  if (!plan?.program || !robotState.homed || !robotState.calibrated) throw new Error('Calculate a solution, calibrate, and home the robot first.');
  const program=plan.program;
  uploading=true; controls();
  try {
    await robot.request('begin', { length:program.length, hash:checksum(program) });
    for (let offset=0; offset<program.length; offset+=80) {
      if (!plan) throw new Error('Upload cancelled.');
      await robot.request('data', { offset, data:program.slice(offset,offset+80) });
    }
    if (!plan) throw new Error('Upload cancelled.');
    await robot.request('commit');
    if (!plan) throw new Error('Upload cancelled.');
    await robot.request('start');
    plan=null; // Never allow a second click to re-execute a consumed solution.
  } finally { uploading=false; controls(); }
});

$('support').textContent = `${window.isSecureContext ? 'HTTPS/secure context ✓' : 'HTTPS required for live camera and Bluetooth.'} · ${navigator.bluetooth ? 'Web Bluetooth available ✓' : 'No Web Bluetooth here; use Android Chrome for robot control.'} Robot control requires the phone-first BLE firmware; the original MicroPython application does not support this connection.`;
window.addEventListener('pagehide', () => { closeCamera(); robot.disconnect(); });
orientation(); render(); controls();
