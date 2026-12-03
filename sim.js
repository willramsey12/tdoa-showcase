// =====================================================================
// sim.js — drawing, animation, and input (Xbox controller, mouse, keys)
// The physics/math lives in tdoa.js (loaded first).
// =====================================================================

// ---------------- settings you might want to tweak ----------------
const TIME_SCALE = 0.0025;     // slow motion: sim seconds per real second (~2.5 s per shot)
const DEADZONE = 0.15;         // ignore stick movement smaller than this (stops drift)
const AIM_SPEED = 0.9;         // crosshair speed at full stick (m per second)
const FINE_SPEED = 0.10;       // crosshair speed with the D-pad / arrow keys (m/s)
const SHOW_HYPERBOLAS = true;  // draw the TDoA curves after each shot
const RUMBLE = true;           // vibrate the controller on fire / solution
const JITTER_LEVELS_US = [0, 0.5, 1, 2, 5, 10];  // LB cycles through these (hardware timing mode)
const DEFAULT_JITTER_INDEX = 2;                  // start at 1 us
const SPEC_M = 0.003;                            // design goal: +/- 3 mm
const MARGIN_SCALE_US = [1, 6];                  // heatmap color range (us)

// Poster colors
const COLOR = {
  navy: '#1F2A44', accent: '#C8442A', slate: '#3A3F4B', gray: '#8A93A3',
  grid: '#EEF1F5', gridMajor: '#D9DEE7', plotBg: '#FBFCFD',
};
// Real paper-target colors (redrawn, no range branding)
const TGT = {
  tan: '#E3B98C', outline: '#4F5DA6', ringOnWhite: '#7F89C0', ringOnTan: '#FFF6EA',
  xFill: '#4A57A6', number: '#4F5DA6',
};

// Standard Gamepad API button numbers (Xbox layout)
const BTN = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };

// ---------------- simulation state ----------------
let shot = null;                         // true impact {x, y}
let trueTimes = null;                    // exact arrival times for this shot
let measTimes = null;                    // the same times as the hardware would measure them
let hwMode = false;                      // X: use measured (timer + jitter) times
let jitterIdx = DEFAULT_JITTER_INDEX;    // LB: which jitter level
let heatmapOn = false;                   // Y: sensitivity heatmap
let heatCanvas = null;                   // pre-rendered heatmap image
let timingOn = true;                     // T: timing diagram strip
let estimate = null;                     // TDoA solution {x, y}
let hitTimes = MICS.map(() => null);     // sim time when the shock wave reached each mic
let hitFlash = MICS.map(() => null);     // real time of the hit (for the flash ring)
let hyperbolas = null;                   // curve segments, in meters
let running = false;
let shotStartReal = 0;                   // performance.now() when fired
let simTime = 0;                         // current sim time (s)

const crosshair = { x: FRAME_W / 2, y: FRAME_H / 2 };
let mouseInside = false;
let padConnected = false;
let prevButtons = [];
let keyAiming = false;
const keys = {};

// ---------------- canvas + layout ----------------
const canvas = document.getElementById('sim');
const ctx = canvas.getContext('2d');
const L = {}; // layout, in CSS pixels
const FONT = 'Calibri, Carlito, -apple-system, Helvetica, Arial, sans-serif';
const MONO = '"SF Mono", Menlo, Consolas, monospace';

function resize() {
  const box = canvas.parentElement.getBoundingClientRect();
  L.w = box.width; L.h = box.height;
  L.dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(L.w * L.dpr);   // real pixels -> sharp on any screen
  canvas.height = Math.round(L.h * L.dpr);
  canvas.style.width = L.w + 'px';
  canvas.style.height = L.h + 'px';

  // text size follows the page's base font (1.7% of screen height), not the map size
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 18;
  L.font = rem * 1.05;
  L.u = Math.max(0.75, rem / 18.36);                  // line-width unit: 1 at 1080p, 2 at 4K
  L.ml = L.font * 4.4; L.mr = L.font * 1.6; L.mt = L.font * 1.3; L.mb = L.font * 3.6; // margins
  L.scale = Math.min((L.w - L.ml - L.mr) / FRAME_W, (L.h - L.mt - L.mb) / FRAME_H); // px per meter
  const plotW = L.scale * FRAME_W, plotH = L.scale * FRAME_H;
  L.ox = L.ml + (L.w - L.ml - L.mr - plotW) / 2;        // pixel x of (0, 0)
  L.oy = L.mt + (L.h - L.mt - L.mb - plotH) / 2 + plotH; // pixel y of (0, 0)
  L.micR = Math.max(9, L.scale * 0.024);               // microphone dot radius
}
window.addEventListener('resize', resize);
new ResizeObserver(() => resize()).observe(document.getElementById('stage'));
new ResizeObserver(() => resizeTiming()).observe(document.getElementById('timing'));

const toPx = x => L.ox + x * L.scale;
const toPy = y => L.oy - y * L.scale;
const fromPx = px => (px - L.ox) / L.scale;
const fromPy = py => (L.oy - py) / L.scale;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const snap = (v, step) => Math.round(v / step) * step;

// ---------------- firing / clearing ----------------
function fireAt(x, y) {
  shot = { x: clamp(snap(x, 1e-6), 0, FRAME_W), y: clamp(snap(y, 1e-6), 0, FRAME_H) };
  trueTimes = arrivalTimes(shot.x, shot.y);
  measTimes = measureTimes(trueTimes, jitterSigma());
  estimate = null;
  hyperbolas = null;
  hitTimes = MICS.map(() => null);
  hitFlash = MICS.map(() => null);
  shotStartReal = performance.now();
  simTime = 0;
  running = true;
  rumble(260, 1.0, 1.0, 1.0);   // strong kick on the shot (incl. trigger motors)
  updatePanel();
}

function clearSim() {
  shot = null; trueTimes = null; measTimes = null; estimate = null; hyperbolas = null; running = false;
  hitTimes = MICS.map(() => null);
  hitFlash = MICS.map(() => null);
  updatePanel();
}

