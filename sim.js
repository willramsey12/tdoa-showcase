// =====================================================================
// sim.js — drawing, animation, and input (Xbox controller, mouse, keys)
// The physics/math lives in tdoa.js (loaded first).
// =====================================================================

// ---------------- settings you might want to tweak ----------------
const TIME_SCALE = 0.0035;     // slow motion: sim seconds per real second (~2.5 s per shot)
const DEADZONE = 0.15;         // ignore stick movement smaller than this (stops drift)
const AIM_SPEED = 1.1;         // crosshair speed at full stick (m per second)
const FINE_SPEED = 0.12;       // crosshair speed with the D-pad / arrow keys (m/s)
const SHOW_HYPERBOLAS = true;  // draw the TDOA curves after each shot
const RUMBLE = true;           // vibrate the controller (Chrome / Edge only)

const MIC_COLORS = ['#1d4ed8', '#c2410c', '#7e22ce', '#0f766e'];
const COLOR = {
  shot: '#dc2626', est: '#16a34a', wave: '#0284c7',
  frame: '#334155', grid: '#eef2f7', gridMajor: '#d5dde8', axis: '#64748b', cross: '#0f172a',
};

// Standard Gamepad API button numbers (Xbox layout)
const BTN = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };

// ---------------- simulation state ----------------
let shot = null;                         // true bullet position {x, y}
let estimate = null;                     // localizer output {x, y}
let hitTimes = MICS.map(() => null);     // sim time when the wave reached each mic
let hitFlash = MICS.map(() => null);     // real time of the hit (for the flash ring)
let hyperbolas = null;                   // curve segments, in meters
let running = false;
let shotStartReal = 0;                   // performance.now() when fired
let simTime = 0;                         // current sim time (s)

const crosshair = { x: FRAME_W / 2, y: FRAME_H / 2 };
let mouseInside = false;
let padConnected = false;
let prevButtons = [];
const keys = {};

// ---------------- canvas + layout ----------------
const canvas = document.getElementById('sim');
const ctx = canvas.getContext('2d');
const L = {}; // layout: sizes in CSS pixels

function resize() {
  const box = canvas.parentElement.getBoundingClientRect();
  L.w = box.width; L.h = box.height;
  L.dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(L.w * L.dpr);   // real pixels -> sharp on any screen
  canvas.height = Math.round(L.h * L.dpr);
  canvas.style.width = L.w + 'px';
  canvas.style.height = L.h + 'px';

  const base = Math.min(L.w, L.h);
  L.ml = base * 0.09; L.mr = base * 0.04; L.mt = base * 0.05; L.mb = base * 0.08; // margins
  L.scale = Math.min((L.w - L.ml - L.mr) / FRAME_W, (L.h - L.mt - L.mb) / FRAME_H); // px per meter
  const plotW = L.scale * FRAME_W, plotH = L.scale * FRAME_H;
  L.ox = L.ml + (L.w - L.ml - L.mr - plotW) / 2;        // pixel x of (0, 0)
  L.oy = L.mt + (L.h - L.mt - L.mb - plotH) / 2 + plotH; // pixel y of (0, 0)
  L.font = Math.max(12, base * 0.022);
  L.micR = Math.max(9, L.scale * 0.03);   // microphone dot radius
}
window.addEventListener('resize', resize);

const toPx = x => L.ox + x * L.scale;
const toPy = y => L.oy - y * L.scale;
const fromPx = px => (px - L.ox) / L.scale;
const fromPy = py => (L.oy - py) / L.scale;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const snap = (v, step) => Math.round(v / step) * step;

// ---------------- firing / clearing ----------------
function fireAt(x, y) {
  shot = { x: clamp(snap(x, 1e-6), 0, FRAME_W), y: clamp(snap(y, 1e-6), 0, FRAME_H) };
  estimate = null;
  hyperbolas = null;
  hitTimes = MICS.map(() => null);
  hitFlash = MICS.map(() => null);
  shotStartReal = performance.now();
  simTime = 0;
  running = true;
  rumble(140, 1.0, 0.7);
  updatePanel();
}

function clearSim() {
  shot = null; estimate = null; hyperbolas = null; running = false;
  hitTimes = MICS.map(() => null);
  hitFlash = MICS.map(() => null);
  updatePanel();
}

