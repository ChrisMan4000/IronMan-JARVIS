/* NEURAL CORE panel: with a graphics card the glitching wave of hud-wave.js with the activity in its centre, else a turning cloud
   of points in the shape of a brain that fires faster while Jarvis works. The phone's old brain (hud-phone.js, without WebGL)
   uses the same helpers. */
/* exported drawNeural, nearestEdges, turnPoint, activityTarget, firesPulse, edgeGlow, nodeFlicker, neuralScale */
/** @typedef {{points: number[][], edges: number[][]}} PointCloud  points as [x, y, z], edges as pairs of point numbers
 *  @typedef {{last: number, rot: number, pulse: number, flick: number, sig: number}} BrainPose  time of the last frame, the turn and
 *           the phases of lines, points and signals */
const CLOUD_POINTS = 220;
const INNER_CORE_START = 180; // the points from here on are the core inside the shell

let coreActivity = 0; // percent, follows the sound and the state slowly

/** Joins every point with its `count` nearest neighbours; returns each pair [i, j] once.
 *  @param {number[][]} points  @param {number} count  @returns {number[][]} */
function nearestEdges(points, count) {
  const edges = [];
  const seen = new Set();
  points.forEach(([x, y, z], i) => {
    const byDistance = points
      .map(([x2, y2, z2], j) => [j, (x2 - x) ** 2 + (y2 - y) ** 2 + (z2 - z) ** 2])
      .filter(([j]) => j !== i)
      .sort((a, b) => a[1] - b[1]);
    for (const [j] of byDistance.slice(0, count)) {
      const key = Math.min(i, j) + '_' + Math.max(i, j);
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push([i, j]);
    }
  });
  return edges;
}

/** The same cloud with every start: hud-boot.js lets these points fly together.  @returns {PointCloud} */
function brainCloud() {
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const points = [];
  for (let i = 0; i < CLOUD_POINTS; i++) {
    const inner = i >= INNER_CORE_START;
    const polar = Math.acos(2 * random() - 1);
    const around = random() * PI * 2;
    const radius = inner ? 0.35 + 0.35 * random() : 0.9 + 0.2 * random();
    const x = Math.sin(polar) * Math.cos(around) * radius * 0.85;
    const y = Math.cos(polar) * radius * 0.7;
    const z = Math.sin(polar) * Math.sin(around) * radius;
    points.push([x + (x > 0 ? 0.07 : -0.07), y < 0 ? y * 0.6 : y, z]); // two halves, flat below
  }
  return { points, edges: nearestEdges(points, 3) };
}

/** Turns a point around the upright axis, tilts it a little and returns [x, y, depth, size] with y up.
 *  @param {number[]} point  @param {number} rotation  @param {number} [minDepth]  @returns {number[]} */
function turnPoint([x, y, z], rotation, minDepth = -Infinity) {
  const TILT = 0.3;
  const x1 = x * Math.cos(rotation) + z * Math.sin(rotation);
  const z1 = -x * Math.sin(rotation) + z * Math.cos(rotation);
  const y2 = y * Math.cos(TILT) - z1 * Math.sin(TILT);
  const z2 = y * Math.sin(TILT) + z1 * Math.cos(TILT);
  const size = 1 / (1 + Math.max(minDepth, z2) * 0.3);
  return [x1 * size, y2 * size, z2, size];
}

/** @param {number} t  @param {number} soundLevel  @returns {number} how busy the points are, 0..1 */
const activityTarget = (t, soundLevel) =>
  Math.min(1, Math.max(soundLevel, voiceState === 'thinking' ? 0.6 + 0.2 * Math.sin(t / 200) : 0.08));

/** Every third connection carries a light, more with more activity.  @param {number} index  @param {number} activity */
const firesPulse = (index, activity) => index % 3 === 0 || (index % 3 === 1 && activity > 0.3) || activity > 0.6;

/** How bright a line is: nearer ones more, and with activity they pulse.
 *  @param {number} nearness  @param {number} phase  @param {number} index  @param {number} activity */
function edgeGlow(nearness, phase, index, activity) {
  const pulse = 0.5 + 0.5 * Math.sin(phase + index * 1.7);
  return Math.min(1, (0.12 + 0.35 * pulse * activity * 1.4 + 0.2 * (nearness - 0.7)) * (0.5 + nearness * 0.5));
}

/** @param {number} phase  @param {number} index  @returns {number} 0..1 */
const nodeFlicker = (phase, index) => 0.5 + 0.5 * Math.sin(phase + index * 2.1);

/** The size of the cloud in its panel.  @param {Panel} p */
const neuralScale = (p) => Math.min(p.h * 0.36, p.w * 0.44);

const NEURAL_ALPHA = 0.55;

