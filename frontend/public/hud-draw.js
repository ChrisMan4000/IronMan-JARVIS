/* Drawing tools of the HUD: the canvas, the unit `u`, colours, text, bars, graphs, the panel frames and the wear (scratches and
   dust). The panel scripts draw with these. */
/* exported startCanvas, useLayout, u, COLOR, STATE_RGB, STATE_LABEL, hudCanvas, drawBar, drawDeviationBar, drawSparkline,
   drawGauge, drawWave, drawBox, drawButton, drawWearOverHud, drawGlowAndGrid, clamp01, line, arc, dot, circle */
const PI = Math.PI;
const hudCanvas = /** @type {HTMLCanvasElement} */ (document.getElementById('cv'));
const g = hudCanvas.getContext('2d');
let u = 1; // one unit: the window height / 1440. Every size on the canvas is a multiple of it
let compactLayout = false; // wide panels without the wing graphs; texts are at least 10 px high

const COLOR = {
  blue: '#2b9bff', // PC and CPU data, received data in the map
  orange: '#ff9a3d', // GPU data, warnings
  green: '#8fe6b8',
  red: '#ff6060',
  frame: '#19d3ff',
  label: 'rgba(180,230,255,.7)',
};
/* colour of the voice state: as "r,g,b" for glows, and as a softer colour for lines and texts */
const STATE_RGB = { idle: '25,211,255', listening: '61,255,208', thinking: '255,154,61', speaking: '127,220,255' };
const STATE_COLOR = {
  idle: 'rgb(60,190,235)',
  listening: 'rgb(110,215,190)',
  thinking: 'rgb(235,160,95)',
  speaking: 'rgb(110,200,235)',
};
const STATE_LABEL = { idle: 'STANDBY', listening: 'LISTENING', thinking: 'PROCESSING', speaking: 'SPEAKING' };

function resizeCanvas() {
  const scale = devicePixelRatio || 1;
  hudCanvas.width = innerWidth * scale;
  hudCanvas.height = innerHeight * scale;
  g.setTransform(scale, 0, 0, scale, 0, 0);
}

function startCanvas() {
  addEventListener('resize', resizeCanvas);
  resizeCanvas();
}

/** Sets the unit and the compact texts for a JarvisHud.layout; true when it became compact or wide.
 *  @param {Layout} layout */
function useLayout(layout) {
  const changed = compactLayout !== layout.cmp;
  u = layout.u;
  compactLayout = layout.cmp;
  return changed;
}

/* ---------- lines and texts ---------- */
/** @param {number} value */
const clamp01 = (value) => Math.max(0, Math.min(1, value));

/** @param {number} x0  @param {number} y0  @param {number} x1  @param {number} y1
 *  @param {CanvasRenderingContext2D} [context]  another canvas than the HUD's */
function line(x0, y0, x1, y1, context = g) {
  context.beginPath();
  context.moveTo(x0, y0);
  context.lineTo(x1, y1);
  context.stroke();
}

/** @param {number} x  @param {number} y  @param {number} radius  @param {number} from  @param {number} to */
function arc(x, y, radius, from, to) {
  g.beginPath();
  g.arc(x, y, radius, from, to);
  g.stroke();
}
/** @param {number} x  @param {number} y  @param {number} radius */
const circle = (x, y, radius) => arc(x, y, radius, 0, PI * 2);

/** @param {number} x  @param {number} y  @param {number} radius  @param {CanvasRenderingContext2D} [context] */
function dot(x, y, radius, context = g) {
  context.beginPath();
  context.arc(x, y, radius, 0, PI * 2);
  context.fill();
}

/** Makes a line through the points the current path; the caller strokes or fills it.
 *  @param {CanvasRenderingContext2D} context  @param {number[][]} points  @param {boolean} [close] */
function tracePath(context, points, close = true) {
  context.beginPath();
  points.forEach(([x, y], i) => (i ? context.lineTo(x, y) : context.moveTo(x, y)));
  if (close) context.closePath();
}

/** y is the base line. During the boot capture the texts go to the boot animation (TextRecord in hud-shared.js).
 *  @param {string|number} text  @param {number} x  @param {number} y  @param {number} size  @param {string | CanvasGradient} color
 *  @param {CanvasTextAlign} [align]  @param {(size: number) => string} [fontOf]  JarvisHud.titleFont for titles */
