/* The shape of the core ring, for the two scripts that draw it: hud-ring.js (the ring of the HUD without WebGL) and
   hud-boot-scene.js (its parts flying in). Radii named `at`, `inner`, `outer`, `first`, `step`, `from` and `height` are parts of
   the core's radius; `beside` is a distance from the big ring in units u, like all lengths and line widths. Angles in radians,
   0 = right, clockwise. */
/* exported JarvisRing */
/** @typedef {{count: number, length: number, majorEvery?: number, majorLength?: number}} Ticks */
const JarvisRing = (function () {
  'use strict';
  const PI = Math.PI;
  const THIRD = 2.094; // a third of a turn

  /** the start angles of three arcs around the core */
  const thirds = [0, THIRD, 2 * THIRD];

  /** The four letters and between them the degrees; angle is where the label stands before the compass turns.
   *  @type {{text: string, angle: number, isLetter: boolean}[]} */
  const compassLabels = [];
  for (let k = 0; k < 12; k++) {
    const isLetter = k % 3 === 0;
    const text = isLetter ? 'ESWN'[k / 3] : String((k * 30 + 90) % 360).padStart(3, '0');
    compassLabels.push({ text, angle: (k * PI) / 6, isLetter });
  }

  return {
    outer: 2.1, // the big ring
    disc: { beside: 20, color: 'rgba(0,8,14,0.55)' },
    grid: { circles: 10, step: 0.22, rays: 24, from: 0.2 },
    compass: {
      secondRing: { beside: 22 },
      /** @type {Ticks} */ ticks: { count: 120, length: 6, majorEvery: 5, majorLength: 11 },
      /** @type {Ticks} */ marks: { count: 12, length: 18 },
      labels: compassLabels,
      letters: { beside: 44, size: 16, baseline: 5 },
      degrees: { beside: 40, size: 11, baseline: 4 },
      /** triangle above the ring: [across, height over the ring]; the heading stands above it */
      pointer: [[-8, 40], [8, 40], [0, 26]],
      heading: { beside: 52, size: 15 },
    },
    bezel: {
      beside: -16, count: 40, width: 9, color: 'rgb(200,225,240)', alpha: 0.28,
      /** @param {number} index */
      segmentLength: (index) => 0.08 + 0.05 * Math.sin(index * 2.3),
      arcLength: 0.35,
      innerRing: { beside: -30, /** @type {Ticks} */ ticks: { count: 180, length: -6 } },
    },
    /* rows of level bars on each side of the core */
    levels: {
      rows: 4, first: 1.45, step: 0.12, count: 44, base: 0.015, height: 0.085, dash: [3, 2],
      /** @param {number} row */
      width: (row) => 5 - row * 0.7,
      /** @param {number} index  @param {number} side  0 = right, 1 = left */
      angle: (index, side) => (index / 43 - 0.5) * 1.7 + side * PI,
    },
    dials: { at: 1.64, apart: 0.3, radius: 15, width: 5, dot: 5, labelY: 34, valueY: 47, size: 10 },
    chevrons: { at: 1.64, count: 3, apart: 0.3, shape: [[-7, -6], [7, -6], [0, 8]] },
    dashedRing: { at: 1.38, width: 2, dash: [6, 10] },
    outerArcs: { at: 1.3, length: 1.3, width: 4 },
    tickRing: { at: 1.22, /** @type {Ticks} */ ticks: { count: 90, length: -5 } },
    innerArcs: { at: 1.14, length: 0.9, width: 3 },
    spectrum: { count: 96, inner: 0.86, outer: 0.91, ring: 0.82 },
    hexagons: 0.74,
    square: 0.66,
    triangles: 0.58,
    circle: 0.64,
    openCircle: { at: 0.45, length: 4 },
    orbits: {
      count: 7, trail: 10, trailStep: 0.07,
      /** @param {number} k */
      radius: (k) => 0.3 + k * 0.07,
      /** @param {number} k  1 = clockwise */
      direction: (k) => (k % 2 ? -1 : 1),
      /** @param {number} k  time of the orbit in ms per radian, before the speed of the breath */
      period: (k) => 700 + k * 180,
      /** @param {number} k */
      isOrange: (k) => k % 3 === 0,
      /** @param {number} j  position in the trail, 0 = in front */
      dotRadius: (j) => Math.max(0.5, 3.2 - j * 0.25),
    },
    orangeArcs: { at: 0.26, length: 2, width: 5 },
    redArc: { at: 0.2, length: 4, width: 3 },
    crosshair: { inner: 0.3, outer: 0.8 },
    thirds,
  };
})();
