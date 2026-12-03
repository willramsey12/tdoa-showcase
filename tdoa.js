// =====================================================================
// tdoa.js — the physics and math (no drawing, no controller code)
// =====================================================================
//
// Model: the bullet passes straight through the target plane at (x, y).
// The acoustic wave spreads out from that point as an expanding circle
// at the speed of sound. Each microphone records the moment the circle
// reaches it. The localizer only receives the DIFFERENCES between those
// arrival times (like the real hardware, which never knows the exact
// moment the bullet passed) and works backwards to (x, y).

const SPEED_OF_SOUND = 343; // m/s
const FRAME_W = 2;          // frame width  (m)
const FRAME_H = 2;          // frame height (m)

// Microphone positions (m). Origin (0, 0) is the bottom-left corner.
// Two mics on the left edge, two on the right edge.
// M1 is the reference mic: every time difference is measured against it.
// (The side panel and the drawing read their positions from this list.)
const MICS = [
  { x: 0, y: 0,   label: 'M1' }, // left edge, bottom corner
  { x: 0, y: 1.5, label: 'M2' }, // left edge, 1.5 m up
  { x: 2, y: 2,   label: 'M3' }, // right edge, top corner
  { x: 2, y: 0.5, label: 'M4' }, // right edge, 0.5 m up
];

// straight-line distance between two points
function distM(x1, y1, x2, y2) {
  return Math.hypot(x2 - x1, y2 - y1);
}

// ---------------------------------------------------------------------
// Forward model: true bullet position -> arrival time at every mic
// ---------------------------------------------------------------------
function arrivalTimes(bx, by) {
  return MICS.map(m => distM(bx, by, m.x, m.y) / SPEED_OF_SOUND);
}

// ---------------------------------------------------------------------
// Localization: arrival times -> estimated bullet position
// ---------------------------------------------------------------------
//
// Only the time differences relative to mic 1 are used:
//     d_i = t_i - t_1        (i = 2, 3, 4)
// so for any candidate point, distance-to-Mi minus distance-to-M1 must
// equal  c * d_i  (c = speed of sound).
//
// Step 1  (direct linear solve)
//   Write r_i = r_1 + c*d_i, square both sides and subtract r_1^2. The
//   x^2 + y^2 terms cancel, leaving one LINEAR equation per mic:
//     2(x_i-x_1) x + 2(y_i-y_1) y + 2 c d_i r_1 = (x_i^2+y_i^2) - (x_1^2+y_1^2) - c^2 d_i^2
//   Three mics (2, 3, 4) -> 3 equations, 3 unknowns (x, y, r_1) -> solve
//   directly. For some bullet positions this system becomes "singular"
//   (the equations stop being independent) and the answer blows up, so...
//
// Step 2  (refinement)
//   Start from the Step 1 answer (and from the best point on a coarse
//   40 x 40 search grid, as a backup starting point) and repeatedly nudge
//   (x, y) in the direction that shrinks the mismatch
//     e_i = (r_i - r_1) - c*d_i
//   (Gauss-Newton / Levenberg-Marquardt). With perfect simulated data the
//   mismatch goes to essentially zero, so the estimate lands on the true
//   point everywhere in the frame, including where Step 1 fails.

function localize(times) {
  const c = SPEED_OF_SOUND;
  const d = times.map(t => t - times[0]); // d[0] = 0 (mic 1 vs itself)

  const starts = [];
  const lin = linearSolve(d);
  if (lin) starts.push(lin);
  starts.push(gridSearch(d));

  let best = null;
  for (const s of starts) {
    const r = refine(s.x, s.y, d);
    if (!best || r.cost < best.cost) best = r;
  }
  best.linear = lin; // keep Step 1 result for display/debugging
  return best;
}

// mismatch between a candidate point and the measured time differences
function residuals(x, y, d) {
  const c = SPEED_OF_SOUND;
  const r1 = distM(x, y, MICS[0].x, MICS[0].y);
  const e = [];
  for (let i = 1; i < MICS.length; i++) {
    const ri = distM(x, y, MICS[i].x, MICS[i].y);
    e.push((ri - r1) - c * d[i]);
  }
  return e;
}

