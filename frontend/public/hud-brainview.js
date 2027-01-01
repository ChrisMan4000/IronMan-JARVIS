/* The centre of the HUD: the WebGL brain (hud-brain.js), the breathing that all core drawings share, the graph wings left and
   right of it, and the title. Without WebGL hud-ring.js draws the old ring instead of the brain. */
/* exported ensureBrain, placeBrain, brainLosses, updateBreath, drawWings, drawTitle, drawBaseline */
const MAX_BRAIN_LOSSES = 5; // a phone in the background or a restarted graphics driver drops the picture; then the old drawing stays
let brainLosses = 0;
let brainPlace = '';

function brainDetail() {
  if (document.documentElement.classList.contains('phn')) return 0.5;
  return { LOW: 0.5, MED: 0.75, HIGH: 1 }[window.HUDS.brain] || 1; // a file edited by hand may hold any word
}

/** The brain, made with the first call; null or undefined = no WebGL, then the old drawing is used.
 *  @param {number} frameRateLimit */
function ensureBrain(frameRateLimit) {
  const { bootHandOver } = JarvisHud;
  if (bootHandOver.webglBrain !== undefined) return bootHandOver.webglBrain;
  if (!window.JarvisBrain || /[?&]nobrain/.test(location.search)) return undefined;
  const canvas = document.createElement('canvas');
  canvas.id = 'brainCv';
  canvas.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;mix-blend-mode:screen;z-index:1';
  document.body.appendChild(canvas);
  bootHandOver.webglBrain = window.JarvisBrain(canvas, { detail: brainDetail(), fps: frameRateLimit }) || null;
  brainPlace = '';
  if (!bootHandOver.webglBrain) {
    canvas.remove();
  } else {
    canvas.addEventListener('webglcontextlost', () => {
      canvas.remove();
      bootHandOver.webglBrain = ++brainLosses < MAX_BRAIN_LOSSES ? undefined : null;
    });
  }
  return bootHandOver.webglBrain;
}

/** @param {RunningBrain} brain  @param {number} centerX  @param {number} centerY  @param {number} size  @param {Sound} sound */
function placeBrain(brain, centerX, centerY, size, { soundLevel, frameRateLimit }) {
  const left = Math.trunc(centerX - size / 2);
  const top = Math.trunc(centerY - size / 2);
  const place = [left, top, size].join(',');
  if (brainPlace !== place) {
    brainPlace = place;
    Object.assign(brain.canvas.style, { left: left + 'px', top: top + 'px', width: size + 'px', height: size + 'px' });
  }
  brain.setState(voiceState);
  brain.setLevel(Math.min(1, soundLevel * 1.6));
  brain.setFps(frameRateLimit);
}

/* ---------- breathing: faster while he listens, thinks or speaks ---------- */
/** @type {{phase: number, rate: number, last: ?number}} */
const breath = { phase: 0, rate: 1, last: null };
const BREATH_RATE = { thinking: 5, speaking: 2.4, listening: 1.7, idle: 0.9 };

/** Moves the breath on and returns what the core drawings need.
 *  @param {number} t  @param {number} coreR  @param {number} soundLevel */
function updateBreath(t, coreR, soundLevel) {
  const seconds = Math.min(100, t - (breath.last ?? t)) / 1000;
  breath.last = t;
  breath.rate += (BREATH_RATE[voiceState] + soundLevel * 2 - breath.rate) * 0.04;
  breath.phase += seconds * breath.rate * 2;
  const inhale = 0.5 + 0.5 * Math.sin(breath.phase);
  const radius = coreR * (1 + 0.05 * inhale + soundLevel * 0.06);
  const speed = 0.6 + breath.rate * 0.4;
  return { inhale, radius, speed, ringR: radius * JarvisRing.outer, rotation: (t / 6000) * speed };
}

/* ---------- wings ---------- */
/** Baseline with traveling pulses.
 *  @param {Frame} f  @param {Wings} wings */
function drawBaseline(f, wings) {
  const { t, cy, color, core } = f;
  const { xl, xr, gl, gr2 } = wings;
  if (f.compact) return;
  g.globalAlpha = 0.25;
  g.strokeStyle = color;
  g.lineWidth = u;
  line(xl, cy, gl, cy);
  line(gr2, cy, xr, cy);
  g.globalAlpha = 0.9;
  g.fillStyle = color;
  for (let k = 0; k < 4; k++) {
    const part = (t / (2500 / core.speed) + k / 4) % 1;
    dot(xl + (gl - xl) * part, cy, 3 * u);
    dot(xr - (xr - gr2) * part, cy, 3 * u);
  }
  g.globalAlpha = 1;
}