// advance the expanding shock wave; called every animation frame
function stepSim(now) {
  if (!running) return;
  simTime = Math.max(0, ((now - shotStartReal) / 1000) * TIME_SCALE);
  const radius = WAVE_SPEED * simTime;

  let changed = false;
  MICS.forEach((m, i) => {
    if (hitTimes[i] !== null) return;
    const tHit = distM(shot.x, shot.y, m.x, m.y) / WAVE_SPEED;
    if (simTime >= tHit) { hitTimes[i] = tHit; hitFlash[i] = now; changed = true; }
  });

  const allHit = hitTimes.every(t => t !== null);
  if (changed) {
    if (allHit && !estimate) {
      solve();
      rumble(140, 0.5, 0.8, 0);               // lighter pulse when the solution appears
    }
    updatePanel();
  }

  // stop once the wave has left the whole frame
  const farthest = Math.max(
    distM(shot.x, shot.y, 0, 0), distM(shot.x, shot.y, FRAME_W, 0),
    distM(shot.x, shot.y, 0, FRAME_H), distM(shot.x, shot.y, FRAME_W, FRAME_H));
  if (allHit && radius > farthest + 0.05) running = false;
}

// times the localizer sees: exact, or as the hardware would measure them
const jitterSigma = () => JITTER_LEVELS_US[jitterIdx] * 1e-6;
const usedTimes = () => (hwMode ? measTimes : trueTimes);

// run the TDoA solve on the current shot (also re-run when a mode changes)
function solve() {
  if (!shot || !hitTimes.every(t => t !== null)) return;
  estimate = localize(usedTimes());           // <-- the TDoA solve (tdoa.js)
  hyperbolas = SHOW_HYPERBOLAS ? computeHyperbolas(usedTimes()) : null;
  updatePanel();
}

function toggleHardware() { hwMode = !hwMode; solve(); updatePanel(); }
function cycleJitter() {
  if (!hwMode) { hwMode = true; } else { jitterIdx = (jitterIdx + 1) % JITTER_LEVELS_US.length; }
  if (trueTimes) measTimes = measureTimes(trueTimes, jitterSigma());
  solve(); updatePanel();
}
function toggleHeatmap() { heatmapOn = !heatmapOn; }
function toggleTiming() {
  timingOn = !timingOn;
  document.getElementById('left').classList.toggle('no-timing', !timingOn);
}

// ---------------- sensitivity heatmap ----------------
// Timing margin (tdoa.js) on a 120 x 120 grid, colored once and cached.
function buildHeatmap() {
  const N = 120;
  const c = document.createElement('canvas');
  c.width = N; c.height = N;
  const g = c.getContext('2d');
  const img = g.createImageData(N, N);
  const lo = MARGIN_SCALE_US[0], hi = MARGIN_SCALE_US[1];
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const x = (i + 0.5) / N * FRAME_W, y = FRAME_H - (j + 0.5) / N * FRAME_H;
      const m = timingMargin(x, y, SPEC_M);
      const [r, gg, b, a] = marginColor(clamp((m - lo) / (hi - lo), 0, 1));
      const k = (j * N + i) * 4;
      img.data[k] = r; img.data[k + 1] = gg; img.data[k + 2] = b; img.data[k + 3] = a;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}
// Same color scale as the poster's MATLAB sensitivity plots ("parula"):
// t = 0 (small margin, sensitive) -> dark blue ... t = 1 (large margin) -> yellow
const PARULA = [
  [62, 38, 168], [72, 82, 244], [46, 135, 247], [18, 177, 214],
  [55, 200, 151], [171, 199, 57], [254, 195, 56], [249, 251, 21],
];
const HEAT_ALPHA = 0.6;   // see-through enough to keep the target visible
function marginColor(t) {
  const f = clamp(t, 0, 1) * (PARULA.length - 1);
  const i = Math.min(PARULA.length - 2, Math.floor(f)), w = f - i;
  const rgb = PARULA[i].map((v, k) => Math.round(v + (PARULA[i + 1][k] - v) * w));
  return [...rgb, Math.round(255 * HEAT_ALPHA)];
}

function drawHeatmap() {
  if (!heatCanvas) heatCanvas = buildHeatmap();
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(heatCanvas, toPx(0), toPy(FRAME_H), FRAME_W * L.scale, FRAME_H * L.scale);
  ctx.restore();
}

// color bar, bottom-center of the plot (below the target)
function drawHeatLegend() {
  const w = 0.62 * L.scale, h = L.font * 0.6;
  const x = toPx(FRAME_W / 2) - w / 2, y = toPy(0.075);
  const pad = L.font * 0.6;
  const title = 'Timing margin before a \u00b13 mm miss (\u00b5s)';
  ctx.save();
  ctx.font = `700 ${L.font * 0.72}px ${FONT}`;
  const boxW = Math.max(w, ctx.measureText(title).width) + pad * 2;
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.strokeStyle = '#E3E7EE'; ctx.lineWidth = 1 * L.u;
  ctx.beginPath(); ctx.roundRect(x + w / 2 - boxW / 2, y - L.font * 1.75, boxW, L.font * 3.35, 6 * L.u); ctx.fill(); ctx.stroke();
  const grad = ctx.createLinearGradient(x, 0, x + w, 0);
  for (let k = 0; k <= 10; k++) {
    const [r, g, b] = marginColor(k / 10);
    grad.addColorStop(k / 10, `rgb(${r},${g},${b})`);
  }
  ctx.fillStyle = grad; ctx.fillRect(x, y, w, h);
  ctx.fillStyle = COLOR.slate;
  ctx.font = `700 ${L.font * 0.72}px ${FONT}`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  ctx.fillText(title, x + w / 2, y - L.font * 0.3);
  ctx.font = `${L.font * 0.68}px ${FONT}`;
  ctx.textBaseline = 'top';
  const [lo, hi] = MARGIN_SCALE_US;
  for (let v = lo; v <= hi; v++) ctx.fillText((v === lo ? '\u2264' : v === hi ? '\u2265' : '') + v, x + (v - lo) / (hi - lo) * w, y + h + 2 * L.u);
  ctx.restore();
}

// small badge under the time readout when hardware timing is on
function drawHwBadge() {
  if (!hwMode) return;
  const text = `HARDWARE TIMING  \u00b7  0.5 \u00b5s timer  \u00b7  \u03c3 ${JITTER_LEVELS_US[jitterIdx]} \u00b5s jitter`;
  ctx.font = `700 ${L.font * 0.72}px ${FONT}`;
  const w = ctx.measureText(text).width;
  const x = toPx(0) + L.font * 3.6, y = toPy(FRAME_H) + L.font * (shot ? 2.75 : 0.9);
  ctx.fillStyle = COLOR.accent;
  ctx.beginPath(); ctx.roundRect(x - 10 * L.u, y - 4 * L.u, w + 20 * L.u, L.font * 1.3, 6 * L.u); ctx.fill();
  ctx.fillStyle = '#FFFFFF'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillText(text, x, y);
}

