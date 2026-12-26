/* The core ring in the middle, drawn only when there is no WebGL for the brain (hud-brain.js). Its sizes: hud-ring-shape.js. */
/* exported drawRingBackground, drawRing */

/** The point at this angle and radius around the core.
 *  @param {Frame} f  @param {number} radius  @param {number} angle  @returns {[number, number]} */
const ringPoint = (f, radius, angle) => [f.cx + Math.cos(angle) * radius, f.cy + Math.sin(angle) * radius];

/** @param {Frame} f  @param {number} radius  @param {number} from  @param {number} to  @param {number} width
 *  @param {string} [color]  @param {number} [alpha] */
function ringArc(f, radius, from, to, width, color = f.color, alpha = 1) {
  g.globalAlpha = alpha;
  g.strokeStyle = color;
  g.lineWidth = width * u;
  arc(f.cx, f.cy, radius, from, to);
}

/** @param {Frame} f  @param {number} radius  @param {number} width  @param {string} [color]  @param {number} [alpha] */
const fullRing = (f, radius, width, color, alpha) => ringArc(f, radius, 0, PI * 2, width, color, alpha);

/** @param {Frame} f  @param {number} radius  @param {number} start  @param {number} length  @param {number} width  @param {number} [alpha] */
function threeArcs(f, radius, start, length, width, alpha) {
  for (const angle of JarvisRing.thirds) ringArc(f, radius, start + angle, start + angle + length, width, f.color, alpha);
}

/** Marks from `radius` outwards; every majorEvery-th one is majorLength long.
 *  @param {Frame} f  @param {number} radius  @param {Ticks} ticks  @param {number} start  @param {{width?: number, alpha?: number}} style */
function ringTicks(f, radius, { count, length, majorEvery, majorLength = 0 }, start, { width = 1, alpha = 1 }) {
  g.globalAlpha = alpha;
  g.strokeStyle = f.color;
  g.lineWidth = width * u;
  for (let i = 0; i < count; i++) {
    const angle = start + (i * PI * 2) / count;
    const major = majorEvery && i % majorEvery === 0;
    line(...ringPoint(f, radius, angle), ...ringPoint(f, radius + (major ? majorLength : length) * u, angle));
  }
}

/** Draws at a point of the ring with "up" pointing outwards.
 *  @param {Frame} f  @param {number} radius  @param {number} angle  @param {() => void} draw */
function atRing(f, radius, angle, draw) {
  g.save();
  g.translate(...ringPoint(f, radius, angle));
  g.rotate(angle + PI / 2);
  draw();
  g.restore();
}

/** @param {number[][]} points  in units u */
function fillShape(points) {
  tracePath(g, points.map(([x, y]) => [x * u, y * u]));
  g.fill();
}

/** Dark disc and polar grid.  @param {Frame} f */
function drawRingBackground(f) {
  const { radius, ringR } = f.core;
  const { disc, grid } = JarvisRing;
  g.fillStyle = disc.color;
  dot(f.cx, f.cy, ringR + disc.beside * u);
  for (let i = 1; i <= grid.circles; i++) fullRing(f, radius * i * grid.step, 1, f.color, 0.1);
  g.globalAlpha = 0.07;
  g.strokeStyle = f.color;
  g.lineWidth = u;
  for (let i = 0; i < grid.rays; i++) {
    const angle = (i * PI * 2) / grid.rays;
    line(...ringPoint(f, radius * grid.from, angle), ...ringPoint(f, ringR, angle));
  }
}

/** @param {Frame} f */
function drawCompass(f) {
  const { ringR, rotation } = f.core;
  const { secondRing, ticks, marks, labels, letters, degrees, pointer } = JarvisRing.compass;
  g.shadowColor = f.color;
  g.shadowBlur = 8 * u;
  fullRing(f, ringR, 1.5);
  fullRing(f, ringR + secondRing.beside * u, 1.5);
  ringTicks(f, ringR, ticks, rotation, { width: 1.5 });
  ringTicks(f, ringR, marks, rotation, { width: 2 });
  g.shadowBlur = 0;
  g.globalAlpha = 1;
  for (const { text, angle, isLetter } of labels) {
    const { beside, size, baseline } = isLetter ? letters : degrees;
    const color = isLetter ? f.color : f.dim;
    atRing(f, ringR + beside * u, rotation + angle, () => drawText(text, 0, baseline * u, size * u, color, 'center'));
  }
  g.fillStyle = f.color;
  tracePath(g, pointer.map(([x, height]) => [f.cx + x * u, f.cy - ringR - height * u]));
  g.fill();
}