// advance the expanding wave; called every animation frame
function stepSim(now) {
  if (!running) return;
  simTime = Math.max(0, ((now - shotStartReal) / 1000) * TIME_SCALE);
  const radius = SPEED_OF_SOUND * simTime;

  let changed = false;
  MICS.forEach((m, i) => {
    if (hitTimes[i] !== null) return;
    const tHit = distM(shot.x, shot.y, m.x, m.y) / SPEED_OF_SOUND;
    if (simTime >= tHit) { hitTimes[i] = tHit; hitFlash[i] = now; changed = true; }
  });

  const allHit = hitTimes.every(t => t !== null);
  if (changed) {
    if (allHit && !estimate) {
      estimate = localize(hitTimes);          // <-- the localization (tdoa.js)
      if (SHOW_HYPERBOLAS) hyperbolas = computeHyperbolas(hitTimes);
      rumble(90, 0.0, 0.6);
    }
    updatePanel();
  }

  // stop once the wave has left the whole frame
  const farthest = Math.max(
    distM(shot.x, shot.y, 0, 0), distM(shot.x, shot.y, FRAME_W, 0),
    distM(shot.x, shot.y, 0, FRAME_H), distM(shot.x, shot.y, FRAME_W, FRAME_H));
  if (allHit && radius > farthest + 0.05) running = false;
}

// ---------------- TDOA curves (marching squares) ----------------
// For each mic i, every point where (distance to Mi) - (distance to M1)
// equals c * (t_i - t_1) lies on one hyperbola. The bullet is where they cross.
function computeHyperbolas(times) {
  const N = 220;
  const out = [];
  for (let i = 1; i < MICS.length; i++) {
    const target = SPEED_OF_SOUND * (times[i] - times[0]);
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
  if (hyperbolas) drawHyperbolas();
  if (running && shot) drawWave();
  drawFrame();
  drawMics(now);
  if (shot) drawShot();
  if (estimate) drawEstimate();
  if (padConnected || mouseInside || keyAiming) drawCrosshair();
  drawReadout();
}

function drawGrid() {
  const x0 = toPx(0), x1 = toPx(FRAME_W), y0 = toPy(0), y1 = toPy(FRAME_H);
  ctx.fillStyle = '#fbfcfe';
  ctx.fillRect(x0, y1, x1 - x0, y0 - y1);

  ctx.lineWidth = 1;
  const minor = 0.1, major = 0.5;
  for (let v = 0; v <= FRAME_W + 1e-9; v += minor) {
    const isMajor = Math.abs(v / major - Math.round(v / major)) < 1e-6;
    ctx.strokeStyle = isMajor ? COLOR.gridMajor : COLOR.grid;
    ctx.beginPath(); ctx.moveTo(toPx(v), y0); ctx.lineTo(toPx(v), y1); ctx.stroke();
  }
  for (let v = 0; v <= FRAME_H + 1e-9; v += minor) {
    const isMajor = Math.abs(v / major - Math.round(v / major)) < 1e-6;
    ctx.strokeStyle = isMajor ? COLOR.gridMajor : COLOR.grid;
    ctx.beginPath(); ctx.moveTo(x0, toPy(v)); ctx.lineTo(x1, toPy(v)); ctx.stroke();
  }

  // axis labels
  ctx.fillStyle = COLOR.axis;
  ctx.font = `${L.font * 0.8}px -apple-system, Helvetica, Arial, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (let v = 0; v <= FRAME_W + 1e-9; v += major) ctx.fillText(v.toFixed(1), toPx(v), y0 + L.micR + 6);
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (let v = 0; v <= FRAME_H + 1e-9; v += major) ctx.fillText(v.toFixed(1), x0 - L.micR - 8, toPy(v));

  ctx.font = `600 ${L.font * 0.85}px -apple-system, Helvetica, Arial, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.fillText('x (m)', (x0 + x1) / 2, y0 + L.micR + L.font * 1.4);
  ctx.save();
  ctx.translate(x0 - L.micR - L.font * 2.7, (y0 + y1) / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textBaseline = 'middle';
  ctx.fillText('y (m)', 0, 0);
  ctx.restore();
}

function drawFrame() {
  ctx.strokeStyle = COLOR.frame;
  ctx.lineWidth = Math.max(3, L.scale * 0.012);
  ctx.strokeRect(toPx(0), toPy(FRAME_H), FRAME_W * L.scale, FRAME_H * L.scale);
}

function drawHyperbolas() {
  ctx.save();
  ctx.setLineDash([L.font * 0.5, L.font * 0.35]);
  ctx.lineWidth = 2;
  ctx.globalAlpha = 0.75;
  hyperbolas.forEach(h => {
    ctx.strokeStyle = MIC_COLORS[h.mic];
    ctx.beginPath();
    h.segs.forEach(([p, q]) => { ctx.moveTo(toPx(p[0]), toPy(p[1])); ctx.lineTo(toPx(q[0]), toPy(q[1])); });
    ctx.stroke();
  });
  ctx.restore();
}

function drawWave() {
  const r = SPEED_OF_SOUND * simTime * L.scale;
  ctx.save();
  ctx.beginPath();
  ctx.rect(toPx(0), toPy(FRAME_H), FRAME_W * L.scale, FRAME_H * L.scale);
  ctx.clip();
  const cx = toPx(shot.x), cy = toPy(shot.y);
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(2,132,199,0.06)'; ctx.fill();
  ctx.strokeStyle = COLOR.wave; ctx.lineWidth = 3; ctx.stroke();
  ctx.restore();
}

function drawMics(now) {
  const R = L.micR;
  MICS.forEach((m, i) => {
    const x = toPx(m.x), y = toPy(m.y);
    const col = MIC_COLORS[i];

    // expanding ring right after the wave hits
    if (hitFlash[i] !== null) {
      const age = (now - hitFlash[i]) / 600;
      if (age < 1) {
        ctx.beginPath(); ctx.arc(x, y, R + age * R * 2.5, 0, Math.PI * 2);
        ctx.strokeStyle = col; ctx.globalAlpha = 1 - age; ctx.lineWidth = 3; ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }

    ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2);
    ctx.fillStyle = hitTimes[i] !== null ? col : '#ffffff';
    ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = col; ctx.stroke();

    // label sits inside the frame, pointing toward the center
    const dx = m.x < FRAME_W / 2 ? 1 : -1;
    const dy = m.y < FRAME_H / 2 - 1e-9 ? 1 : m.y > FRAME_H / 2 + 1e-9 ? -1 : 0;
    const lx = x + dx * R * 2.4, ly = y - dy * R * 2.0;
    ctx.font = `700 ${L.font}px -apple-system, Helvetica, Arial, sans-serif`;
    ctx.textAlign = dx > 0 ? 'left' : 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = col;
    ctx.fillText(m.label, lx - dx * R * 0.6, ly);
  });
}

function drawShot() {
  const x = toPx(shot.x), y = toPy(shot.y), R = Math.max(7, L.scale * 0.018);
  ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2);
  ctx.fillStyle = COLOR.shot; ctx.fill();
  ctx.lineWidth = 2.5; ctx.strokeStyle = '#ffffff'; ctx.stroke();
}

function drawEstimate() {
  const x = toPx(estimate.x), y = toPy(estimate.y), R = Math.max(14, L.scale * 0.04);
  ctx.strokeStyle = COLOR.est; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x - R * 1.5, y); ctx.lineTo(x - R * 0.6, y);
  ctx.moveTo(x + R * 0.6, y); ctx.lineTo(x + R * 1.5, y);
  ctx.moveTo(x, y - R * 1.5); ctx.lineTo(x, y - R * 0.6);
  ctx.moveTo(x, y + R * 0.6); ctx.lineTo(x, y + R * 1.5);
  ctx.stroke();
}