// ---------------- TDoA hyperbolas (marching squares) ----------------
// For each mic i, every point where (distance to Mic i) - (distance to Mic 1)
// equals WAVE_SPEED * (t_i - t_1) lies on one hyperbola. The impact is where they meet.
function computeHyperbolas(times) {
  const N = 220;
  const out = [];
  for (let i = 1; i < MICS.length; i++) {
    const target = WAVE_SPEED * (times[i] - times[0]);
    const f = (x, y) => distM(x, y, MICS[i].x, MICS[i].y) - distM(x, y, MICS[0].x, MICS[0].y) - target;
    const vals = [];
    for (let a = 0; a <= N; a++) {
      vals.push([]);
      for (let b = 0; b <= N; b++) vals[a].push(f(a / N * FRAME_W, b / N * FRAME_H));
    }
    const segs = [];
    for (let a = 0; a < N; a++) {
      for (let b = 0; b < N; b++) {
        const x0 = a / N * FRAME_W, x1 = (a + 1) / N * FRAME_W;
        const y0 = b / N * FRAME_H, y1 = (b + 1) / N * FRAME_H;
        const v00 = vals[a][b], v10 = vals[a + 1][b], v11 = vals[a + 1][b + 1], v01 = vals[a][b + 1];
        const pts = [];
        const edge = (va, vb, xa, ya, xb, yb) => {
          if ((va < 0) !== (vb < 0)) { const t = va / (va - vb); pts.push([xa + t * (xb - xa), ya + t * (yb - ya)]); }
        };
        edge(v00, v10, x0, y0, x1, y0);
        edge(v10, v11, x1, y0, x1, y1);
        edge(v11, v01, x1, y1, x0, y1);
        edge(v01, v00, x0, y1, x0, y0);
        if (pts.length >= 2) segs.push([pts[0], pts[1]]);
        if (pts.length === 4) segs.push([pts[2], pts[3]]);
      }
    }
    out.push({ mic: i, segs });
  }
  return out;
}

// ---------------- drawing ----------------
function draw(now) {
  ctx.setTransform(L.dpr, 0, 0, L.dpr, 0, 0);
  ctx.clearRect(0, 0, L.w, L.h);

  drawGrid();
  drawTarget();
  if (heatmapOn) drawHeatmap();
  if (hyperbolas) drawHyperbolas();
  if (running && shot) drawWave();
  drawFrame();
  drawMics(now);
  if (estimate) drawEstimate();
  if (shot) drawShot();
  if (heatmapOn) drawHeatLegend();
  if (padConnected || mouseInside || keyAiming) drawCrosshair();
  drawReadout();
  drawHwBadge();
  if (timingOn) drawTiming();
}