/** @param {number} t  @param {number} activity  @returns {BrainPose} */
function moveBrainPose(t, activity) {
  const pose = JarvisHud.bootHandOver.neuralPose || { last: t, rot: 0, pulse: 0, flick: 0, sig: 0 };
  JarvisHud.bootHandOver.neuralPose = pose;
  const step = (Math.min(100, t - pose.last) / 1000) * (0.5 + activity * 5);
  pose.last = t;
  pose.rot += step * 0.5;
  pose.pulse += step * 3;
  pose.flick += step * 4;
  pose.sig += step * 0.9;
  return pose;
}

/** @param {Frame} f  @param {number[]} edge  @param {number} index  @param {number[][]} points  the turned points
 *  @param {BrainPose} pose  @param {number} activity */
function drawNeuralEdge(f, [from, to], index, points, pose, activity) {
  const a = points[from];
  const b = points[to];
  const nearness = (a[3] + b[3]) / 2;
  g.strokeStyle = f.color;
  g.lineWidth = (0.8 + 0.8 * nearness) * u;
  g.globalAlpha = NEURAL_ALPHA * edgeGlow(nearness, pose.pulse, index, activity);
  line(a[0], a[1], b[0], b[1]);
  if (!firesPulse(index, activity)) return;
  const part = (pose.sig + index * 0.37) % 1;
  g.globalAlpha = NEURAL_ALPHA * 0.9;
  g.fillStyle = index % 7 === 0 ? COLOR.orange : '#ffffff';
  dot(a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part, (1.6 + 1.2 * nearness) * u);
}

/** @param {Frame} f  @param {number[]} point  @param {number} index  @param {BrainPose} pose  @param {number} activity */
function drawNeuralNode(f, [x, y, , size], index, pose, activity) {
  const flicker = nodeFlicker(pose.flick, index);
  const radius = (1.4 + 2.2 * size * size) * u * (1 + 0.6 * flicker * activity);
  g.globalAlpha = NEURAL_ALPHA * Math.min(1, 0.45 + 0.5 * size * flicker + 0.2);
  g.fillStyle = index % 9 === 0 ? COLOR.orange : f.color;
  dot(x, y, radius);
  if (flicker <= 0.9) return;
  g.globalAlpha = NEURAL_ALPHA * 0.25;
  dot(x, y, radius * 3);
}

/* ---------- the wave ---------- */
const MAX_WAVE_LOSSES = 5; // a restarted graphics driver drops the picture
const PERCENT_MS = 700; // the number changes at most this often, so that it can be read
const wave = { losses: 0, percent: 0, percentTime: -Infinity, color: [60, 190, 235] }; // colour of the state, glides

/** The wave, made with the first call; null = not possible here, then the brain cloud is drawn.  @returns {?RunningWave} */
function ensureNeuralWave() {
  const { bootHandOver } = JarvisHud;
  if (!hw.gpu || !window.JarvisWave || /[?&]nowave/.test(location.search)) return null;
  if (bootHandOver.neuralWave !== undefined) return bootHandOver.neuralWave;
  const canvas = document.createElement('canvas'); // never in the page: the HUD copies it into its own canvas
  bootHandOver.neuralWave = window.JarvisWave(canvas);
  canvas.addEventListener('webglcontextlost', () => {
    bootHandOver.neuralWave = ++wave.losses < MAX_WAVE_LOSSES ? undefined : null;
  });
  return bootHandOver.neuralWave;
}

/** The inner area of the panel; hud-boot.js (neuralInside) shows the wave at the same place.  @param {Panel} p  @returns {Rect} */
const waveArea = (p) => ({ x: p.x + 10 * u, y: p.y + 42 * u, w: p.w - 20 * u, h: p.h - 68 * u });

/** Two crosses that start as one in the middle and run to both ends of the wave.
 *  @param {Rect} area  @param {WaveStage} stage */
function drawCrosshairs({ x, y, w, h }, stage) {
  const arm = 6 * u;
  const middle = y + h * 0.49;
  g.lineWidth = u;
  g.globalAlpha = 0.9 * stage.cross;
  for (const end of [-0.26, 0.25]) {
    const at = x + w * (0.5 + end * stage.crossOut);
    line(at - arm, middle, at + arm, middle);
    line(at, middle - arm * 1.3, at, middle + arm * 1.3);
  }
}

/** Scales at both sides, state and activity bar. After the crush the texts type themselves in.
 *  @param {Frame} f  @param {Rect} area  @param {WaveStage} stage */