function drawText(text, x, y, size, color, align = 'left', fontOf = JarvisHud.textFont) {
  const { texts, active } = JarvisHud.bootHandOver;
  if (active) return;
  if (texts) {
    /** @type {TextRecord} */
    const record = { text: String(text), x, y, size, color, align, alpha: g.globalAlpha, font: fontOf(size) };
    texts.set(Math.round(x) + ',' + Math.round(y), record);
  }
  g.font = fontOf(compactLayout ? Math.max(10, size) : size);
  g.fillStyle = color;
  g.textAlign = align;
  g.fillText(String(text), x, y);
}

/** The background: a glow around the core and a fine grid.
 *  @param {CanvasRenderingContext2D} context  @param {Layout} layout  @param {string} rgb  colour as "r,g,b" */
function drawGlowAndGrid(context, { W, H, cx, cy, u: unit }, rgb) {
  const glow = context.createRadialGradient(cx, cy, 0, cx, cy, Math.max(W, H) * 0.6);
  glow.addColorStop(0, 'rgba(' + rgb + ',0.14)');
  glow.addColorStop(1, 'rgba(2,6,11,0)');
  context.fillStyle = glow;
  context.fillRect(0, 0, W, H);
  context.strokeStyle = 'rgba(' + rgb + ',0.045)';
  context.lineWidth = 1;
  context.beginPath();
  for (let x = 0; x < W; x += 60 * unit) {
    context.moveTo(x, 0);
    context.lineTo(x, H);
  }
  context.stroke();
  context.beginPath();
  for (let y = 0; y < H; y += 60 * unit) {
    context.moveTo(0, y);
    context.lineTo(W, y);
  }
  context.stroke();
}

/* ---------- bars and graphs ---------- */
/** @typedef {{x: number, y: number, width: number, height: number}} Area */
const BAR_SEGMENTS = 28;

/** @param {number} x  @param {number} y  @param {number} width  @param {number} height  @param {number} value
 *  @param {string} color */
function drawBar(x, y, width, height, value, color) {
  const step = width / BAR_SEGMENTS;
  g.fillStyle = color;
  for (let i = 0; i < BAR_SEGMENTS; i++) {
    g.globalAlpha = i / BAR_SEGMENTS < value ? 0.55 : 0.1;
    g.fillRect(x + i * step, y, step - 2 * u, height);
  }
  g.globalAlpha = 1;
}

/** From the middle: right = above average, left = below.
 *  @param {number} x  @param {number} y  @param {number} width  @param {number} height  @param {number} deviationValue */
function drawDeviationBar(x, y, width, height, deviationValue) {
  const middle = BAR_SEGMENTS / 2;
  const step = width / BAR_SEGMENTS;
  const lit = deviationValue ? Math.max(1, Math.min(middle, Math.round(Math.abs(deviationValue) * middle))) : 0;
  const above = deviationValue > 0;
  g.fillStyle = above ? COLOR.orange : COLOR.blue;
  for (let i = 0; i < BAR_SEGMENTS; i++) {
    const on = above ? i >= middle && i < middle + lit : i < middle && i >= middle - lit;
    g.globalAlpha = on ? 0.6 : 0.1;
    g.fillRect(x + i * step, y, step - 2 * u, height);
  }
  g.globalAlpha = 0.8;
  g.fillStyle = '#cfefff';
  g.fillRect(x + width / 2 - 1.8 * u, y - 2 * u, 1.6 * u, height + 4 * u);
  g.globalAlpha = 1;
}

/** Graph fields: area = {x, y, width, height}. The values of a chartHistory row as a line in one.
 *  @param {number[]} values  @param {Area} area  @param {string} color  @param {number} max */
function drawGraphLine(values, { x, y, width, height }, color, max) {
  if (values.length < 2) return;
  g.strokeStyle = color;
  g.lineWidth = 1.8 * u;
  g.beginPath();
  values.forEach((value, i) => {
    const px = x + (i / (CHART_LENGTH - 1)) * width;
    const py = y + height - clamp01(value / max) * (height - 22 * u) - 2 * u;
    if (i) g.lineTo(px, py);
    else g.moveTo(px, py);
  });
  g.stroke();
}