/** @typedef {(index: number, count: number) => number} LevelAt  height of a column, 0..1 */
/** Columns whose height is levelAt(i, count).
 *  @param {number} x  @param {number} y  @param {number} width  @param {number} height  @param {LevelAt} levelAt
 *  @param {string} color */
function drawHistogram(x, y, width, height, levelAt, color) {
  const count = Math.floor(width / (5 * u));
  g.fillStyle = color;
  for (let i = 0; i < count; i++) {
    const level = clamp01(levelAt(i, count));
    g.globalAlpha = 0.3 + 0.65 * level;
    g.fillRect(x + i * 5 * u, y + height - level * height, 3.5 * u, Math.max(1, level * height));
  }
  g.globalAlpha = 1;
}

/** The newest values of a chart row, right-aligned.
 *  @param {number[]} values  @param {number} max  @returns {LevelAt} */
const newestOf = (values, max) => (i, count) => {
  const index = values.length - count + i;
  return index >= 0 ? values[index] / max : 0;
};

/** @param {Frame} f */
function diagnosticRows(f) {
  const gpu = hw.gpu;
  /** @param {number} value  @param {string} unit */
  const orNone = (value, unit) => (gpu ? value.toFixed(0) + unit : '--');
  const { cpuLoad, gpuLoad, gpuPower, gpuTemp } = chartHistory;
  /** @param {number} i */
  const synapse = (i) => {
    const wave = Math.sin(i * 0.9 + 3.4 + (f.t / 580) * f.core.speed) * Math.sin(i * 0.37 + 2 + f.t / 1100);
    return (0.5 + 0.5 * wave) * (0.35 + f.soundLevel * 1.4);
  };
  /** @typedef {[label: string, levelAt: LevelAt, color: string, valueText: string]} GraphRow */
  /** @type {GraphRow[]} */
  const gpuRows = [
    ['GPU LOAD %', newestOf(gpuLoad, 100), COLOR.orange, orNone(gpu && gpu.load, '%')],
    ['GPU POWER W', newestOf(gpuPower, 575), COLOR.orange, orNone(gpu && gpu.power, ' W')],
    ['GPU TEMP C', newestOf(gpuTemp, 100), COLOR.orange, orNone(gpu && gpu.temp, ' C')],
  ];
  const maxLatency = Math.max(50, ...chartHistory.latency);
  /** @type {GraphRow[]} */
  const rows = [
    ['CPU LOAD %', newestOf(cpuLoad, 100), COLOR.blue, (hw.cpu_load || 0).toFixed(0) + '%'],
    ...(noGpu ? [] : gpuRows),
    ['LINK LATENCY', newestOf(chartHistory.latency, maxLatency), COLOR.green, latency + ' ms'],
    ['SYNAPSE (SIM)', synapse, f.color, ''],
  ];
  return rows;
}

/** @param {Frame} f  @param {Wings} wings */
function drawDiagnosticsWing(f, { x0, y0, wl, rh }) {
  const breathing = (breath.rate / PI).toFixed(2);
  drawText('CORE DIAGNOSTICS // BREATH ' + breathing + ' Hz', x0, y0 - 16 * u, 17 * u, f.color, 'left', JarvisHud.titleFont);
  diagnosticRows(f).forEach(([label, levelAt, color, valueText], k) => {
    const y = y0 + k * rh;
    drawText(label, x0, y + 12 * u, 11 * u, f.dim);
    drawText(valueText, x0 + wl, y + 12 * u, 12 * u, color, 'right');
    drawHistogram(x0, y + 18 * u, wl, rh - 28 * u, levelAt, color);
    g.globalAlpha = 0.3;
    g.strokeStyle = color;
    g.lineWidth = u;
    line(x0, y + rh - 5 * u, x0 + wl, y + rh - 5 * u);
    g.globalAlpha = 1;
  });
}

function fanRows() {
  const rows = (hw.fans || [])
    .filter((fan) => /^(CPU|Pump|System)/i.test(fan.name) || fan.rpm > 0)
    .map((fan) => ({ name: fan.name.toUpperCase(), value: fan.rpm, max: 4000, unit: ' RPM' }));
  if (hw.gpu && hw.gpu.fan != null) {
    rows.splice(Math.min(2, rows.length), 0, { name: 'GPU FAN', value: hw.gpu.fan, max: 100, unit: ' %' });
  }
  return rows.slice(0, 6);
}

