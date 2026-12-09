import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { FACES, SOLVED, checksum, classify, planRobot, rotateFace, sampleGrid, validateCube, wholeMove } from '../web/core.mjs';
import { LineDecoder } from '../web/ble.mjs';

const require = createRequire(import.meta.url);
const Cube = require('../web/vendor/cube.js');
require('../web/vendor/solve.js');

test('cube validation rejects impossible states, not just bad color counts', () => {
  assert.equal(validateCube(SOLVED,Cube).isSolved(),true);
  assert.throws(() => validateCube('?'.repeat(54),Cube), /54 stickers/);
  const flipped = [...SOLVED];
  [flipped[7],flipped[19]] = [flipped[19],flipped[7]];
  assert.throws(() => validateCube(flipped.join(''),Cube), /flip/);
  const twisted = [...SOLVED];
  [twisted[8],twisted[9],twisted[20]] = [twisted[9],twisted[20],twisted[8]];
  assert.throws(() => validateCube(twisted.join(''),Cube), /twist/);
  const swapped = new Cube(); [swapped.ep[0],swapped.ep[1]] = [swapped.ep[1],swapped.ep[0]];
  assert.throws(() => validateCube(swapped.asString(),Cube), /parity/);
  const duplicated = new Cube(); duplicated.cp[0] = duplicated.cp[1];
  assert.throws(() => validateCube(duplicated.asString(),Cube));
});

function simulate(program,cube) {
  let holder=0;
  const notation={F:"x'",S:"y'",s:'y',R:'D',r:"D'"};
  for(const op of program) {
    assert.ok(notation[op]);
    if(op!=='F') holder += ['S','R'].includes(op) ? 1 : -1;
    assert.ok(Math.abs(holder)<=1,`holder exceeds travel in ${program}`);
    cube.move(notation[op]);
  }
  return cube;
}

test('orientation conventions match independent cubejs whole-cube rotations', () => {
  for(const [op,notation] of [['F',"x'"],['S',"y'"],['s','y']])
    assert.deepEqual(wholeMove(FACES,op),new Cube().move(notation).center.map(i=>FACES[i]));
});

test('planner realizes all 18 turns and mixed algorithms within holder limits', () => {
  const algorithms=FACES.flatMap(f=>['','2',"'"].map(n=>f+n));
  algorithms.push("R U R' U' F2 D L2 B' R2 U2 D' F L B2",'U2 D2 R2 L2 F2 B2');
  // Reproducible mixed-face sequences exercise all orientations / holder states.
  let seed=0x12345678;
  for(let n=0;n<150;n++) {
    const moves=[];
    for(let k=0;k<30;k++) {
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      moves.push(FACES[seed%6]+['','2',"'"][(seed>>>8)%3]);
    }
    algorithms.push(moves.join(' '));
  }
  for(const alg of algorithms) {
    const initial=new Cube().move(Cube.inverse(alg));
    validateCube(initial.asString(),Cube);
    assert.ok(simulate(planRobot(alg).program,initial).isSolved(),alg);
  }
  assert.equal(planRobot('').program,'');
  assert.throws(()=>planRobot('R4'));
});

test('local two-phase solution and robot plan both solve an actual scramble', {timeout:120000}, () => {
  Cube.initSolver();
  for(const scramble of ["R U R' U'", "D2 L2 F2 R' F2 L D2 F2 R' U F L F' R B2 F' D' L2 F2"]) {
    const cube=new Cube().move(scramble);
    const solution=validateCube(cube.asString(),Cube).solve();
    assert.ok(cube.clone().move(solution).isSolved());
    assert.ok(simulate(planRobot(solution).program,cube).isSolved());
  }
});

test('color classification handles sample noise using captured centers', () => {
  const rgb=[[245,245,245],[210,25,20],[20,160,50],[245,215,15],[240,115,10],[20,60,200]];
  const state=new Cube().move("R U F2 D L' B").asString();
  const samples=[...state].map((f,i)=>rgb[FACES.indexOf(f)].map(v=>v+(i%3)-1));
  assert.equal(classify(samples),state);
  assert.throws(()=>classify(Array(54).fill(null)));
});

test('grid samples exactly the square guide and clockwise rotation is reversible', () => {
  const calls=[];
  const context={getImageData:(x,y,w,h)=>{
    calls.push([x,y,w,h]); return {data:new Uint8ClampedArray(w*h*4).fill(128)};
  }};
  assert.deepEqual(sampleGrid(context,480,480),Array.from({length:9},()=>[128,128,128]));
  assert.equal(calls.length,9);
  assert.ok(calls.every(([x,y,w,h])=>x>67 && y>67 && x+w<413 && y+h<413));
  const a=[0,1,2,3,4,5,6,7,8];
  assert.deepEqual(rotateFace(a),[6,3,0,7,4,1,8,5,2]);
  assert.deepEqual(rotateFace(rotateFace(rotateFace(rotateFace(a)))),a);
});

test('BLE framing reassembles split UTF-8 and multiple messages', () => {
  const decoder=new LineDecoder(), encoder=new TextEncoder();
  const data=encoder.encode('{"id":1,"event":"µs"}\n{"event":"complete"}\n');
  const messages=[];
  for(const byte of data) messages.push(...decoder.push(Uint8Array.of(byte)));
  assert.deepEqual(messages,[{id:1,event:'µs'},{event:'complete'}]);
  assert.equal(checksum('hello'),0x4f9f2cab);
  assert.throws(()=>new LineDecoder().push(encoder.encode('x'.repeat(8193))),/Oversized/);
});