/** @param {Area} area  @param {string} label */
function drawGraphField({ x, y, width, height }, label) {
  g.fillStyle = 'rgba(255,255,255,.04)';
  g.fillRect(x, y, width, height);
  drawText(label, x + 6 * u, y + 14 * u, 12 * u, COLOR.label);
}

/** @param {number[]} values  @param {Area} area  @param {string} color  @param {number} max  @param {string} label
 *  @param {string} valueText */
function drawSparkline(values, area, color, max, label, valueText) {
  const { x, y, width } = area;
  drawGraphField(area, label);
  drawText(valueText, x + width - 6 * u, y + 14 * u, 13 * u, color, 'right');
  drawGraphLine(values, area, color, max);
}

/** @param {number} x  @param {number} y  @param {number} radius  @param {number} value  @param {string} label
 *  @param {string} valueText  @param {string} color */
function drawGauge(x, y, radius, value, label, valueText, color) {
  const start = 0.75 * PI;
  g.lineWidth = 12 * u;
  g.strokeStyle = 'rgba(255,255,255,.1)';
  arc(x, y, radius, start, 2.25 * PI);
  g.strokeStyle = color;
  g.shadowColor = color;
  g.shadowBlur = 10 * u;
  arc(x, y, radius, start, start + 1.5 * PI * clamp01(value));
  g.shadowBlur = 0;
  drawText(valueText, x, y + 8 * u, radius * 0.42, color, 'center');
  drawText(label, x, y + radius * 1.2, 13 * u, 'rgba(180,230,255,.8)', 'center');
}

/* the sound of an analyser as a wave line; without one a flat line that breathes a little */
/** @type {?Float32Array<ArrayBuffer>} */
let waveSamples = null;
/** @param {?SoundSource} analyser  @param {number} x  @param {number} y  @param {number} width  @param {number} height
 *  @param {string} color  @param {number} t */
function drawWave(analyser, x, y, width, height, color, t) {
  if (analyser) {
    if (!waveSamples || waveSamples.length !== analyser.fftSize) waveSamples = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(waveSamples);
  }
  /** @param {number} i */
  const valueAt = (i) =>
    analyser
      ? waveSamples[Math.floor((i / width) * waveSamples.length)] * 3
      : Math.sin(i / (9 * u) + t / 300) * 0.03 * Math.sin(i / (37 * u));
  g.strokeStyle = color;
  g.lineWidth = 1.8 * u;
  g.beginPath();
  for (let i = 0; i < width; i += 3) {
    const py = y + height / 2 - (Math.max(-1, Math.min(1, valueAt(i))) * height) / 2;
    if (i) g.lineTo(x + i, py);
    else g.moveTo(x + i, py);
  }
  g.stroke();
}

/** A small button on the canvas; its place is returned for the click handler.
 *  @param {number} x  @param {number} y  @param {number} width  @param {number} height  @param {string} label
 *  @param {boolean} active */
function drawButton(x, y, width, height, label, active) {
  const color = active ? COLOR.orange : COLOR.frame;
  g.save();
  g.globalAlpha = 1;
  g.setLineDash([]);
  g.fillStyle = 'rgba(0,16,26,.75)';
  g.fillRect(x, y, width, height);
  g.strokeStyle = color;
  g.lineWidth = u;
  g.strokeRect(x, y, width, height);
  drawText(label, x + width / 2, y + height * 0.72, 10 * u, color, 'center');
  g.restore();
  return { x, y, w: width, h: height };
}

/* ---------- panel frames ---------- */
/* The worn metal look of a frame uses hundreds of random strokes, so each frame is drawn once and kept as a picture. */
const boxCache = {};
const BOX_CACHE_SIZE = 60;

/* paints one frame of w x h with a margin of P around it; titleEnd: no bar code left of this */
class BoxTexture {
  /** @param {number} w  @param {number} h  @param {string} color  @param {number} titleEnd */
  constructor(w, h, color, titleEnd) {
    this.w = w;
    this.h = h;
    this.color = color;
    this.titleEnd = titleEnd;
    this.margin = 14 * u;
    this.corner = 18 * u;
    this.canvas = document.createElement('canvas');
    this.canvas.width = Math.ceil(w + 2 * this.margin);
    this.canvas.height = Math.ceil(h + 2 * this.margin);
    this.c = this.canvas.getContext('2d');
  }