/** @param {Frame} f  @param {Wings} wings */
function drawFanWing(f, { x1, y0, wr, rh }) {
  drawText('FAN SPEEDS // LIVE', x1, y0 - 16 * u, 17 * u, f.color, 'left', JarvisHud.titleFont);
  if (hw.fans === null) {
    drawText('LIBREHARDWAREMONITOR OFFLINE', x1 + wr, y0 - 16 * u, 11 * u, COLOR.orange, 'right');
  }
  fanRows().forEach(({ name, value, max, unit }, k) => {
    const y = y0 + k * rh;
    const color = /GPU/.test(name) ? COLOR.orange : COLOR.blue;
    drawText(name, x1, y + 12 * u, 11 * u, f.dim);
    drawText(Math.round(value) + unit, x1 + wr, y + 12 * u, 12 * u, color, 'right');
    g.fillStyle = color;
    g.globalAlpha = 0.1;
    g.fillRect(x1, y + 20 * u, wr, 10 * u);
    g.globalAlpha = 0.55;
    g.fillRect(x1, y + 20 * u, wr * Math.min(1, value / max), 10 * u);
    g.globalAlpha = 1;
  });
}

/** @param {Frame} f  @param {Wings} wings */
function drawWings(f, wings) {
  if (f.compact) return;
  if (wings.wl > 200 * u) drawDiagnosticsWing(f, wings);
  if (wings.wr > 200 * u) drawFanWing(f, wings);
}

/* ---------- title ---------- */
/** Just A Really Very Intelligent System, with bold first letters.
 *  @param {number} cx  @param {number} y  @param {CanvasRenderingContext2D} [context] */
function drawTitleMeaning(cx, y, context = g) {
  const size = 9 * u;
  const words = ['Just', 'A', 'Really', 'Very', 'Intelligent', 'System'];
  /** @type {[string, string][]} weight and text */
  const parts = words.flatMap((word, i) => [
    ['bold ', word[0]],
    ['', word.slice(1) + (i < words.length - 1 ? ' ' : '')],
  ]);
  const widthOf = (/** @type {[string, string]} */ [weight, text]) => {
    context.font = JarvisHud.textFont(size, weight);
    return context.measureText(text).width;
  };
  let x = cx - parts.reduce((sum, part) => sum + widthOf(part), 0) / 2;
  context.textAlign = 'left';
  context.fillStyle = 'rgba(255,154,61,.85)';
  for (const part of parts) {
    const width = widthOf(part); // also sets the font
    context.fillText(part[1], x, y);
    x += width;
  }
}

/** @param {Frame} f */
function drawTitle(f) {
  const { cx } = f;
  const title = 'J   .   A   .   R   .   V   .   I   .   S   .';
  const y = f.H * 0.04;
  const now = Date.now();
  g.font = JarvisHud.titleFont(36 * u);
  const width = g.measureText(title).width;
  g.shadowColor = COLOR.orange;
  g.shadowBlur = (14 + 5 * Math.sin(now / 600)) * u;
  drawText(title, cx, y, 36 * u, COLOR.orange, 'center', JarvisHud.titleFont);
  // a light that runs over the letters every 3.5 s
  const shineX = cx - width / 2 - width * 0.3 + ((now % 3500) / 3500) * width * 1.6;
  const shine = g.createLinearGradient(shineX - width * 0.12, 0, shineX + width * 0.12, 0);
  shine.addColorStop(0, 'rgba(255,255,255,0)');
  shine.addColorStop(0.5, 'rgba(255,255,255,0.95)');
  shine.addColorStop(1, 'rgba(255,255,255,0)');
  g.shadowColor = '#ffffff';
  g.shadowBlur = 10 * u;
  drawText(title, cx, y, 36 * u, shine, 'center', JarvisHud.titleFont);
  g.shadowBlur = 0;
  drawTitleMeaning(cx, y + 47 * u);
  drawText(HUD_CREDIT, cx, y + 59 * u, 9 * u, 'rgba(180,230,255,.6)', 'center');
  const status = voiceOn ? STATE_LABEL[voiceState] : 'STANDBY - CLICK THE RING TO ACTIVATE';
  drawText(status, cx, y + 32 * u, 16 * u, f.dim, 'center');
  const { heading } = JarvisRing.compass;
  const degrees = (-f.core.rotation * 180) / PI;
  const direction = Math.floor(((degrees % 360) + 360) % 360);
  drawText('HDG ' + String(direction).padStart(3, '0'), cx, f.cy - f.core.ringR - heading.beside * u, heading.size * u, f.color, 'center');
}