function drawGrid() {
  const x0 = toPx(0), x1 = toPx(FRAME_W), y0 = toPy(0), y1 = toPy(FRAME_H);
  ctx.fillStyle = COLOR.plotBg;
  ctx.fillRect(x0, y1, x1 - x0, y0 - y1);

  ctx.lineWidth = 1 * L.u;
  const minor = 0.1, major = 0.4;
  const isMajor = v => Math.abs(v / major - Math.round(v / major)) < 1e-6;
  for (let k = 0; k * minor <= FRAME_W + 1e-9; k++) {
    const v = k * minor;
    ctx.strokeStyle = isMajor(v) ? COLOR.gridMajor : COLOR.grid;
    ctx.beginPath(); ctx.moveTo(toPx(v), y0); ctx.lineTo(toPx(v), y1); ctx.stroke();
  }
  for (let k = 0; k * minor <= FRAME_H + 1e-9; k++) {
    const v = k * minor;
    ctx.strokeStyle = isMajor(v) ? COLOR.gridMajor : COLOR.grid;
    ctx.beginPath(); ctx.moveTo(x0, toPy(v)); ctx.lineTo(x1, toPy(v)); ctx.stroke();
  }

  // axis labels
  ctx.fillStyle = COLOR.gray;
  ctx.font = `${L.font * 0.8}px ${FONT}`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (let k = 0; k * major <= FRAME_W + 1e-9; k++) ctx.fillText((k * major).toFixed(1), toPx(k * major), y0 + L.micR + 6);
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (let k = 0; k * major <= FRAME_H + 1e-9; k++) ctx.fillText((k * major).toFixed(1), x0 - L.micR - 8, toPy(k * major));

  ctx.fillStyle = COLOR.slate;
  ctx.font = `600 ${L.font * 0.85}px ${FONT}`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.fillText('X (m)', (x0 + x1) / 2, y0 + L.micR + L.font * 1.4);
  ctx.save();
  ctx.translate(x0 - L.micR - L.font * 2.7, (y0 + y1) / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textBaseline = 'middle';
  ctx.fillText('Y (m)', 0, 0);
  ctx.restore();
}

function drawFrame() {
  ctx.strokeStyle = COLOR.navy;
  ctx.lineWidth = Math.max(3, L.scale * 0.01);
  ctx.strokeRect(toPx(0), toPy(FRAME_H), FRAME_W * L.scale, FRAME_H * L.scale);
}

// ---------- the paper silhouette target (23 in x 35 in, real colors) ----------
// Shapes are laid out in "paper units": u = 0..1 across, v = 0..1 down the sheet,
// measured from a photo of the real target, then converted to meters.
function drawTarget() {
  const left = TARGET_CX - TARGET_W / 2, top = TARGET_CY + TARGET_H / 2;
  const PX = u => toPx(left + u * TARGET_W);
  const PY = v => toPy(top - v * TARGET_H);
  const SU = u => u * TARGET_W * L.scale;   // width in px of u units
  const SV = v => v * TARGET_H * L.scale;   // height in px of v units

  ctx.save();

  // paper sheet
  ctx.shadowColor = 'rgba(31,42,68,0.18)'; ctx.shadowBlur = 10 * L.u; ctx.shadowOffsetY = 2 * L.u;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(PX(0), PY(0), SU(1), SV(1));
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = '#CDD3DD'; ctx.lineWidth = 1 * L.u;
  ctx.strokeRect(PX(0), PY(0), SU(1), SV(1));

  // silhouette outline: right half, top-center -> bottom-center (du = offset from center)
  const half = (s) => {
    const X = du => PX(0.5 + s * du);
    ctx.moveTo(X(0), PY(0.165));
    ctx.bezierCurveTo(X(0.085), PY(0.165), X(0.145), PY(0.20), X(0.145), PY(0.262));   // crown
    ctx.bezierCurveTo(X(0.172), PY(0.262), X(0.172), PY(0.318), X(0.148), PY(0.322));  // ear
    ctx.bezierCurveTo(X(0.142), PY(0.36), X(0.11), PY(0.385), X(0.085), PY(0.39));     // jaw
    ctx.lineTo(X(0.085), PY(0.42));                                                     // neck
    ctx.bezierCurveTo(X(0.085), PY(0.47), X(0.30), PY(0.49), X(0.36), PY(0.54));       // shoulder
    ctx.bezierCurveTo(X(0.395), PY(0.565), X(0.405), PY(0.59), X(0.405), PY(0.64));
    ctx.lineTo(X(0.405), PY(0.915));                                                    // side
    ctx.lineTo(X(0), PY(0.915));                                                        // bottom
  };
  ctx.fillStyle = TGT.tan;
  for (const s of [1, -1]) {
    ctx.beginPath(); half(s);
    ctx.lineTo(PX(0.5 - s * 0.004), PY(0.915)); ctx.lineTo(PX(0.5 - s * 0.004), PY(0.165)); // overlap center
    ctx.closePath(); ctx.fill();
  }
  ctx.strokeStyle = TGT.outline; ctx.lineWidth = 1.5 * L.u;
  for (const s of [1, -1]) { ctx.beginPath(); half(s); ctx.stroke(); }

  // rounded oval helper (center + half sizes in paper units)
  const oval = (cu, cv, hu, hv) => {
    const w = SU(hu * 2), h = SV(hv * 2);
    ctx.beginPath();
    ctx.roundRect(PX(cu) - w / 2, PY(cv) - h / 2, w, h, Math.min(w, h) / 2);
  };
  const text = (str, u, v, color, size) => {
    ctx.fillStyle = color;
    ctx.font = `700 ${size}px ${FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(str, PX(u), PY(v));
  };
  const numSize = Math.max(9, SV(0.026));

  // head scoring zone
  const hc = 0.287;
  ctx.beginPath(); ctx.ellipse(PX(0.5), PY(hc), SU(0.118), SV(0.098), 0, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF'; ctx.fill();
  ctx.lineWidth = 1 * L.u; ctx.strokeStyle = TGT.ringOnWhite;
  ctx.beginPath(); ctx.ellipse(PX(0.5), PY(hc), SU(0.083), SV(0.074), 0, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.ellipse(PX(0.5), PY(hc), SU(0.052), SV(0.050), 0, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.ellipse(PX(0.5), PY(hc), SU(0.036), SV(0.030), 0, 0, Math.PI * 2);
  ctx.fillStyle = TGT.xFill; ctx.fill();
  text('X', 0.5, hc, '#FFFFFF', numSize * 1.05);
  for (const s of [-1, 1]) {
    text('9', 0.5 + s * 0.067, hc, TGT.number, numSize * 0.85);
    text('8', 0.5 + s * 0.100, hc, TGT.number, numSize * 0.85);
  }

  // body scoring zones
  const bc = 0.685;
  ctx.lineWidth = 1.5 * L.u; ctx.strokeStyle = TGT.ringOnTan;
  oval(0.5, bc, 0.266, 0.215); ctx.stroke();
  oval(0.5, bc, 0.213, 0.180); ctx.stroke();
  oval(0.5, bc, 0.156, 0.130); ctx.fillStyle = '#FFFFFF'; ctx.fill();
  ctx.lineWidth = 1 * L.u; ctx.strokeStyle = TGT.ringOnWhite;
  oval(0.5, bc, 0.114, 0.095); ctx.stroke();
  oval(0.5, bc, 0.069, 0.060); ctx.stroke();
  for (const s of [-1, 1]) {
    text('9', 0.5 + s * 0.088, bc, TGT.number, numSize);
    text('8', 0.5 + s * 0.132, bc, TGT.number, numSize);
    text('7', 0.5 + s * 0.184, bc, '#FFFFFF', numSize);
    text('6', 0.5 + s * 0.238, bc, '#FFFFFF', numSize);
  }

  // two corner rosettes
  for (const cu of [0.16, 0.84]) {
    const cx = PX(cu), cy = PY(0.875), r = SU(0.10);
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF'; ctx.fill();
    ctx.lineWidth = 1 * L.u; ctx.strokeStyle = TGT.ringOnWhite; ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, cy, r * 0.45, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath();
    for (let k = 0; k < 8; k++) {
      const a = (k + 0.5) * Math.PI / 4;
      ctx.moveTo(cx + Math.cos(a) * r * 0.45, cy + Math.sin(a) * r * 0.45);
      ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
    ctx.stroke();
  }

  ctx.restore();
}

function drawHyperbolas() {
  ctx.save();
  if (heatmapOn) {   // white underlay so the curves stay visible over the dark blue
    ctx.lineWidth = 4.5 * L.u; ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.beginPath();
    hyperbolas.forEach(h => h.segs.forEach(([p, q]) => { ctx.moveTo(toPx(p[0]), toPy(p[1])); ctx.lineTo(toPx(q[0]), toPy(q[1])); }));
    ctx.stroke();
  }
  ctx.lineWidth = 2 * L.u;
  ctx.globalAlpha = 0.55;
  ctx.strokeStyle = COLOR.navy;
  ctx.beginPath();
  hyperbolas.forEach(h => {
    h.segs.forEach(([p, q]) => { ctx.moveTo(toPx(p[0]), toPy(p[1])); ctx.lineTo(toPx(q[0]), toPy(q[1])); });
  });
  ctx.stroke();
  ctx.restore();
}

function drawWave() {
  const r = WAVE_SPEED * simTime * L.scale;
  ctx.save();
  ctx.beginPath();
  ctx.rect(toPx(0), toPy(FRAME_H), FRAME_W * L.scale, FRAME_H * L.scale);
  ctx.clip();
  const cx = toPx(shot.x), cy = toPy(shot.y);
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(200,68,42,0.06)'; ctx.fill();
  ctx.strokeStyle = COLOR.accent; ctx.lineWidth = 3 * L.u; ctx.stroke();
  ctx.restore();
}

// text with a white halo so it stays readable over the grid and target
function haloText(str, x, y) {
  ctx.lineJoin = 'round';
  ctx.lineWidth = 5 * L.u; ctx.strokeStyle = 'rgba(255,255,255,0.95)';
  ctx.strokeText(str, x, y);
  ctx.fillText(str, x, y);
}

function drawMics(now) {
  const R = L.micR;
  MICS.forEach((m, i) => {
    const x = toPx(m.x), y = toPy(m.y);

    // expanding ring right after the shock wave reaches the mic
    if (hitFlash[i] !== null) {
      const age = (now - hitFlash[i]) / 600;
      if (age < 1) {
        ctx.beginPath(); ctx.arc(x, y, R + age * R * 2.5, 0, Math.PI * 2);
        ctx.strokeStyle = COLOR.accent; ctx.globalAlpha = 1 - age; ctx.lineWidth = 3 * L.u; ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }

    ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2);
    ctx.fillStyle = hitTimes[i] !== null ? COLOR.navy : '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 3 * L.u; ctx.strokeStyle = COLOR.navy; ctx.stroke();

    // label sits inside the frame, toward the center
    const dx = m.x < FRAME_W / 2 ? 1 : -1;
    const dy = m.y < FRAME_H / 2 - 1e-9 ? 1 : m.y > FRAME_H / 2 + 1e-9 ? -1 : 0;
    ctx.font = `700 ${L.font}px ${FONT}`;
    ctx.textAlign = dx > 0 ? 'left' : 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = COLOR.navy;
    haloText(m.label, x + dx * R * 1.8, y - dy * R * 2.0);
  });
}

function drawShot() {
  const x = toPx(shot.x), y = toPy(shot.y), R = Math.max(6, L.scale * 0.014);
  ctx.beginPath(); ctx.arc(x, y, R + 3.5 * L.u, 0, Math.PI * 2);
  ctx.fillStyle = COLOR.navy; ctx.fill();
  ctx.beginPath(); ctx.arc(x, y, R + 2 * L.u, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF'; ctx.fill();
  ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2);
  ctx.fillStyle = COLOR.accent; ctx.fill();
}

function drawEstimate() {
  const x = toPx(estimate.x), y = toPy(estimate.y), R = Math.max(14, L.scale * 0.035);
  ctx.strokeStyle = COLOR.navy; ctx.lineWidth = 3 * L.u;
  ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x - R * 1.6, y); ctx.lineTo(x - R * 0.55, y);
  ctx.moveTo(x + R * 0.55, y); ctx.lineTo(x + R * 1.6, y);
  ctx.moveTo(x, y - R * 1.6); ctx.lineTo(x, y - R * 0.55);
  ctx.moveTo(x, y + R * 0.55); ctx.lineTo(x, y + R * 1.6);
  ctx.stroke();
}

function drawCrosshair() {
  const x = toPx(crosshair.x), y = toPy(crosshair.y), R = Math.max(16, L.scale * 0.045);
  ctx.save();
  ctx.globalAlpha = 0.9;
  ctx.strokeStyle = COLOR.slate; ctx.lineWidth = 2 * L.u;
  ctx.setLineDash([4 * L.u, 4 * L.u]);
  ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2); ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(x - R * 1.5, y); ctx.lineTo(x - R * 0.35, y);
  ctx.moveTo(x + R * 0.35, y); ctx.lineTo(x + R * 1.5, y);
  ctx.moveTo(x, y - R * 1.5); ctx.lineTo(x, y - R * 0.35);
  ctx.moveTo(x, y + R * 0.35); ctx.lineTo(x, y + R * 1.5);
  ctx.stroke();
  ctx.beginPath(); ctx.arc(x, y, 2.5 * L.u, 0, Math.PI * 2); ctx.fillStyle = COLOR.slate; ctx.fill();
  // coordinates next to the crosshair
  ctx.font = `600 ${L.font * 0.8}px ${MONO}`;
  ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
  ctx.fillStyle = COLOR.slate;
  const label = `(${crosshair.x.toFixed(2)}, ${crosshair.y.toFixed(2)})`;
  const tx = crosshair.x > FRAME_W * 0.7 ? x - R * 1.2 - ctx.measureText(label).width : x + R * 1.2;
  haloText(label, tx, y - R * 1.0);
  ctx.restore();
}

// shock-wave time / radius, top-left of the plot
function drawReadout() {
  if (!shot) return;
  const text = `t = ${(simTime * 1000).toFixed(3)} ms    r = ${(WAVE_SPEED * simTime).toFixed(3)} m`;
  ctx.font = `600 ${L.font * 0.8}px ${MONO}`;
  const w = ctx.measureText(text).width;
  const x = toPx(0) + L.font * 3.6, y = toPy(FRAME_H) + L.font * 0.9;
  ctx.fillStyle = '#FFFFFF';
  ctx.strokeStyle = '#E3E7EE'; ctx.lineWidth = 1 * L.u;
  ctx.beginPath(); ctx.roundRect(x - 10 * L.u, y - 5 * L.u, w + 20 * L.u, L.font * 1.45, 6 * L.u); ctx.fill(); ctx.stroke();
  ctx.fillStyle = COLOR.accent;
  ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillText(text, x, y);
}

// ---------------- timing diagram (strip below the map) ----------------
// One row per mic on a shared time axis (ms since impact). As the shock wave
// reaches a mic, its row shows the N-wave pulse and the comparator's rising
// edge; once all four are in, arrows show each TDoA relative to Mic 1.
const tcanvas = document.getElementById('timing-canvas');
const tctx = tcanvas.getContext('2d');
const TL = {};
const T_MAX = Math.hypot(FRAME_W, FRAME_H) / WAVE_SPEED * 1.05;  // fixed axis: farthest possible arrival

function resizeTiming() {
  const box = tcanvas.parentElement.getBoundingClientRect();
  TL.w = box.width; TL.h = box.height;
  if (!TL.w || !TL.h) return;
  TL.dpr = window.devicePixelRatio || 1;
  tcanvas.width = Math.round(TL.w * TL.dpr);
  tcanvas.height = Math.round(TL.h * TL.dpr);
  tcanvas.style.width = TL.w + 'px';
  tcanvas.style.height = TL.h + 'px';
  TL.font = (parseFloat(getComputedStyle(document.documentElement).fontSize) || 18) * 0.82;
  TL.ml = TL.font * 7.2; TL.mr = TL.font * 1.5; TL.mt = TL.font * 2.4; TL.mb = TL.font * 1.7;
}

// Measured-style N-wave, traced from a real 5.56 mm recording.
// tau = time since arrival / N-wave duration; value = pressure / peak.
// Sharp rise to the peak, fast initial decay, linear fall through zero
// (with a small kink), trough, sharp recompression with a small overshoot.
const NWAVE = [
  [0, 0], [0.09, 1.0], [0.14, 0.62], [0.28, 0.28], [0.43, 0.0], [0.58, -0.25],
  [0.66, -0.28], [0.70, -0.27], [0.72, -0.35], [0.92, -0.67], [0.97, 0.18],
  [1.02, 0.0], [1.08, 0.05],
];
const NWAVE_DUR = 0.12e-3;   // displayed N-wave length (s): ~0.1 ms is typical for a 5.56 round near the mics

// small fixed "sensor noise" so the trace looks recorded (same every frame)
function traceNoise(i, k) {
  const v = Math.sin(k * 12.9898 + i * 78.233) * 43758.5453;
  return (v - Math.floor(v) - 0.5) * 0.035;
}

function nwave(tau, i, k) {
  let v = 0;
  if (tau >= 0 && tau <= 1.08) {
    for (let n = 0; n < NWAVE.length - 1; n++) {
      const [t0, v0] = NWAVE[n], [t1, v1] = NWAVE[n + 1];
      if (tau >= t0 && tau <= t1) { v = v0 + (v1 - v0) * (tau - t0) / (t1 - t0); break; }
    }
  } else if (tau > 1.08) {   // small decaying ringing after the wave
    const r = tau - 1.08;
    v = 0.05 * Math.cos(2 * Math.PI * r / 0.16) * Math.exp(-r / 0.35);
  }
  return v + traceNoise(i, k);
}

function drawTiming() {
  if (!TL.w || !TL.h) return;
  const c = tctx, u = L.u;
  c.setTransform(TL.dpr, 0, 0, TL.dpr, 0, 0);
  c.clearRect(0, 0, TL.w, TL.h);
  const x0 = TL.ml, x1 = TL.w - TL.mr, y0 = TL.mt, y1 = TL.h - TL.mb;
  // Time window: zoomed to this shot's arrivals so the N-wave shape is readable
  let w0 = 0, w1 = T_MAX;
  if (shot) {
    const first = Math.min(...trueTimes), last = Math.max(...trueTimes);
    const pad = Math.max(0.12e-3, 0.12 * (last - first));
    w0 = Math.max(0, first - pad);
    w1 = last + NWAVE_DUR * 1.4 + pad;
    if (w1 - w0 < 1.0e-3) { const mid = (w0 + w1) / 2; w0 = Math.max(0, mid - 0.5e-3); w1 = w0 + 1.0e-3; }
  }
  const tx = t => x0 + ((t - w0) / (w1 - w0)) * (x1 - x0);
  const rowH = (y1 - y0) / MICS.length;

  // title + color key
  c.textBaseline = 'middle'; c.textAlign = 'left';
  c.fillStyle = COLOR.navy; c.font = `700 ${TL.font * 1.1}px ${FONT}`;
  const title = 'Microphone Signals & Comparator Edges';
  const ty = TL.mt * 0.48;
  c.fillText(title, TL.font * 0.9, ty);
  let kx = TL.font * 0.9 + c.measureText(title).width + TL.font * 2;
  c.font = `${TL.font}px ${FONT}`;
  c.strokeStyle = COLOR.accent; c.lineWidth = 2 * u;
  c.beginPath(); c.moveTo(kx, ty); c.lineTo(kx + TL.font * 1.6, ty); c.stroke();
  kx += TL.font * 2.1;
  c.fillStyle = COLOR.slate; c.fillText('N-wave at the mic', kx, ty);
  kx += c.measureText('N-wave at the mic').width + TL.font * 1.6;
  c.strokeStyle = COLOR.navy; c.lineWidth = 2.5 * u;
  c.beginPath(); c.moveTo(kx + TL.font * 0.3, ty - TL.font * 0.6); c.lineTo(kx + TL.font * 0.3, ty + TL.font * 0.6); c.stroke();
  kx += TL.font * 1.0;
  c.fillText('Comparator edge (captured time)', kx, ty);

  // time grid + axis: pick a tick step that gives about 6-10 labels
  const spanMs = (w1 - w0) * 1000;
  const stepMs = [0.05, 0.1, 0.2, 0.25, 0.5, 1].find(v => spanMs / v <= 10) || 1;
  const decimals = stepMs < 0.1 ? 2 : stepMs < 1 ? (stepMs === 0.25 ? 2 : 1) : 0;
  c.lineWidth = 1 * u;
  c.font = `${TL.font * 0.9}px ${FONT}`;
  c.textAlign = 'center'; c.textBaseline = 'top';
  for (let k = Math.ceil(w0 * 1000 / stepMs - 1e-9); k * stepMs <= w1 * 1000 + 1e-9; k++) {
    const ms = k * stepMs, x = tx(ms / 1000);
    c.strokeStyle = COLOR.grid;
    c.beginPath(); c.moveTo(x, y0); c.lineTo(x, y1); c.stroke();
    c.fillStyle = COLOR.gray; c.fillText(ms.toFixed(decimals), x, y1 + TL.font * 0.35);
  }
  c.textAlign = 'left';
  c.fillText('Time (ms)', TL.font * 0.9, y1 + TL.font * 0.35);

  // how far the "recording" has progressed (clamped to the window)
  const tNow = shot ? (running ? clamp(simTime, w0, w1) : w1) : w0;
  const times = shot ? usedTimes() : null;
  const A = rowH * 0.66;          // peak height of the N-wave in px (trough is 0.67 of this)
  const step = 1.5 * u;           // px between trace samples

  MICS.forEach((m, i) => {
    const yc = y0 + rowH * (i + 0.5);
    c.fillStyle = COLOR.navy; c.font = `700 ${TL.font * 1.05}px ${FONT}`;
    c.textAlign = 'left'; c.textBaseline = 'middle';
    c.fillText(m.label, TL.font * 0.9, yc);

    // light baseline for the part not yet recorded
    const xNow = tx(tNow);
    c.strokeStyle = '#D9DEE7'; c.lineWidth = 1.5 * u;
    c.beginPath(); c.moveTo(Math.max(x0, xNow), yc); c.lineTo(x1, yc); c.stroke();

    if (!shot) return;

    // comparator edge (captured time), drawn first so the red trace stays on top
    if (hitTimes[i] !== null) {
      const xe = tx(times[i]);
      c.strokeStyle = COLOR.navy; c.lineWidth = 2 * u;
      c.beginPath(); c.moveTo(xe, yc - rowH * 0.48); c.lineTo(xe, yc + rowH * 0.48); c.stroke();
      c.fillStyle = COLOR.navy;
      c.beginPath(); c.arc(xe, yc - rowH * 0.48, 3 * u, 0, Math.PI * 2); c.fill();
    }

    // recorded trace in Mines red, from the window start up to now
    if (xNow > x0) {
      c.strokeStyle = COLOR.accent; c.lineWidth = 2 * u; c.lineJoin = 'round';
      c.beginPath();
      let k = Math.round(w0 * 1e7);          // keeps the noise pattern fixed in time
      for (let x = x0; x <= xNow; x += step, k++) {
        const t = w0 + (x - x0) / (x1 - x0) * (w1 - w0);
        const y = yc - A * nwave((t - trueTimes[i]) / NWAVE_DUR, i, k);
        if (x === x0) c.moveTo(x, y); else c.lineTo(x, y);
      }
      c.stroke();
    }
  });

  if (!shot) {
    c.fillStyle = COLOR.gray; c.font = `italic ${TL.font * 1.05}px ${FONT}`;
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText('Fire a shot to see when the shock wave reaches each microphone', (x0 + x1) / 2, y0 + rowH * 2);
  }

  // sweeping cursor during the slow-motion shot
  if (running && shot) {
    const x = tx(tNow);
    c.strokeStyle = COLOR.slate; c.lineWidth = 1.5 * u;
    c.setLineDash([4 * u, 3 * u]);
    c.beginPath(); c.moveTo(x, y0 - TL.font * 0.3); c.lineTo(x, y1); c.stroke();
    c.setLineDash([]);
  }
}

// ---------------- side panel ----------------
function setVal(id, text, cls) {
  const el = document.getElementById(id);
  el.textContent = text;
  el.className = 'val ' + cls;
}
const DASH = '—';

function updatePanel() {
  if (shot) {
    setVal('bullet-x', shot.x.toFixed(4) + ' m', 'impact');
    setVal('bullet-y', shot.y.toFixed(4) + ' m', 'impact');
  } else {
    setVal('bullet-x', DASH, 'waiting'); setVal('bullet-y', DASH, 'waiting');
  }

  document.getElementById('arrival-note').textContent =
    hwMode ? `(measured: 0.5 \u00b5s timer, \u03c3 ${JITTER_LEVELS_US[jitterIdx]} \u00b5s jitter)` : '';
  const shown = shot ? usedTimes() : null;

  MICS.forEach((m, i) => {
    if (hitTimes[i] !== null) setVal('t' + (i + 1), (shown[i] * 1000).toFixed(4) + ' ms', 'hit');
    else setVal('t' + (i + 1), DASH, 'waiting');
  });

  for (let i = 1; i < MICS.length; i++) {
    if (hitTimes[i] !== null && hitTimes[0] !== null) {
      const us = (shown[i] - shown[0]) * 1e6;
      setVal('d' + (i + 1), (us >= 0 ? '+' : '−') + Math.abs(us).toFixed(2) + ' µs', 'hit');
    } else setVal('d' + (i + 1), DASH, 'waiting');
  }

  if (estimate && shot) {
    setVal('est-x', estimate.x.toFixed(4) + ' m', 'solved');
    setVal('est-y', estimate.y.toFixed(4) + ' m', 'solved');
    const errMm = distM(shot.x, shot.y, estimate.x, estimate.y) * 1000;
    setVal('est-err', errMm.toFixed(3) + ' mm', 'solved');
    const ok = errMm <= SPEC_M * 1000;
    const spec = document.getElementById('spec-status');
    spec.textContent = ok ? '\u2713 Within goal' : '\u2717 Outside goal';
    spec.className = 'spec ' + (ok ? 'ok' : 'bad');
  } else {
    setVal('est-x', DASH, 'waiting'); setVal('est-y', DASH, 'waiting'); setVal('est-err', DASH, 'waiting');
    const spec = document.getElementById('spec-status');
    spec.textContent = DASH; spec.className = 'spec waiting';
  }
}

// ---------------- Xbox controller (Gamepad API) ----------------
function getPad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  for (const p of pads) if (p && p.connected) return p;
  return null;
}

function setPadStatus(on) {
  if (on === padConnected) return;
  padConnected = on;
  const pill = document.getElementById('pad-status');
  pill.className = 'pill ' + (on ? 'pill-on' : 'pill-off');
  document.getElementById('pad-status-text').textContent =
    on ? 'Controller connected' : 'Press any button on the controller to connect';
}

// Rumble. Xbox controllers also have motors in the triggers; when the browser
// supports "trigger-rumble" we use it (it drives the body motors too),
// otherwise the standard "dual-rumble".
const rumbleLog = { last: 'none yet', count: 0 };
function rumble(ms, strong, weak, trigger) {
  if (!RUMBLE) return;
  const pad = getPad();
  const act = pad && pad.vibrationActuator;
  if (!act) { rumbleLog.last = pad ? 'browser reports no vibration support' : 'no controller'; return; }
  const effects = act.effects || [act.type];
  const useTrigger = trigger > 0 && effects.includes('trigger-rumble');
  const type = useTrigger ? 'trigger-rumble' : 'dual-rumble';
  const params = { startDelay: 0, duration: ms, strongMagnitude: strong, weakMagnitude: weak };
  if (useTrigger) { params.leftTrigger = trigger; params.rightTrigger = trigger; }
  rumbleLog.count++;
  rumbleLog.last = type + ' sent...';
  try {
    act.playEffect(type, params)
      .then(r => { rumbleLog.last = `${type}: ${r}`; })
      .catch(e => { rumbleLog.last = `${type} failed: ${e && e.message ? e.message : e}`; });
  } catch (e) {
    rumbleLog.last = `${type} threw: ${e.message}`;
  }
}

function pollPad(dt) {
  const pad = getPad();
  if (!pad) { setPadStatus(false); prevButtons = []; return; }
  const firstSeen = !padConnected;
  setPadStatus(true);

  const down = i => !!pad.buttons[i] && (pad.buttons[i].pressed || pad.buttons[i].value > 0.5);
  if (firstSeen) prevButtons = pad.buttons.map((_, i) => down(i)); // the "connect" press doesn't fire
  const pressed = i => down(i) && !prevButtons[i];                  // true only on the press itself

  // left stick -> velocity (dead zone + squared curve = fine control near center)
  const ax = pad.axes[0] || 0, ay = pad.axes[1] || 0;
  const mag = Math.hypot(ax, ay);
  let vx = 0, vy = 0;
  if (mag > DEADZONE) {
    const amt = Math.min(1, (mag - DEADZONE) / (1 - DEADZONE));
    const speed = amt * amt * AIM_SPEED;
    vx = (ax / mag) * speed;
    vy = -(ay / mag) * speed; // stick up = negative axis value = +y on the grid
  }
  if (down(BTN.LEFT)) vx -= FINE_SPEED;
  if (down(BTN.RIGHT)) vx += FINE_SPEED;
  if (down(BTN.UP)) vy += FINE_SPEED;
  if (down(BTN.DOWN)) vy -= FINE_SPEED;
  moveCrosshair(vx * dt, vy * dt);

  if (pressed(BTN.RT)) fireAt(crosshair.x, crosshair.y);
  if (pressed(BTN.A)) toggleTiming();
  if (pressed(BTN.B)) clearSim();
  if (pressed(BTN.X)) toggleHardware();
  if (pressed(BTN.LB)) cycleJitter();
  if (pressed(BTN.Y)) toggleHeatmap();

  prevButtons = pad.buttons.map((_, i) => down(i));
}

function moveCrosshair(dx, dy) {
  crosshair.x = clamp(crosshair.x + dx, 0, FRAME_W);
  crosshair.y = clamp(crosshair.y + dy, 0, FRAME_H);
}

window.addEventListener('gamepadconnected', () => setPadStatus(true));
window.addEventListener('gamepaddisconnected', () => { if (!getPad()) setPadStatus(false); });

// ---------------- diagnostics overlay (press D) ----------------
const diagEl = document.getElementById('diag');
let diagTimer = 0;
function updateDiag(now) {
  if (diagEl.hidden || now - diagTimer < 250) return;
  diagTimer = now;
  const pad = getPad();
  const act = pad && pad.vibrationActuator;
  diagEl.textContent = [
    'DIAGNOSTICS (press D to hide, R on keyboard = test rumble)',
    `controller:     ${pad ? pad.id : 'none'}`,
    `mapping:        ${pad ? pad.mapping || '(none)' : '-'}`,
    `vibration:      ${act ? 'yes, effects = ' + (act.effects || [act.type]).join(', ') : 'NOT available'}`,
    `last rumble:    ${rumbleLog.last}   (sent ${rumbleLog.count}x)`,
    `page focused:   ${document.hasFocus()}   visible: ${document.visibilityState}`,
    `screen:         ${screen.width}x${screen.height} @${window.devicePixelRatio}x   window ${innerWidth}x${innerHeight}`,
    `browser:        ${navigator.userAgent.replace(/^Mozilla\/5\.0 /, '')}`,
  ].join('\n');
}

// ---------------- mouse ----------------
function mouseToMeters(e) {
  const r = canvas.getBoundingClientRect();
  return { x: fromPx(e.clientX - r.left), y: fromPy(e.clientY - r.top) };
}
canvas.addEventListener('mousemove', e => {
  const p = mouseToMeters(e);
  mouseInside = p.x >= -0.02 && p.x <= FRAME_W + 0.02 && p.y >= -0.02 && p.y <= FRAME_H + 0.02;
  if (mouseInside) { crosshair.x = clamp(p.x, 0, FRAME_W); crosshair.y = clamp(p.y, 0, FRAME_H); }
});
canvas.addEventListener('mouseleave', () => { mouseInside = false; });
canvas.addEventListener('click', e => {
  const p = mouseToMeters(e);
  if (p.x < -0.02 || p.x > FRAME_W + 0.02 || p.y < -0.02 || p.y > FRAME_H + 0.02) return;
  fireAt(p.x, p.y);
});

// ---------------- keyboard (backup) ----------------
window.addEventListener('keydown', e => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
  if (e.repeat && (e.key === ' ' || e.key === 'Enter')) return;
  keys[e.key] = true;
  if (e.key.startsWith('Arrow')) keyAiming = true;
  if (e.key === ' ' || e.key === 'Enter') fireAt(crosshair.x, crosshair.y);
  if (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'c' || e.key === 'C') clearSim();
  if (e.key === 'd' || e.key === 'D') { diagEl.hidden = !diagEl.hidden; diagTimer = 0; }
  if (e.key === 'r' || e.key === 'R') rumble(400, 1.0, 1.0, 1.0);   // test rumble
  if (e.key === 'h' || e.key === 'H') toggleHardware();
  if (e.key === 'j' || e.key === 'J') cycleJitter();
  if (e.key === 'm' || e.key === 'M') toggleHeatmap();
  if (e.key === 't' || e.key === 'T') toggleTiming();
  if (e.key === 'f' || e.key === 'F') {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
    else document.exitFullscreen();
  }
});
window.addEventListener('keyup', e => { keys[e.key] = false; });

function pollKeys(dt) {
  const s = keys.Shift ? FINE_SPEED : AIM_SPEED * 0.5;
  let vx = 0, vy = 0;
  if (keys.ArrowLeft) vx -= s;
  if (keys.ArrowRight) vx += s;
  if (keys.ArrowUp) vy += s;
  if (keys.ArrowDown) vy -= s;
  if (vx || vy) moveCrosshair(vx * dt, vy * dt);
}

// ---------------- main loop (runs ~60 times per second) ----------------
let lastFrame = performance.now();
function loop(now) {
  const dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;
  try {
    pollPad(dt);
    pollKeys(dt);
    stepSim(now);
    draw(now);
    updateDiag(now);
  } catch (err) {
    console.error(err); // log it, but never let one bad frame freeze the booth display
  }
  requestAnimationFrame(loop);
}

// mic coordinates in the side panel + model summary (all from tdoa.js)
const fmt = v => (Math.round(v * 100) / 100).toString();
MICS.forEach((m, i) => {
  const el = document.getElementById('m' + (i + 1) + '-pos');
  if (el) el.textContent = `(${fmt(m.x)}, ${fmt(m.y)})`;
});
document.getElementById('model-info').innerHTML =
  `Bullet ${BULLET_SPEED} m/s (Mach ${(BULLET_SPEED / SPEED_OF_SOUND).toFixed(1)}) &middot; ` +
  `Mach angle ${(MACH_ANGLE * 180 / Math.PI).toFixed(1)}&deg;<br>` +
  `Shock wave crosses the frame at ${WAVE_SPEED.toFixed(0)} m/s &middot; ` +
  `Frame ${FRAME_W} m &times; ${FRAME_H} m &middot; Target 23&Prime; &times; 35&Prime;`;

resize();
resizeTiming();
updatePanel();
requestAnimationFrame(loop);