function costAt(x, y, d) {
  return residuals(x, y, d).reduce((s, v) => s + v * v, 0);
}

// Step 1: 3x3 linear system in (x, y, r1), solved with Cramer's rule
function linearSolve(d) {
  const c = SPEED_OF_SOUND;
  const m1 = MICS[0];
  const A = [], b = [];
  for (let i = 1; i < MICS.length; i++) {
    const m = MICS[i];
    A.push([2 * (m.x - m1.x), 2 * (m.y - m1.y), 2 * c * d[i]]);
    b.push((m.x * m.x + m.y * m.y) - (m1.x * m1.x + m1.y * m1.y) - c * c * d[i] * d[i]);
  }
  const det3 = M =>
    M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) -
    M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) +
    M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
  const D = det3(A);
  if (Math.abs(D) < 1e-9) return null; // singular: no unique answer here
  const withCol = (k) => A.map((row, r) => row.map((v, col) => (col === k ? b[r] : v)));
  const x = det3(withCol(0)) / D;
  const y = det3(withCol(1)) / D;
  const r1 = det3(withCol(2)) / D;
  if (!isFinite(x) || !isFinite(y) || r1 < -1e-9) return null;
  return { x, y };
}

// backup starting point: best point on a coarse grid over the frame
function gridSearch(d) {
  const N = 40;
  let best = { x: FRAME_W / 2, y: FRAME_H / 2, cost: Infinity };
  for (let i = 0; i <= N; i++) {
    for (let j = 0; j <= N; j++) {
      const x = (i / N) * FRAME_W, y = (j / N) * FRAME_H;
      const cst = costAt(x, y, d);
      if (cst < best.cost) best = { x, y, cost: cst };
    }
  }
  return best;
}

// Step 2: Levenberg-Marquardt refinement of (x, y)
function refine(x, y, d) {
  let cost = costAt(x, y, d);
  let lambda = 1e-3;
  for (let iter = 0; iter < 100; iter++) {
    const e = residuals(x, y, d);
    const r1 = Math.max(distM(x, y, MICS[0].x, MICS[0].y), 1e-12);
    // Jacobian rows: d e_i / d(x, y)
    let a11 = 0, a12 = 0, a22 = 0, g1 = 0, g2 = 0;
    for (let i = 1; i < MICS.length; i++) {
      const ri = Math.max(distM(x, y, MICS[i].x, MICS[i].y), 1e-12);
      const jx = (x - MICS[i].x) / ri - (x - MICS[0].x) / r1;
      const jy = (y - MICS[i].y) / ri - (y - MICS[0].y) / r1;
      a11 += jx * jx; a12 += jx * jy; a22 += jy * jy;
      g1 += jx * e[i - 1]; g2 += jy * e[i - 1];
    }
    const m11 = a11 * (1 + lambda) + 1e-15, m22 = a22 * (1 + lambda) + 1e-15;
    const det = m11 * m22 - a12 * a12;
    if (Math.abs(det) < 1e-30) break;
    const dx = -(m22 * g1 - a12 * g2) / det;
    const dy = -(m11 * g2 - a12 * g1) / det;
    const nc = costAt(x + dx, y + dy, d);
    if (nc < cost) {
      x += dx; y += dy; cost = nc; lambda = Math.max(lambda / 10, 1e-12);
      if (Math.hypot(dx, dy) < 1e-14) break;
    } else {
      lambda *= 10;
      if (lambda > 1e12) break;
    }
  }
  return { x, y, cost };
}

// let Node load this file for testing (ignored in the browser)
if (typeof module !== 'undefined') {
  module.exports = { SPEED_OF_SOUND, FRAME_W, FRAME_H, MICS, distM, arrivalTimes, localize, linearSolve, residuals };
}
