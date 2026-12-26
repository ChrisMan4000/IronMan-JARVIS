/* J.A.R.V.I.S. boot animation, part 1: the scene. Builds every piece of the core drawing that flies in (rings, ticks,
   gauges, compass) and the star tunnel. hud-boot.js (part 2) animates and draws them.

   JarvisBootScene(env) -> {pieces, stars}, called once per start. Sizes and angles of the ring: hud-ring-shape.js. */
/**
 * @typedef {object} BootEnv
 * @property {number} W  window width  @property {number} u  the HUD's length unit
 * @property {number} coreR  @property {number} ringR  radius of the core and of the big ring around it
 * @property {number} focal  the distance of the camera
 * @property {{cyan: string, orange: string, dim: string, blue: string, red: string}} COLOR
 * @property {() => number} random  @property {() => ?HelperStatus} getHardware  the live hardware status, for the three gauges
 *
 * @typedef {{points: number[][], color?: string, alpha?: number}} PieceShape
 * @typedef {{x: number, y: number, radius: number, color?: string, alpha?: number}} PieceDot
 * @typedef {{text: string, x: number, y: number, size: number, color: string, turn?: number}} PieceText
 *
 * @typedef {object} PieceContent  what flies in; coordinates are relative to the centre of the core
 * @property {(number[][] | PieceShape)[]} [lines]  point arrays in the piece's colour, or lines with their own style
 * @property {PieceShape[]} [polys]  @property {PieceDot[]} [dots]  @property {PieceText[]} [texts]
 * @property {() => void} [update]  called before every frame (the gauges follow the live values)
 *
 * @typedef {object} PieceStyle
 * @property {string} color  @property {number} lineWidth  @property {number} alpha  @property {number} spin  turns in place
 * @property {boolean} [glow]  @property {number[]} [dash]
 *
 * @typedef {object} PieceFlight
 * @property {number[]} center  @property {number} startAt  @property {number} flyTime  seconds
 * @property {number} rotX  @property {number} rotY  @property {number} rotZ  tumbling on the way
 * @property {number} fromX  @property {number} fromY  @property {number} fromZ  where it starts
 *
 * @typedef {PieceContent & PieceStyle & PieceFlight} Piece
 * @typedef {{angle: number, spread: number, phase: number}} Star
 */