  /** The frame's outline (two corners cut off), moved by dx, dy and shrunk by `inset`.
   *  @param {number} dx  @param {number} dy  @param {number} inset */
  outline(dx, dy, inset) {
    const { w, h, corner } = this;
    const left = this.margin + dx;
    const top = this.margin + dy;
    return [
      [left + inset, top + corner + inset],
      [left + corner + inset, top + inset],
      [left + w - inset, top + inset],
      [left + w - inset, top + h - corner - inset],
      [left + w - corner - inset, top + h - inset],
      [left + inset, top + h - inset],
    ];
  }

  /** Cuts the sides into short pieces and moves the points a little, so the line looks worn.
   *  @param {number[][]} corners  @param {number} amount */
  roughen(corners, amount) {
    const points = [];
    corners.forEach(([x, y], i) => {
      const [nextX, nextY] = corners[(i + 1) % corners.length];
      const steps = Math.max(1, Math.round(Math.hypot(nextX - x, nextY - y) / (14 * u)));
      for (let step = 0; step < steps; step++) {
        const part = step / steps;
        const jitterX = (Math.random() - 0.5) * amount;
        const jitterY = (Math.random() - 0.5) * amount;
        points.push([x + (nextX - x) * part + jitterX, y + (nextY - y) * part + jitterY]);
      }
    });
    return points;
  }

  /** Draws the outline with a few gaps.
   *  @param {number[][]} points */
  strokeWorn(points) {
    points.forEach(([x, y], i) => {
      if (Math.random() < 0.03) return;
      const [nextX, nextY] = points[(i + 1) % points.length];
      this.c.beginPath();
      this.c.moveTo(x, y);
      this.c.lineTo(nextX, nextY);
      this.c.stroke();
    });
  }

  /** @param {number[][]} points  @param {boolean} [close] */
  path(points, close = true) {
    tracePath(this.c, points, close);
  }

  /** the style of the next strokes  @param {string} color  @param {number} alpha  @param {number} lineWidth */
  setStroke(color, alpha, lineWidth) {
    this.c.strokeStyle = color;
    this.c.globalAlpha = alpha;
    this.c.lineWidth = lineWidth;
  }

  /** @returns {[number, number]} */
  randomPoint() {
    return [this.margin + Math.random() * this.w, this.margin + Math.random() * this.h];
  }

  /* soft dark spots, sometimes a light one, scan lines and dust */
  surface() {
    const { c, w, h, margin } = this;
    const random = Math.random;
    const fill = () => c.fillRect(margin, margin, w, h);
    for (let i = 0, count = 1 + Math.floor(random() * 3); i < count; i++) {
      const [x, y] = this.randomPoint();
      this.setSpotFill(x, y, (40 + random() * 90) * u, 'rgba(0,0,0,' + (0.2 + random() * 0.2) + ')', 'rgba(0,0,0,0)');
      fill();
    }
    if (random() < 0.6) {
      const x = margin + random() * w;
      const y = margin + random() * h * 0.5;
      this.setSpotFill(x, y, (40 + random() * 60) * u, 'rgba(155,233,255,.08)', 'rgba(155,233,255,0)');
      fill();
    }
    c.fillStyle = 'rgba(255,255,255,.04)';
    c.fillRect(margin, margin, w, 22 * u);
    c.fillStyle = 'rgba(120,220,255,.06)';
    for (let y = margin; y < margin + h; y += 4 * u) c.fillRect(margin, y, w, 1);
    for (let i = 0; i < (w * h) / 260; i++) {
      c.fillStyle = 'rgba(180,240,255,' + (0.03 + random() * 0.11) + ')';
      c.fillRect(...this.randomPoint(), 1, 1);
    }
    this.scratches();
  }