/** @param {Frame} f */
function drawBezel(f) {
  const { ringR, rotation, speed } = f.core;
  const { beside, count, segmentLength, width, color, alpha, innerRing, arcLength } = JarvisRing.bezel;
  const radius = ringR + beside * u;
  const innerRadius = ringR + innerRing.beside * u;
  for (let i = 0; i < count; i++) {
    const start = -rotation * 1.5 + (i * PI * 2) / count;
    ringArc(f, radius, start, start + segmentLength(i), width, color, alpha);
  }
  fullRing(f, innerRadius, 1, f.color, 0.5);
  ringTicks(f, innerRadius, innerRing.ticks, -rotation * 2, { alpha: 0.45 });
  g.shadowColor = f.color;
  g.shadowBlur = 10 * u;
  threeArcs(f, radius, (f.t / 1200) * speed, arcLength, width, 0.95);
  g.shadowBlur = 0;
}

/** @param {boolean} orangeSide  @param {number} value  @param {boolean} accent */
function barFieldColor(orangeSide, value, accent) {
  if (orangeSide) {
    if (value > 0.9) return '#ff4d4d';
    return accent ? '#ffd24a' : COLOR.orange;
  }
  if (value > 0.9) return COLOR.green;
  return accent ? '#e8ff5a' : COLOR.blue;
}

/** Four-track bar field from the telemetry: blue right, orange left.
 *  @param {Frame} f */
function drawBarField(f) {
  const { t } = f;
  const { radius, speed } = f.core;
  const { rows, first, step, count, base, height, dash, width, angle: angleOf } = JarvisRing.levels;
  g.setLineDash(dash.map((length) => length * u));
  g.globalAlpha = 1;
  for (let side = 0; side < 2; side++) {
    for (let track = 0; track < rows; track++) {
      const inner = radius * (first + track * step);
      g.lineWidth = width(track) * u;
      for (let i = 0; i < count; i++) {
        const angle = angleOf(i, side);
        const ripple = Math.sin(i * 1.3 + t / 1300) * 2;
        let value = 0.5 + 0.5 * Math.sin(i * 0.5 + track * 1.3 + side * 2 + (t / 700) * speed + ripple);
        const metric = metricLevel(i + track * 5 + side * 9);
        if (metric !== null) value = value * 0.4 + metric * 0.6;
        if (hw.gpu) value = value * 0.65 + clamp01(hw.gpu.load / 100) * 0.35;
        value = clamp01(value * (0.8 + f.soundLevel));
        g.strokeStyle = barFieldColor(side === 1, value, (i + track) % 11 === 0);
        const outer = inner + radius * base + value * radius * height;
        line(...ringPoint(f, inner, angle), ...ringPoint(f, outer, angle));
      }
    }
  }
  g.setLineDash([]);
}

/** GPU / VRAM / CPU dials at the bottom.
 *  @param {Frame} f */
function drawDials(f) {
  const { at, apart, radius, width, dot: dotRadius, labelY, valueY, size } = JarvisRing.dials;
  const gpu = hw.gpu;
  /** @typedef {[string, number, string]} Dial  label, value 0..1, colour */
  /** @type {Dial} */
  const cpuDial = ['CPU', (hw.cpu_load || 0) / 100, COLOR.blue];
  /** @type {Dial[]} */
  const gpuDials = [
    ['GPU', gpu ? gpu.load / 100 : 0, COLOR.orange],
    ['VRAM', gpu ? gpu.mem_used / gpu.mem_total : 0, COLOR.orange],
  ];
  const dials = noGpu ? [cpuDial] : [...gpuDials, cpuDial];
  dials.forEach(([label, value, color], k) => {
    const [x, y] = ringPoint(f, f.core.radius * at, PI / 2 + (k - (dials.length - 1) / 2) * apart);
    g.shadowColor = color;
    g.shadowBlur = 8 * u;
    g.strokeStyle = color;
    g.lineWidth = width * u;
    g.globalAlpha = 0.25;
    circle(x, y, radius * u);
    g.globalAlpha = 1;
    arc(x, y, radius * u, -PI / 2, -PI / 2 + PI * 2 * clamp01(value));
    g.fillStyle = color;
    g.globalAlpha = 0.6 + 0.4 * Math.sin(f.t / 300 + k);
    dot(x, y, dotRadius * u);
    g.globalAlpha = 1;
    g.shadowBlur = 0;
    drawText(label, x, y + labelY * u, size * u, color, 'center');
    drawText(Math.round(value * 100) + '%', x, y + valueY * u, size * u, f.dim, 'center');
  });
}