function drawCrosshair() {
  const x = toPx(crosshair.x), y = toPy(crosshair.y), R = Math.max(16, L.scale * 0.05);
  ctx.save();
  ctx.strokeStyle = COLOR.cross; ctx.lineWidth = 2;
  ctx.globalAlpha = 0.85;
  ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x - R * 1.6, y); ctx.lineTo(x - R * 0.35, y);
  ctx.moveTo(x + R * 0.35, y); ctx.lineTo(x + R * 1.6, y);
  ctx.moveTo(x, y - R * 1.6); ctx.lineTo(x, y - R * 0.35);
  ctx.moveTo(x, y + R * 0.35); ctx.lineTo(x, y + R * 1.6);
  ctx.stroke();
  ctx.beginPath(); ctx.arc(x, y, 2.5, 0, Math.PI * 2); ctx.fillStyle = COLOR.cross; ctx.fill();
  // coordinates next to the crosshair
  ctx.font = `600 ${L.font * 0.8}px "SF Mono", Menlo, Consolas, monospace`;
  ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
  const label = `(${crosshair.x.toFixed(2)}, ${crosshair.y.toFixed(2)})`;
  const tx = crosshair.x > FRAME_W * 0.75 ? x - R * 1.2 - ctx.measureText(label).width : x + R * 1.2;
  ctx.fillText(label, tx, y - R * 1.0);
  ctx.restore();
}

