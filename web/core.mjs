// Physical conventions follow Andrea Favero's CUBOTino manual, pp. 73–74.
// Original U/R/F/D/L/B face identities are retained through whole-cube moves.
export const FACES = [...'URFDLB'];
export const SOLVED = FACES.map(f => f.repeat(9)).join('');
export const SERVICE = 'e35b1000-75bb-4e92-87c0-10aabeef0001';
export const RX = 'e35b1001-75bb-4e92-87c0-10aabeef0001';
export const TX = 'e35b1002-75bb-4e92-87c0-10aabeef0001';
export const PROTOCOL = 1;

export function checksum(text) {
  let h = 0x811c9dc5;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h;
}

export function permutationParity(p) {
  let n = 0;
  for (let i = 0; i < p.length; i++)
    for (let j = i + 1; j < p.length; j++) n += p[i] > p[j];
  return n % 2;
}

export function validateCube(facelets, Cube) {
  if (!/^[URFDLB]{54}$/.test(facelets)) throw new Error('Enter all 54 stickers first.');
  for (const [i, face] of FACES.entries()) {
    if ([...facelets].filter(f => f === face).length !== 9)
      throw new Error(`Expected exactly 9 ${face} stickers. Check colors and orientation.`);
    if (facelets[i * 9 + 4] !== face) throw new Error(`The ${face} center must remain ${face}.`);
  }
  const c = Cube.fromString(facelets);
  if (new Set(c.cp).size !== 8 || new Set(c.ep).size !== 12 || c.asString() !== facelets)
    throw new Error('These stickers do not describe 8 unique corners and 12 unique edges. Check face orientation.');
  if (c.co.reduce((a, b) => a + b, 0) % 3) throw new Error('Corner twist mismatch. Check the scan.');
  if (c.eo.reduce((a, b) => a + b, 0) % 2) throw new Error('Edge flip mismatch. Check the scan.');
  if (permutationParity(c.cp) !== permutationParity(c.ep)) throw new Error('Corner/edge parity mismatch. Check the scan.');
  return c;
}

// State.o maps physical positions U,R,F,D,L,B to original face identities.
export function wholeMove(o, op) {
  const [u, r, f, d, l, b] = o;
  if (op === 'F') return [b, r, u, f, l, d]; // front falls to bottom
  if (op === 'S') return [u, f, l, d, b, r]; // clockwise viewed from below
  if (op === 's') return [u, b, r, d, f, l];
  throw new Error('Unknown whole-cube move');
}

// Breadth-first search of 24 orientations × 3 holder positions. Reorientation
// uses only whole-cube moves; no sticker permutations are changed in the search.
function bringDown(start, face, direction) {
  const queue = [{ ...start, path: '' }];
  const seen = new Set();
  for (let head = 0; head < queue.length; head++) {
    const state = queue[head], key = state.o.join('') + state.pos;
    if (seen.has(key)) continue;
    seen.add(key);
    if (state.o[3] === face && Math.abs(state.pos + direction) <= 1) return state;
    for (const op of ['F', 'S', 's']) {
      const pos = state.pos + (op === 'S' ? 1 : op === 's' ? -1 : 0);
      if (Math.abs(pos) <= 1) queue.push({ o: wholeMove(state.o, op), pos, path: state.path + op });
    }
  }
  throw new Error('No mechanically valid reorientation found');
}

export function planRobot(solution) {
  let state = { o: FACES.slice(), pos: 0 }, program = '';
  for (const token of solution.trim().split(/\s+/).filter(Boolean)) {
    if (!/^[URFDLB](2|')?$/.test(token)) throw new Error(`Invalid face turn: ${token}`);
    const direction = token.endsWith("'") ? -1 : 1;
    for (let n = 0; n < (token.endsWith('2') ? 2 : 1); n++) {
      const next = bringDown(state, token[0], direction);
      program += next.path + (direction > 0 ? 'R' : 'r');
      state = { o: next.o, pos: next.pos + direction };
    }
  }
  if (program.length > 2048) throw new Error('Robot program exceeds 2048 actions');
  return { program, orientation: state.o, position: state.pos };
}

export function rotateFace(values) {
  return [6, 3, 0, 7, 4, 1, 8, 5, 2].map(i => values[i]);
}

export function rgbToLab([r, g, b]) {
  const linear = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  [r, g, b] = [r, g, b].map(linear);
  const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const x = f((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047);
  const y = f(0.2126729 * r + 0.7151522 * g + 0.072175 * b);
  const z = f((0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

export function classify(samples) {
  if (samples.length !== 54 || samples.some(s => !s)) throw new Error('Capture all six faces before classifying.');
  const refs = FACES.map((_, i) => rgbToLab(samples[i * 9 + 4]));
  return samples.map((rgb, i) => {
    if (i % 9 === 4) return FACES[Math.floor(i / 9)];
    const lab = rgbToLab(rgb);
    const distances = refs.map(ref => ref.reduce((sum, v, k) => sum + (v - lab[k]) ** 2, 0));
    return FACES[distances.indexOf(Math.min(...distances))];
  }).join('');
}

export function sampleGrid(ctx, width, height) {
  const side = Math.min(width, height) * 0.72;
  const x0 = (width - side) / 2, y0 = (height - side) / 2;
  const samples = [];
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) {
    const n = Math.max(2, Math.floor(side / 3 * 0.25));
    const x = x0 + (col + 0.5) * side / 3 - n / 2;
    const y = y0 + (row + 0.5) * side / 3 - n / 2;
    const pixels = ctx.getImageData(Math.floor(x), Math.floor(y), n, n).data;
    // Median avoids a few glare pixels / thin logos dominating a patch.
    samples.push([0, 1, 2].map(channel => {
      const values = [];
      for (let k = channel; k < pixels.length; k += 4) values.push(pixels[k]);
      values.sort((a, b) => a - b);
      return values[Math.floor(values.length / 2)];
    }));
  }
  return samples;
}