/** @param {Frame} f */
function drawChevrons(f) {
  const { at, count, apart, shape } = JarvisRing.chevrons;
  g.fillStyle = f.color;
  for (let k = 0; k < count; k++) {
    const radius = f.core.radius * (at + 0.04 * Math.sin(breath.phase + k));
    g.globalAlpha = 0.5 + 0.5 * Math.sin(breath.phase * 2 - k);
    atRing(f, radius, -PI / 2 + (k - 1) * apart, () => fillShape(shape));
  }
  g.globalAlpha = 1;
}

/** @param {Frame} f */
function drawMiddleRings(f) {
  const { radius, speed, rotation } = f.core;
  const { dashedRing, outerArcs, tickRing, innerArcs } = JarvisRing;
  g.shadowColor = f.color;
  g.shadowBlur = 12 * u;
  g.setLineDash(dashedRing.dash.map((length) => length * u));
  g.lineDashOffset = (-f.t / 60) * speed;
  fullRing(f, radius * dashedRing.at, dashedRing.width);
  g.setLineDash([]);
  threeArcs(f, radius * outerArcs.at, (f.t / 1500) * speed, outerArcs.length, outerArcs.width);
  fullRing(f, radius * tickRing.at, 1, f.color, 0.6);
  ringTicks(f, radius * tickRing.at, tickRing.ticks, -rotation * 3, { alpha: 0.7 });
  threeArcs(f, radius * innerArcs.at, (-f.t / 1000) * speed, innerArcs.length, innerArcs.width);
}

/** The loudness per frequency around the ring; without sound a gentle movement.
 *  @param {Frame} f */
function drawSpectrum(f) {
  const { radius } = f.core;
  const { count, inner, outer, ring } = JarvisRing.spectrum;
  g.strokeStyle = f.color;
  g.lineWidth = 2 * u;
  g.globalAlpha = 1;
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * PI * 2 - PI / 2;
    const value = f.bins
      ? f.bins[Math.floor((i % 48) * 1.2)] / 255
      : f.soundLevel * 0.5 * (0.6 + 0.4 * Math.sin(i * 0.7 + f.t / 200));
    line(...ringPoint(f, radius * inner, angle), ...ringPoint(f, radius * outer + value * radius * 0.22, angle));
  }
  fullRing(f, radius * ring, 3);
}

/* ---------- broken lines: circles and polygons that flicker as if made of worn segments ---------- */
/** Always the same "random" number 0..1 for the same input, so the breaks stay in place between two flickers.
 *  @param {number} value */
const fraction = (value) => value - Math.floor(value);
/** @param {number} x */
const noise = (x) => fraction(Math.sin(x * 12.9898) * 43758.5453);
/** @param {Frame} f */
const slowSpeed = (f) => f.core.speed * 0.5;
/** @param {Frame} f  @param {number} ms */
const flicker = (f, ms) => Math.floor(f.t / (ms / slowSpeed(f)));

/** @param {Frame} f  @param {number} radius  @param {number} from  @param {number} to  @param {number} width
 *  @param {string} color  @param {number} seed */
