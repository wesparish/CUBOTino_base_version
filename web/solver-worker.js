/* cubejs is vendored at a pinned upstream revision; see vendor/README.md. */
importScripts('./vendor/cube.js', './vendor/solve.js');
let ready = false;
self.onmessage = async ({ data }) => {
  try {
    const { validateCube } = await import('./core.mjs');
    const cube = validateCube(data.facelets, self.Cube);
    if (cube.isSolved()) return self.postMessage({ solution: '' });
    if (!ready) {
      self.postMessage({ status: 'Building solver tables on your phone (first solve may take a while)…' });
      self.Cube.initSolver();
      ready = true;
    }
    self.postMessage({ status: 'Searching for a solution on your phone…' });
    const solution = cube.solve();
    if (!cube.clone().move(solution).isSolved()) throw new Error('Solver verification failed.');
    self.postMessage({ solution });
  } catch (error) { self.postMessage({ error: error.message }); }
};