  /** the next fill is a soft spot  @param {number} x  @param {number} y  @param {number} radius  @param {string} inner
   *  @param {string} outer */
  setSpotFill(x, y, radius, inner, outer) {
    const gradient = this.c.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, inner);
    gradient.addColorStop(1, outer);
    this.c.fillStyle = gradient;
  }

  scratches() {
    const { c } = this;
    const random = Math.random;
    c.strokeStyle = 'rgba(255,255,255,.1)';
    c.lineWidth = 0.7 * u;
    for (let i = 0, count = Math.floor(random() * 4); i < count; i++) {
      const [x, y] = this.randomPoint();
      const angle = random() * 6.28;
      const length = (30 + random() * 150) * u;
      c.globalAlpha = 0.4 + random() * 0.6;
      this.path(
        [
          [x, y],
          [x + Math.cos(angle) * length, y + Math.sin(angle) * length],
        ],
        false,
      );
      c.stroke();
    }
    c.fillStyle = '#cfefff';
    for (let i = 0, count = Math.floor(random() * 9); i < count; i++) {
      c.globalAlpha = 0.3 + random() * 0.5;
      c.beginPath();
      c.arc(...this.randomPoint(), Math.max(0.7, (0.5 + random() * 0.8) * u), 0, 6.3);
      c.fill();
    }
  }

  /* dark line at the lower right, light line at the upper left: the frame looks raised */
  bevel() {
    const { c, w, h, corner } = this;
    const left = this.margin;
    const top = this.margin;
    const right = left + w;
    const bottom = top + h;
    this.setStroke('#000', 0.45, 2 * u);
    this.path(
      [
        [left + 3 * u, bottom - 3 * u],
        [right - corner, bottom - 3 * u],
        [right - 3 * u, bottom - corner],
        [right - 3 * u, top + 4 * u],
      ],
      false,
    );
    c.stroke();
    this.setStroke(this.color, 0.3, u);
    this.path(
      [
        [left + 3 * u, bottom - corner],
        [left + 3 * u, top + corner],
        [left + corner, top + 3 * u],
        [right - 4 * u, top + 3 * u],
      ],
      false,
    );
    c.stroke();
  }

  /* ruler marks at the left, bar code and serial number: only where there is room */
  markings() {
    const { c, w, h, color, corner, margin } = this;
    if (h > 200 * u) {
      this.setStroke(color, 0.6, u);
      c.beginPath();
      for (let i = 0; i < 11; i++) {
        const y = margin + 60 * u + i * 10 * u;
        c.moveTo(margin - (i % 2 ? 4 : 8) * u, y);
        c.lineTo(margin, y);
      }
      c.stroke();
    }
    if (w > 300 * u) {
      const start = w - corner - 100 * u;
      c.fillStyle = color;
      c.globalAlpha = 0.8;
      for (let i = 0; i < 18; i++) {
        const x = start + i * 5 * u;
        if (Math.random() > 0.12 && x > this.titleEnd) c.fillRect(margin + x, margin + 9 * u, 2 * u, 11 * u);
      }
    }
    c.globalAlpha = 1;
    c.font = Math.max(8, 10 * u) + 'px monospace';
    c.textAlign = 'right';
    c.fillStyle = 'rgba(127,220,245,.5)';
    const serial = 'AOI-' + (1000 + Math.floor(Math.random() * 9000)) + ' // 10-26';
    c.fillText(serial, margin + w - corner - 6 * u, margin + h - 8 * u);
  }

  paint() {
    const { c, color } = this;
    const outline = this.roughen(this.outline(0, 0, 0), u);
    c.lineCap = 'round';
    this.setStroke(color, 0.28, u);
    this.strokeWorn(this.roughen(this.outline(7 * u, 6 * u, 0), 0.8 * u));
    c.globalAlpha = 1;
    this.path(outline);
    c.fillStyle = 'rgba(5,14,20,.55)';
    c.fill();
    c.save();
    this.path(outline);
    c.clip();
    this.surface();
    c.globalAlpha = 1;
    c.restore();
    this.setStroke(color, 0.55, 1.5 * u);
    this.strokeWorn(outline);
    this.setStroke(color, 0.28, u);
    this.strokeWorn(this.roughen(this.outline(0, 0, 5 * u), 0.5 * u));
    this.bevel();
    this.markings();
    return this.canvas;
  }
}

/** A panel frame with its title; color: default is the colour of the voice state, alpha: for a soft colour change.
 *  @param {number} x  @param {number} y  @param {number} w  @param {number} h  @param {string} title
 *  @param {string} [color]  @param {number} [alpha] */