function brokenArc(f, radius, from, to, width, color, seed) {
  const step = flicker(f, 240);
  g.strokeStyle = color;
  let start = from;
  for (let i = 0; start < to && i < 400; i++) {
    const end = Math.min(to, start + 0.07 + noise(seed * 7.1 + i * 3.3) * 0.28);
    if (noise(seed + i * 1.7 + 9) > 0.2) {
      const offset = (noise(seed + i + step * 2.3) - 0.5) * f.core.radius * 0.012;
      g.globalAlpha = 0.55 + 0.45 * noise(seed + i * 2.9 + 4);
      g.lineWidth = width * u * (0.45 + 1.3 * noise(seed + i * 5.1 + 2));
      g.beginPath();
      for (let k = 0; k <= 3; k++) {
        const jitter = (noise(seed + i * 4 + k + step) - 0.5) * f.core.radius * 0.008;
        const [x, y] = ringPoint(f, radius + offset + jitter, start + ((end - start) * k) / 3);
        if (k) g.lineTo(x, y);
        else g.moveTo(x, y);
      }
      g.stroke();
    }
    start = end + (noise(seed + i * 6.3) < 0.3 ? 0.03 : 0.005);
  }
  g.globalAlpha = 1;
}

/** @typedef {(part: number, offset: number) => [number, number]} EdgePoint  the point at 0..1 of a side, moved sideways by offset */
/** Calls draw for each side of a polygon; along: the direction of the side.
 *  @param {Frame} f  @param {number} sides  @param {number} radius  @param {number} start
 *  @param {(edge: number, at: EdgePoint, along: number[]) => void} draw */
function eachSide(f, sides, radius, start, draw) {
  for (let edge = 0; edge < sides; edge++) {
    const [x0, y0] = ringPoint(f, radius, start + (edge * PI * 2) / sides);
    const [x1, y1] = ringPoint(f, radius, start + ((edge + 1) * PI * 2) / sides);
    const length = Math.hypot(x1 - x0, y1 - y0);
    const along = [(x1 - x0) / length, (y1 - y0) / length];
    /** @type {EdgePoint} */
    const at = (part, offset) => [x0 + (x1 - x0) * part - along[1] * offset, y0 + (y1 - y0) * part + along[0] * offset];
    draw(edge, at, along);
  }
}

/** @param {Frame} f  @param {number} sides  @param {number} radius  @param {number} start  @param {number} width
 *  @param {number} seed */
function brokenPolygon(f, sides, radius, start, width, seed) {
  const step = flicker(f, 240);
  g.strokeStyle = f.color;
  eachSide(f, sides, radius, start, (edge, at) => {
    let from = 0;
    for (let i = 0; from < 1 && i < 60; i++) {
      const to = Math.min(1, from + 0.08 + noise(seed + edge * 9.7 + i * 3.1) * 0.22);
      if (noise(seed + edge * 5.3 + i * 1.9 + 3) > 0.18) {
        const offset = (noise(seed + edge + i * 2.2 + step) - 0.5) * f.core.radius * 0.014;
        g.globalAlpha = 0.55 + 0.45 * noise(seed + i * 7 + edge);
        g.lineWidth = width * u * (0.45 + 1.3 * noise(seed + i * 4.4 + edge * 2));
        line(...at(from, offset), ...at(to, offset * 0.6));
      }
      from = to + (noise(seed + i * 8.8) < 0.3 ? 0.02 : 0);
    }
  });
  g.globalAlpha = 1;
}

/** Triangle whose sides split into sparks.
 *  @param {Frame} f  @param {number} start  @param {number} width  @param {number} seed */
function sparkTriangle(f, start, width, seed) {
  const SEGMENTS = 11;
  const step = flicker(f, 200);
  const { radius } = f.core;
  eachSide(f, 3, radius * JarvisRing.triangles, start, (edge, at, along) => {
    for (let s = 0; s < SEGMENTS; s++) {
      const random = fraction(Math.sin(s * 12.9898 + edge * 78.233 + seed + step * 3.17) * 43758.5453);
      if (random < 0.3) continue;
      const offset = (random - 0.5) * radius * 0.09;
      const to = Math.min(1, (s + 0.35 + random * 0.6) / SEGMENTS);
      const [endX, endY] = at(to, offset);
      g.lineWidth = width * u * (0.5 + 1.2 * random);
      line(...at(s / SEGMENTS, offset), endX, endY);
      if (random <= 0.82) continue;
      const side = radius * 0.06 * (random - 0.5) * 4;
      const ahead = radius * 0.03;
      line(endX, endY, endX - along[1] * side + along[0] * ahead, endY + along[0] * side + along[1] * ahead);
    }
  });
}