function drawWaveLabels(f, { x, y, w, h }, stage) {
  const color = stage.fresh > 0.02 ? 'rgb(226,255,120)' : f.color;
  /** @param {string} text  @param {number} left  @param {number} top  @param {number} size  @param {number} alpha
   *  @param {CanvasTextAlign} [align]  @param {(size: number) => string} [fontOf] */
  const label = (text, left, top, size, alpha, align, fontOf) => {
    g.globalAlpha = alpha * stage.label;
    drawText(text.slice(0, Math.ceil(text.length * stage.typed)), x + w * left, y + h * top, size * u, color, align, fontOf);
  };
  g.strokeStyle = color;
  drawCrosshairs({ x, y, w, h }, stage);
  ['10.00', '20.00', '30.00', '40.00'].forEach((text, i) => {
    label(text, 0.135, 0.34 + i * 0.1, 10, 0.55);
    label(text, 0.865, 0.34 + i * 0.1, 10, 0.55, 'right');
  });
  label(STATE_LABEL[voiceState], 0.03, 0.24, 13, 0.9);
  label('LIVE', 0.97, 0.24, 13, 0.9, 'right');
  const barX = x + w * 0.27;
  const barY = y + h * 0.93;
  g.fillStyle = f.color;
  g.globalAlpha = 0.3;
  g.fillRect(barX, barY, w * 0.46, 1.5 * u);
  g.globalAlpha = 0.9;
  g.fillRect(barX, barY - 0.5 * u, w * 0.46 * wave.percent / 100, 2.5 * u);
  g.globalAlpha = 1;
}

/** @param {Frame} f  @param {Panel} p  @param {RunningWave} view */
function drawNeuralWave(f, p, view) {
  const area = waveArea(p);
  const scale = devicePixelRatio || 1;
  if (f.t - wave.percentTime > PERCENT_MS) {
    wave.percent = Math.round(coreActivity);
    wave.percentTime = f.t;
  }
  const target = f.color.match(/\d+/g).map(Number);
  wave.color = wave.color.map((part, i) => part + (target[i] - part) * 0.12);
  view.draw({
    t: f.t,
    width: Math.max(1, Math.round(area.w * scale)),
    height: Math.max(1, Math.round(area.h * scale)),
    activity: coreActivity / 100,
    color: wave.color.map((part) => part / 255),
    text: wave.percent + '%',
  });
  g.save();
  g.globalCompositeOperation = 'lighter';
  g.globalAlpha = 1;
  g.drawImage(view.canvas, area.x, area.y, area.w, area.h);
  g.restore();
  drawWaveLabels(f, area, view.stage());
  drawText('ACTIVITY', p.x + p.w / 2, p.y + p.h * 0.94, 13 * u, f.dim, 'center');
}

/** @param {Frame} f  @param {Panel} p */
function drawNeural(f, p) {
  coreActivity += (activityTarget(f.t, f.soundLevel) * 100 - coreActivity) * 0.1;
  drawBox(p.x, p.y, p.w, p.h, 'NEURAL CORE');
  const view = ensureNeuralWave();
  if (view) drawNeuralWave(f, p, view);
  else drawNeuralCloud(f, p);
}

/* ---------- the brain cloud ---------- */
/** @param {Frame} f  @param {Panel} p */
function drawNeuralCloud(f, p) {
  const { t, rgb, soundLevel } = f;
  const cx = p.x + p.w / 2;
  const cy = p.y + p.h * 0.5;
  const cloud = JarvisHud.bootHandOver.neuralCloud || brainCloud();
  JarvisHud.bootHandOver.neuralCloud = cloud;
  const activity = coreActivity / 100;
  const pose = moveBrainPose(t, activity);
  const scale = neuralScale(p) * (1 + 0.05 * f.core.inhale + soundLevel * 0.08);
  const points = cloud.points.map((point) => {
    const [x, y, depth, size] = turnPoint(point, pose.rot);
    return [cx + x * scale, cy - y * scale, depth, size];
  });
  g.save();
  g.globalCompositeOperation = 'lighter';
  g.shadowBlur = 0;
  const glow = g.createRadialGradient(cx, cy, 0, cx, cy, scale * 1.3);
  glow.addColorStop(0, 'rgba(' + rgb + ',' + (0.05 + activity * 0.12) + ')');
  glow.addColorStop(1, 'rgba(' + rgb + ',0)');
  g.fillStyle = glow;
  dot(cx, cy, scale * 1.3);
  cloud.edges.forEach((edge, i) => drawNeuralEdge(f, edge, i, points, pose, activity));
  points.forEach((point, i) => drawNeuralNode(f, point, i, pose, activity));
  g.restore();
  g.globalAlpha = 1;
  g.shadowColor = f.color;
  g.shadowBlur = 10 * u;
  const percent = String(Math.round(coreActivity)).padStart(2, '0') + '%';
  drawText(percent, cx, cy + 16 * u, Math.min(64 * u, p.w / 4), 'rgba(235,245,255,0.85)', 'center');
  g.shadowBlur = 0;
  drawText('ACTIVITY', cx, p.y + p.h * 0.94, 13 * u, f.dim, 'center');
}
