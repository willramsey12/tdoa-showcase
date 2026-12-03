// =====================================================================
// tdoa.js — the physics and math (no drawing, no controller code)
// =====================================================================
//
// Model: a supersonic bullet passes straight through the target plane at
// (x, y). It drags a Mach cone (shock wave) behind it. Where that cone
// cuts the target plane it makes an expanding circle centered on the
// impact point. Each microphone records the moment the circle reaches it.
// The localizer only receives the DIFFERENCES between those arrival times
// (like the real hardware, which never knows the exact moment the bullet
// passed) and works backwards to (x, y).

const SPEED_OF_SOUND = 343; // m/s, speed of sound in air
const BULLET_SPEED = 900;   // m/s, 5.56 mm round (about Mach 2.6)

// Mach angle: sin(alpha) = c / v   ->  about 22.4 degrees
const MACH_ANGLE = Math.asin(SPEED_OF_SOUND / BULLET_SPEED);

// How fast the shock-wave circle grows across the target plane.
// t seconds after the bullet passes the plane it is v*t past it, and the
// cone's radius there is v*t*tan(alpha). So the circle grows at
//   v * tan(alpha) = c / cos(alpha)   ->  about 371 m/s
const WAVE_SPEED = SPEED_OF_SOUND / Math.cos(MACH_ANGLE);

const FRAME_W = 1.6;        // frame width  (m)
const FRAME_H = 1.6;        // frame height (m)

// Paper target: 23 in x 35 in, hung in the center of the frame.
const TARGET_W = 23 * 0.0254; // 0.584 m
const TARGET_H = 35 * 0.0254; // 0.889 m
const TARGET_CX = FRAME_W / 2;
const TARGET_CY = FRAME_H / 2;

// Microphone positions (m). Origin (0, 0) is the bottom-left corner.
// Two mics on the left post, two on the right post. Same layout as the
// 2 m frame, scaled by 0.8 to fit the 1.6 m frame.
// M1 is the reference mic: every time difference is measured against it.
// (The side panel and the drawing read their positions from this list.)
const MICS = [
  { x: 0,   y: 0,   label: 'Mic 1' }, // left post, bottom corner
  { x: 0,   y: 1.2, label: 'Mic 2' }, // left post, 1.2 m up
  { x: 1.6, y: 1.6, label: 'Mic 3' }, // right post, top corner
  { x: 1.6, y: 0.4, label: 'Mic 4' }, // right post, 0.4 m up
];

// straight-line distance between two points
function distM(x1, y1, x2, y2) {
  return Math.hypot(x2 - x1, y2 - y1);
}

// ---------------------------------------------------------------------
// Forward model: true bullet position -> arrival time at every mic
// ---------------------------------------------------------------------
function arrivalTimes(bx, by) {
  return MICS.map(m => distM(bx, by, m.x, m.y) / WAVE_SPEED);
}

// ---------------------------------------------------------------------
// Localization: arrival times -> estimated bullet position
// ---------------------------------------------------------------------
//
// Only the time differences relative to mic 1 are used:
//     d_i = t_i - t_1        (i = 2, 3, 4)
// so for any candidate point, distance-to-Mi minus distance-to-M1 must
// equal  c * d_i  (c = WAVE_SPEED, the shock wave's speed across the plane).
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
  const c = WAVE_SPEED;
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
  const c = WAVE_SPEED;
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
  const c = WAVE_SPEED;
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

// ---------------------------------------------------------------------
// Real-hardware timing model
// ---------------------------------------------------------------------
// The STM32 timer (TIM2) counts at 2 MHz, so every capture is rounded DOWN
// to a 0.5 us tick. The timer's count is not synchronized with the shot,
// so a random clock phase (0..1 tick) is added each shot. On top of that,
// each mic gets random timing jitter (Gaussian, standard deviation sigma),
// like a comparator triggering on a slightly noisy edge.
const TIMER_TICK = 0.5e-6; // s (2 MHz)

function gaussian() {
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function measureTimes(trueTimes, sigma) {
  const phase = Math.random() * TIMER_TICK;
  return trueTimes.map(t => Math.floor((t + phase + sigma * gaussian()) / TIMER_TICK) * TIMER_TICK);
}

// ---------------------------------------------------------------------
// Sensitivity: timing margin at a point
// ---------------------------------------------------------------------
// For a small timing error e_k at each mic, the TDoAs change by
// (e_i - e_1) and the solution moves by roughly  J+ * delta_tau, where J is
// how the TDoAs change with position (linearized). We take the WORST case
// over every combination of +/- error at the four mics, then ask: how big
// can the timing error be before the solution misses by more than `specM`?
// Returned in microseconds. Bigger = more forgiving.
function timingMargin(x, y, specM) {
  const c = WAVE_SPEED;
  const g = MICS.map(m => {
    const r = Math.max(distM(x, y, m.x, m.y), 1e-9);
    return [(x - m.x) / r, (y - m.y) / r];   // direction from mic to point
  });
  const J = [];
  for (let i = 1; i < MICS.length; i++) J.push([(g[i][0] - g[0][0]) / c, (g[i][1] - g[0][1]) / c]);
  let a = 0, b = 0, d = 0;
  for (const r of J) { a += r[0] * r[0]; b += r[0] * r[1]; d += r[1] * r[1]; }
  const det = a * d - b * b;
  if (!(det > 0)) return 0;
  let worst = 0; // meters of error per 1 s of timing error
  for (let s = 0; s < 16; s++) {
    const e = [0, 1, 2, 3].map(k => ((s >> k) & 1 ? 1 : -1));
    let gx = 0, gy = 0;
    J.forEach((r, k) => { const tau = e[k + 1] - e[0]; gx += r[0] * tau; gy += r[1] * tau; });
    const dx = (d * gx - b * gy) / det, dy = (a * gy - b * gx) / det;
    worst = Math.max(worst, Math.hypot(dx, dy));
  }
  return (specM / worst) * 1e6;
}

// let Node load this file for testing (ignored in the browser)
if (typeof module !== 'undefined') {
  module.exports = { TIMER_TICK, measureTimes, timingMargin, SPEED_OF_SOUND, BULLET_SPEED, MACH_ANGLE, WAVE_SPEED, TARGET_W, TARGET_H, FRAME_W, FRAME_H, MICS, distM, arrivalTimes, localize, linearSolve, residuals };
}