// wave time / radius, top-left of the plot
function drawReadout() {
  if (!shot) return;
  const text = `t = ${(simTime * 1000).toFixed(3)} ms    r = ${(SPEED_OF_SOUND * simTime).toFixed(3)} m`;
  ctx.font = `600 ${L.font * 0.85}px "SF Mono", Menlo, Consolas, monospace`;
  const w = ctx.measureText(text).width;
  const x = toPx(0) + L.font * 3.2, y = toPy(FRAME_H) + L.font * 0.8;
  ctx.fillStyle = 'rgba(255,255,255,0.97)';
  ctx.fillRect(x - 8, y - 4, w + 16, L.font * 1.4);
  ctx.fillStyle = COLOR.wave;
  ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillText(text, x, y);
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
    setVal('bullet-x', shot.x.toFixed(4) + ' m', 'shot');
    setVal('bullet-y', shot.y.toFixed(4) + ' m', 'shot');
  } else {
    setVal('bullet-x', DASH, 'waiting'); setVal('bullet-y', DASH, 'waiting');
  }

  MICS.forEach((m, i) => {
    if (hitTimes[i] !== null) setVal('t' + (i + 1), (hitTimes[i] * 1000).toFixed(4) + ' ms', 'hit');
    else setVal('t' + (i + 1), DASH, 'waiting');
  });

  for (let i = 1; i < MICS.length; i++) {
    if (hitTimes[i] !== null && hitTimes[0] !== null) {
      const us = (hitTimes[i] - hitTimes[0]) * 1e6;
      setVal('d' + (i + 1), (us >= 0 ? '+' : '') + us.toFixed(2) + ' µs', 'hit');
    } else setVal('d' + (i + 1), DASH, 'waiting');
  }

  if (estimate && shot) {
    setVal('est-x', estimate.x.toFixed(4) + ' m', 'estimated');
    setVal('est-y', estimate.y.toFixed(4) + ' m', 'estimated');
    const errMm = distM(shot.x, shot.y, estimate.x, estimate.y) * 1000;
    setVal('est-err', errMm.toFixed(3) + ' mm', 'estimated');
  } else {
    setVal('est-x', DASH, 'waiting'); setVal('est-y', DASH, 'waiting'); setVal('est-err', DASH, 'waiting');
  }
}

// ---------------- Xbox controller (Gamepad API) ----------------
function getPad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  for (const p of pads) if (p && p.connected) return p;
  return null;
}

function setPadStatus(on, name) {
  if (on === padConnected) return;
  padConnected = on;
  const pill = document.getElementById('pad-status');
  pill.className = 'pill ' + (on ? 'pill-on' : 'pill-off');
  document.getElementById('pad-status-text').textContent =
    on ? 'Controller connected' : 'Press A on the controller to connect';
}

function rumble(ms, strong, weak) {
  if (!RUMBLE) return;
  const pad = getPad();
  const act = pad && pad.vibrationActuator;
  if (act && act.playEffect) {
    act.playEffect('dual-rumble', { startDelay: 0, duration: ms, strongMagnitude: strong, weakMagnitude: weak })
      .catch(() => {});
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

  if (pressed(BTN.A) || pressed(BTN.RT)) fireAt(crosshair.x, crosshair.y);
  if (pressed(BTN.B)) clearSim();

  prevButtons = pad.buttons.map((_, i) => down(i));
}

function moveCrosshair(dx, dy) {
  crosshair.x = clamp(crosshair.x + dx, 0, FRAME_W);
  crosshair.y = clamp(crosshair.y + dy, 0, FRAME_H);
}

window.addEventListener('gamepadconnected', () => setPadStatus(true));
window.addEventListener('gamepaddisconnected', () => { if (!getPad()) setPadStatus(false); });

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
let keyAiming = false;
window.addEventListener('keydown', e => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
  if (e.repeat && (e.key === ' ' || e.key === 'Enter')) return;
  keys[e.key] = true;
  if (e.key.startsWith('Arrow')) keyAiming = true;
  if (e.key === ' ' || e.key === 'Enter') fireAt(crosshair.x, crosshair.y);
  if (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'c' || e.key === 'C') clearSim();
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
  } catch (err) {
    console.error(err); // log it, but never let one bad frame freeze the booth display
  }
  requestAnimationFrame(loop);
}

// show each mic's coordinates in the side panel (from the MICS list in tdoa.js)
const fmt = v => (Math.round(v * 100) / 100).toString();
MICS.forEach((m, i) => {
  const el = document.getElementById('m' + (i + 1) + '-pos');
  if (el) el.textContent = `(${fmt(m.x)}, ${fmt(m.y)})`;
});

resize();
updatePanel();
requestAnimationFrame(loop);