function drawBox(x, y, w, h, title, color = STATE_COLOR[voiceState], alpha = 1) {
  g.font = JarvisHud.titleFont(Math.max(compactLayout ? 10 : 0, 18 * u));
  const titleEnd = 38 * u + g.measureText(title).width;
  const longTitle = titleEnd > w - 118 * u ? '|' + title.length : '';
  const key = [Math.round(w), Math.round(h), color, u.toFixed(3)].join('|') + longTitle;
  if (!boxCache[key]) {
    const keys = Object.keys(boxCache);
    if (keys.length > BOX_CACHE_SIZE) keys.forEach((old) => delete boxCache[old]);
    boxCache[key] = new BoxTexture(w, h, color, titleEnd).paint();
  }
  g.globalAlpha = alpha;
  g.drawImage(boxCache[key], x - 14 * u, y - 14 * u);
  g.strokeStyle = color;
  g.lineWidth = 1.5 * u;
  drawText(title, x + 28 * u, y + 24 * u, 18 * u, color, 'left', JarvisHud.titleFont);
  line(x + 28 * u, y + 34 * u, x + w - 18 * u, y + 34 * u);
  g.globalAlpha = 1;
}

/* ---------- wear: scratches and dust over the whole picture ---------- */
let wearFreeAreas = []; // of the last frame, kept readable: circles [x, y, radius] and rectangles [x, y, w, h]
let wearCanvas = null;
let wearSize = '';

/** @param {number} W  @param {number} H */
function makeWear(W, H) {
  const random = Math.random;
  const unit = H / 1440;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext('2d');
  for (let i = 0; i < (W * H) / 220; i++) {
    c.fillStyle = 'rgba(0,0,0,' + (0.3 + random() * 0.5) + ')';
    c.fillRect(random() * W, random() * H, 1 + random() * 1.6, 1 + random() * 1.6);
  }
  for (let i = 0; i < 18; i++) {
    const x = random() * W;
    const y = random() * H;
    const radius = (80 + random() * 180) * unit;
    const spot = c.createRadialGradient(x, y, 0, x, y, radius);
    spot.addColorStop(0, 'rgba(0,0,0,.3)');
    spot.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = spot;
    c.fillRect(x - radius, y - radius, 2 * radius, 2 * radius);
  }
  c.lineWidth = Math.max(1, 0.8 * unit);
  for (let i = 0; i < 32; i++) {
    const x = random() * W;
    const y = random() * H;
    const angle = random() * 6.28;
    const length = (40 + random() * 200) * unit;
    c.strokeStyle = 'rgba(0,0,0,' + (0.35 + random() * 0.35) + ')';
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x + Math.cos(angle) * length, y + Math.sin(angle) * length);
    c.stroke();
  }
  return canvas;
}

/** @param {CanvasRenderingContext2D} c  @param {number} W  @param {number} H */
function clipOutWearFreeAreas(c, W, H) {
  c.beginPath();
  c.rect(0, 0, W, H);
  for (const [x, y, sizeOrWidth, height] of wearFreeAreas) {
    if (height === undefined) {
      c.moveTo(x + sizeOrWidth, y);
      c.arc(x, y, sizeOrWidth, 0, 6.2832);
    } else {
      c.rect(x, y, sizeOrWidth, height);
    }
  }
  c.clip('evenodd');
}

/** Takes the scratches out of the HUD's canvas, so the page background shows through them; freeAreas stay as they are.
 *  @param {number[][]} freeAreas */
function drawWearOverHud(freeAreas) {
  wearFreeAreas = freeAreas;
  const W = innerWidth;
  const H = innerHeight;
  if (wearSize !== W + 'x' + H) {
    wearSize = W + 'x' + H;
    wearCanvas = makeWear(W, H);
  }
  g.save();
  clipOutWearFreeAreas(g, W, H);
  g.globalCompositeOperation = 'destination-out';
  g.drawImage(wearCanvas, 0, 0, W, H);
  g.restore();
}

JarvisHud.bootHandOver.drawWear = (context, canvasWidth, canvasHeight) => {
  if (!wearCanvas) return;
  const scale = canvasWidth / innerWidth;
  context.save();
  context.setTransform(scale, 0, 0, scale, 0, 0);
  clipOutWearFreeAreas(context, innerWidth, innerHeight);
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalAlpha = 1;
  context.drawImage(wearCanvas, 0, 0, canvasWidth, canvasHeight);
  context.restore();
};