/** @param {Frame} f */
function drawBrokenShapes(f) {
  const { radius } = f.core;
  const { hexagons, square, circle: brokenCircle, openCircle, orangeArcs, redArc } = JarvisRing;
  const turn = (/** @type {number} */ ms) => (f.t / ms) * slowSpeed(f);
  brokenPolygon(f, 6, radius * hexagons, turn(2500), 2, 11);
  brokenPolygon(f, 6, radius * hexagons, -turn(2500) + PI / 6, 2, 23);
  g.strokeStyle = f.color;
  sparkTriangle(f, turn(1800), 1.5, 1);
  sparkTriangle(f, -turn(1800) + PI / 3, 1.5, 7);
  brokenPolygon(f, 4, radius * square, turn(3000) + PI / 4, 1.2, 37);
  brokenArc(f, radius * brokenCircle, 0, PI * 2, 1.8, f.color, 41);
  brokenArc(f, radius * openCircle.at, turn(500), turn(500) + openCircle.length, 1.8, f.color, 53);
  drawOrbits(f, turn);
  g.shadowColor = COLOR.orange;
  g.shadowBlur = 10 * u;
  for (const [start, seed] of [[turn(700), 61], [turn(700) + PI, 67]]) {
    brokenArc(f, radius * orangeArcs.at, start, start + orangeArcs.length, orangeArcs.width, COLOR.orange, seed);
  }
  brokenArc(f, radius * redArc.at, -turn(500), -turn(500) + redArc.length, redArc.width, '#ff4d4d', 71);
  g.shadowBlur = 0;
}

/** Orbiting dots with trails.
 *  @param {Frame} f  @param {(ms: number) => number} turn */
function drawOrbits(f, turn) {
  const { count, trail, trailStep, radius, direction, period, isOrange, dotRadius } = JarvisRing.orbits;
  g.shadowBlur = 6 * u;
  for (let k = 0; k < count; k++) {
    const front = direction(k) * turn(period(k));
    g.fillStyle = isOrange(k) ? COLOR.orange : f.color;
    for (let j = 0; j < trail; j++) {
      g.globalAlpha = 1 - j / trail;
      const [x, y] = ringPoint(f, f.core.radius * radius(k), front - direction(k) * j * trailStep);
      dot(x, y, dotRadius(j) * u);
    }
  }
  g.globalAlpha = 1;
}

/** Ripples, crosshair and the glowing middle.
 *  @param {Frame} f */
function drawCoreGlow(f) {
  const { cx, cy, rgb } = f;
  const { radius, inhale } = f.core;
  const { crosshair } = JarvisRing;
  for (let k = 0; k < 3; k++) {
    const part = (breath.phase / (PI * 2) + k / 3) % 1;
    fullRing(f, radius * (0.12 + part * 0.7), 2, f.color, (1 - part) * 0.5);
  }
  g.globalAlpha = 1;
  g.strokeStyle = f.color;
  g.lineWidth = 1.5 * u;
  const inner = radius * crosshair.inner;
  const outer = radius * crosshair.outer;
  line(cx - outer, cy, cx - inner, cy);
  line(cx + inner, cy, cx + outer, cy);
  line(cx, cy - outer, cx, cy - inner);
  line(cx, cy + inner, cx, cy + outer);
  const glow = g.createRadialGradient(cx, cy, 0, cx, cy, radius * 0.4);
  glow.addColorStop(0, 'rgba(255,255,255,' + (0.6 + f.soundLevel + 0.2 * inhale) + ')');
  glow.addColorStop(0.4, 'rgba(' + rgb + ',' + (0.4 + f.soundLevel) + ')');
  glow.addColorStop(1, 'rgba(' + rgb + ',0)');
  g.fillStyle = glow;
  dot(cx, cy, radius * (0.4 + f.soundLevel * 0.2 + 0.06 * inhale));
}

/** @param {Frame} f */
function drawRing(f) {
  drawCompass(f);
  drawBezel(f);
  drawBarField(f);
  drawDials(f);
  drawChevrons(f);
  drawMiddleRings(f);
  drawSpectrum(f);
  drawBrokenShapes(f);
  drawCoreGlow(f);
}