/* exported JarvisBootScene */
/** @param {BootEnv} env  @returns {{pieces: Piece[], stars: Star[]}} */
function JarvisBootScene(env) {
  'use strict';
  const { W, u, coreR, ringR, focal, COLOR, random, getHardware } = env;
  const RING = JarvisRing;
  const PI = Math.PI;
  const TAU = PI * 2;
  const FLY_TIME = 1.7;  // seconds a piece needs from its start to its place
  const STAR_COUNT = 90;

  /* ---------- geometry ---------- */
  const clamp01 = (/** @type {number} */ v) => Math.max(0, Math.min(1, v));
  const randomSign = () => (random() < 0.5 ? -1 : 1);
  /** @param {number} radius  @param {number} angle */
  const polar = (radius, angle) => [Math.cos(angle) * radius, Math.sin(angle) * radius];

  /** @param {number} radius  @param {number} from  @param {number} to  @param {number} steps */
  function arcPoints(radius, from, to, steps) {
    /** @type {number[][]} */
    const points = [];
    for (let i = 0; i <= steps; i++) points.push(polar(radius, from + (to - from) * i / steps));
    return points;
  }

  const circlePoints = (/** @type {number} */ radius) => arcPoints(radius, 0, TAU, 72);

  /** @param {number} radius  @param {Ticks} ticks  lengths in units u */
  function tickLines(radius, { count, length, majorEvery, majorLength = 0 }) {
    const lines = [];
    for (let i = 0; i < count; i++) {
      const angle = i * TAU / count;
      const isMajor = majorEvery && i % majorEvery === 0;
      lines.push([polar(radius, angle), polar(radius + (isMajor ? majorLength : length) * u, angle)]);
    }
    return lines;
  }

  /* ---------- pieces ---------- */
  /** @type {Piece[]} */
  const pieces = [];

  /** @param {PieceContent} piece */
  function centerOf(piece) {
    /** @type {number[][]} */
    const points = [];
    (piece.lines || []).forEach((line) => points.push(...(Array.isArray(line) ? line : line.points)));
    (piece.polys || []).forEach((poly) => points.push(...poly.points));
    (piece.dots || []).forEach((dot) => points.push([dot.x, dot.y]));
    (piece.texts || []).forEach((label) => points.push([label.x, label.y]));
    if (!points.length) return [0, 0];
    const sum = points.reduce((total, point) => [total[0] + point[0], total[1] + point[1]], [0, 0]);
    return [sum[0] / points.length, sum[1] / points.length];
  }

  /** @param {PieceContent & Partial<PieceStyle>} shape */
  function addPiece(shape) {
    // every piece gets its own random flight: direction, distance, start time and tumbling
    const direction = random() * TAU;
    const distance = (0.5 + random() * 0.6) * W;
    pieces.push({
      lineWidth: 1.5,
      alpha: 1,
      color: COLOR.cyan,
      spin: 0,
      center: centerOf(shape),
      startAt: 0.2 + random() * 1.3,
      flyTime: FLY_TIME,
      rotX: randomSign() * (1.5 + random() * 2.2) * TAU,
      rotY: randomSign() * (1.5 + random() * 2.2) * TAU,
      rotZ: randomSign() * (1 + random() * 1.5) * TAU,
      fromX: Math.cos(direction) * distance,
      fromY: Math.sin(direction) * distance * 0.7,
      fromZ: focal * (-0.3 + random() * 1.5),
      ...shape,
    });
  }

  /** @typedef {Partial<PieceStyle>} Style */
  /** @param {number[][][]} lines  @param {Style} [style] */
  const addLines = (lines, style) => addPiece({ lines, ...style });
  /** @param {number} radius  @param {Style} style */
  const addCircle = (radius, style) => addLines([circlePoints(radius)], style);
  /** @param {number} radius  @param {number} from  @param {number} to  @param {number} steps  @param {Style} style */
  const addArc = (radius, from, to, steps, style) => addLines([arcPoints(radius, from, to, steps)], style);
  /** @param {number} radius  @param {number} corners  @param {number} turn  @param {Style} style */
  const addPolygon = (radius, corners, turn, style) => addArc(radius, turn, turn + TAU, corners, style);

  /** @param {number} radius  @param {number} length  @param {number} steps  @param {Style} style */
  function addThreeArcs(radius, length, steps, style) {
    for (const start of RING.thirds) addArc(radius, start, start + length, steps, style);
  }

  function addBackdrop() {
    const { disc, grid } = RING;
    addPiece({ polys: [{ points: circlePoints(ringR + disc.beside * u), color: disc.color }] });
    for (let i = 1; i <= grid.circles; i++) addCircle(coreR * i * grid.step, { lineWidth: 1, alpha: 0.1 });
    const rays = [];
    for (let i = 0; i < grid.rays; i++) {
      const angle = i * TAU / grid.rays;
      rays.push([polar(coreR * grid.from, angle), polar(ringR, angle)]);
    }
    addLines(rays, { lineWidth: 1, alpha: 0.07 });
  }

  function addCompassLabels() {
    // each letter flies alone, the degrees together
    const { labels, letters, degrees } = RING.compass;
    /** @type {(label: (typeof labels)[number]) => PieceText} */
    const place = ({ text, angle, isLetter }) => {
      const { beside, size, baseline } = isLetter ? letters : degrees;
      const [x, y] = polar(ringR + beside * u, angle);
      return { text, x, y: y + baseline * u, size: size * u, color: isLetter ? COLOR.cyan : COLOR.dim, turn: angle + PI / 2 };
    };
    labels.filter(({ isLetter }) => isLetter).forEach((label) => addPiece({ texts: [place(label)] }));
    addPiece({ texts: labels.filter(({ isLetter }) => !isLetter).map(place) });
  }

  function addCompassRing() {
    const { secondRing, ticks, marks, pointer, heading } = RING.compass;
    addCircle(ringR, { glow: true });
    addCircle(ringR + secondRing.beside * u, { glow: true });
    addLines(tickLines(ringR, ticks), { spin: 0.15, glow: true });
    addLines(tickLines(ringR, marks), { lineWidth: 2, spin: 0.15, glow: true });
    addCompassLabels();
    addPiece({
      polys: [{ points: pointer.map(([x, height]) => [x * u, -ringR - height * u]) }],
      texts: [{ text: 'HDG 000', x: 0, y: -ringR - heading.beside * u, size: heading.size * u, color: COLOR.cyan }],
    });
  }

  function addBezel() {
    const { beside, count, segmentLength, width, color, alpha, innerRing, arcLength } = RING.bezel;
    const radius = ringR + beside * u;
    const innerRadius = ringR + innerRing.beside * u;
    const segments = [];
    for (let i = 0; i < count; i++) {
      const angle = i * TAU / count;
      segments.push(arcPoints(radius, angle, angle + segmentLength(i), 6));
    }
    addLines(segments, { color, lineWidth: width, alpha, spin: -0.22 });
    addCircle(innerRadius, { lineWidth: 1, alpha: 0.5 });
    addLines(tickLines(innerRadius, innerRing.ticks), { lineWidth: 1, alpha: 0.45, spin: -0.3 });
    addThreeArcs(radius, arcLength, 8, { lineWidth: width, alpha: 0.95, glow: true, spin: 0.5 });
  }

  function addLevelArcs() {
    const { rows, first, step, count, base, height, dash, width, angle: angleOf } = RING.levels;
    [COLOR.blue, COLOR.orange].forEach((color, side) => {   // right, left
      for (let row = 0; row < rows; row++) {
        const radius = coreR * (first + row * step);
        const ticks = [];
        for (let i = 0; i < count; i++) {
          const angle = angleOf(i, side);
          const level = 0.25 + random() * 0.65;
          const outer = radius + coreR * base + level * coreR * height;
          ticks.push([polar(radius, angle), polar(outer, angle)]);
        }
        addLines(ticks, { color, lineWidth: width(row), dash: dash.map((length) => length * u) });
      }
    });
  }

  /** @param {{label: string, start: number, color: string, read: (stats: HelperStatus) => ?number}} gauge  start: the value shown
   *  until the helper answers  @param {number} position */
  function addGauge({ label, start, color, read }, position) {
    const { at, apart, width, dot, labelY, valueY, size } = RING.dials;
    const radius = RING.dials.radius * u;
    const [x, y] = polar(coreR * at, PI / 2 + (position - 1) * apart);
    const move = (/** @type {number[]} */ point) => [point[0] + x, point[1] + y];
    const valueArc = (/** @type {number} */ value) => arcPoints(radius, -PI / 2, -PI / 2 + TAU * value, 18).map(move);
    const percent = (/** @type {number} */ value) => Math.round(value * 100) + '%';
    const lines = [{ points: arcPoints(radius, 0, TAU, 24).map(move), alpha: 0.25 }, valueArc(start)];
    const texts = [
      { text: label, x, y: y + labelY * u, size: size * u, color },
      { text: percent(start), x, y: y + valueY * u, size: size * u, color: COLOR.dim },
    ];
    addPiece({
      update() {
        const stats = getHardware();
        const live = stats ? read(stats) : null;
        const value = clamp01(live != null && Number.isFinite(live) ? live : start);
        lines[1] = valueArc(value);
        texts[1].text = percent(value);
      },
      lines, color, lineWidth: width, glow: true, dots: [{ x, y, radius: dot * u, color }], texts,
    });
  }

  function addGauges() {
    [
      { label: 'GPU', start: 0.6, color: COLOR.orange, read: ({ gpu }) => gpu && gpu.load / 100 },
      { label: 'VRAM', start: 0.7, color: COLOR.orange, read: ({ gpu }) => gpu && gpu.mem_used / gpu.mem_total },
      { label: 'CPU', start: 0.3, color: COLOR.blue, read: (stats) => (stats.cpu_load || 0) / 100 },
    ].forEach(addGauge);
  }

  function addChevrons() {
    const { at, count, apart, shape } = RING.chevrons;
    const chevrons = [];
    for (let k = 0; k < count; k++) {
      const angle = -PI / 2 + (k - 1) * apart;
      const [x, y] = polar(coreR * at, angle);
      const cos = Math.cos(angle + PI / 2) * u;
      const sin = Math.sin(angle + PI / 2) * u;
      const points = shape.map(([px, py]) => [x + px * cos - py * sin, y + px * sin + py * cos]);
      chevrons.push({ points, alpha: 0.8 });
    }
    addPiece({ polys: chevrons });
  }

  function addCoreRings() {
    const { dashedRing, outerArcs, tickRing, innerArcs, spectrum } = RING;
    const dash = dashedRing.dash.map((length) => length * u);
    addCircle(coreR * dashedRing.at, { lineWidth: dashedRing.width, glow: true, dash, spin: 0.3 });
    addThreeArcs(coreR * outerArcs.at, outerArcs.length, 10, { lineWidth: outerArcs.width, glow: true, spin: 0.5 });
    addCircle(coreR * tickRing.at, { lineWidth: 1, alpha: 0.6 });
    addLines(tickLines(coreR * tickRing.at, tickRing.ticks), { lineWidth: 1, alpha: 0.7, spin: -0.45 });
    addThreeArcs(coreR * innerArcs.at, innerArcs.length, 8, { lineWidth: innerArcs.width, glow: true, spin: -0.6 });
    const spikes = [];
    for (let i = 0; i < spectrum.count; i++) {
      const angle = i / spectrum.count * TAU - PI / 2;
      const outer = coreR * spectrum.outer + random() * coreR * 0.12;
      spikes.push([polar(coreR * spectrum.inner, angle), polar(outer, angle)]);
    }
    addLines(spikes, { lineWidth: 2 });
    addCircle(coreR * spectrum.ring, { lineWidth: 3, glow: true });
  }

  function addCorePolygons() {
    addPolygon(coreR * RING.hexagons, 6, 0, { lineWidth: 2, spin: 0.2 });
    addPolygon(coreR * RING.hexagons, 6, PI / 6, { lineWidth: 2, spin: -0.2 });
    addPolygon(coreR * RING.triangles, 3, 0, { spin: 0.3 });
    addPolygon(coreR * RING.triangles, 3, PI / 3, { spin: -0.3 });
    addPolygon(coreR * RING.square, 4, PI / 4, { lineWidth: 1.2, spin: 0.25 });
    addCircle(coreR * RING.circle, { lineWidth: 1.8 });
    addArc(coreR * RING.openCircle.at, 0, RING.openCircle.length, 24, { lineWidth: 1.8, spin: 1.2 });
  }

  function addOrbits() {
    // dots with fading trails, every second one turns the other way
    const { count, trail, trailStep, radius, direction, period, isOrange, dotRadius } = RING.orbits;
    for (let k = 0; k < count; k++) {
      const color = isOrange(k) ? COLOR.orange : COLOR.cyan;
      const dots = [];
      for (let j = 0; j < trail; j++) {
        const [x, y] = polar(coreR * radius(k), -direction(k) * j * trailStep);
        dots.push({ x, y, radius: dotRadius(j) * u, alpha: 1 - j / trail, color });
      }
      addPiece({ dots, spin: direction(k) * 1000 / period(k) * 0.5 });
    }
  }

  function addInnerCore() {
    const { orangeArcs, redArc, crosshair } = RING;
    for (const start of [0, PI]) {
      addArc(coreR * orangeArcs.at, start, start + orangeArcs.length, 14,
        { color: COLOR.orange, lineWidth: orangeArcs.width, glow: true, spin: 1.4 });
    }
    addArc(coreR * redArc.at, 0, redArc.length, 20, { color: COLOR.red, lineWidth: redArc.width, glow: true, spin: -1 });
    addCircle(coreR * 0.3, { lineWidth: 2, alpha: 0.5 });
    addCircle(coreR * 0.55, { lineWidth: 2, alpha: 0.3 });
    addCircle(coreR * 0.8, { lineWidth: 2, alpha: 0.15 });
    const near = coreR * crosshair.inner;
    const far = coreR * crosshair.outer;
    addLines([[[-far, 0], [-near, 0]], [[near, 0], [far, 0]], [[0, -far], [0, -near]], [[0, near], [0, far]]]);
  }

  /** @type {Star[]} */
  const stars = [];
  for (let i = 0; i < STAR_COUNT; i++) stars.push({ angle: random() * TAU, spread: random(), phase: random() });

  // back to front: later pieces are drawn over earlier ones
  addBackdrop();
  addCompassRing();
  addBezel();
  addLevelArcs();
  addGauges();
  addChevrons();
  addCoreRings();
  addCorePolygons();
  addOrbits();
  addInnerCore();
  return { pieces, stars };
}
