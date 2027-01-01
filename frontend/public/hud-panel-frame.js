/* The worn metal frame around the boxes of the settings panel (class jvrug): a canvas behind the content of the element. The same
   idea as the panel frames of hud-draw.js, but painted lighter, for text at a fixed size instead of the unit u. */
/* exported panelFrame */
const panelFrame = (() => {
  'use strict';
  /** @typedef {{ctx: CanvasRenderingContext2D, width: number, height: number, cut: number,
   *   outline: (inset: number) => number[][]}} FrameShape  cut: size of the two cut corners */
  const { random } = Math;
  /** @param {number} limit */
  const randomInt = (limit) => Math.floor(random() * limit);
  const BORDER_COLOR = 'rgb(60,190,235)';
  /** @param {number} alpha */
  const tint = (alpha) => 'rgba(60,190,235,' + alpha + ')';

  /** @param {HTMLElement} element */
  function frameCanvas(element) {
    /** @type {?HTMLCanvasElement} */
    let canvas = element.querySelector(':scope>canvas.jvbx');
    if (!canvas) {
      canvas = /** @type {HTMLCanvasElement} */ (JarvisHud.newElement('canvas', 'jvbx'));
      element.prepend(canvas);
    }
    return canvas;
  }

  /** @param {HTMLElement} element */
  function draw(element) {
    const canvas = frameCanvas(element);
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    if (!width || !height) return;   // not visible yet
    const ratio = devicePixelRatio || 1;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    const ctx = canvas.getContext('2d');
    ctx.scale(ratio, ratio);
    const cut = Math.min(12, height / 4);   // the two cut corners
    /** @param {number} inset  @returns {number[][]} */
    const outline = (inset) => [
      [cut + inset, inset], [width - inset, inset], [width - inset, height - cut - inset],
      [width - cut - inset, height - inset], [inset, height - inset], [inset, cut + inset],
    ];
    const frame = { ctx, width, height, cut, outline };
    drawSurface(frame);
    drawBevel(frame);
    drawBorder(frame);
    if (height > 140) drawRuler(frame);
    if (width > 260 && height > 60) drawBarcode(frame);
  }

  /** @param {CanvasRenderingContext2D} ctx  @param {number} height  @param {string} from  @param {string} to */
  function verticalGradient(ctx, height, from, to) {
    const gradient = ctx.createLinearGradient(0, 0, 0, height);
    gradient.addColorStop(0, from);
    gradient.addColorStop(1, to);
    return gradient;
  }

  /** @param {FrameShape} frame */
  function drawSurface({ ctx, width, height, outline }) {
    // dark glass with a shine, scan lines, noise, stains and scratches
    tracePath(ctx, outline(1));
    ctx.fillStyle = verticalGradient(ctx, height, 'rgba(16,36,50,.94)', 'rgba(4,11,17,.96)');
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.fillStyle = verticalGradient(ctx, height * 0.35, 'rgba(255,255,255,.05)', 'rgba(255,255,255,0)');
    ctx.fillRect(0, 0, width, height * 0.35);
    ctx.fillStyle = 'rgba(255,255,255,.025)';
    for (let y = 0; y < height; y += 3) ctx.fillRect(0, y, width, 1);
    for (let i = 0; i < width * height / 260; i++) {
      const isLight = random() < 0.5;
      ctx.fillStyle = isLight ? 'rgba(200,235,255,' + random() * 0.1 + ')' : 'rgba(0,0,0,' + random() * 0.25 + ')';
      ctx.fillRect(random() * width, random() * height, random() * 1.6, random() * 1.6);
    }
    for (let left = 1 + randomInt(3); left > 0; left--) drawStain(ctx, random() * width, random() * height);
    ctx.strokeStyle = 'rgba(190,225,240,.12)';
    ctx.lineWidth = 0.6;
    for (let left = randomInt(3); left > 0; left--) drawScratch(ctx, random() * width, random() * height);
    ctx.restore();
  }

  /** @param {CanvasRenderingContext2D} ctx  @param {number} x  @param {number} y */
  function drawStain(ctx, x, y) {
    const radius = 20 + random() * 60;
    const stain = ctx.createRadialGradient(x, y, 0, x, y, radius);
    stain.addColorStop(0, 'rgba(150,190,210,.05)');
    stain.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = stain;
    ctx.fillRect(x - radius, y - radius, 2 * radius, 2 * radius);
  }

  /** @param {CanvasRenderingContext2D} ctx  @param {number} x  @param {number} y */
  function drawScratch(ctx, x, y) {
    const length = 15 + random() * 50;
    const angle = random() * 6.3;
    tracePath(ctx, [[x, y], [x + Math.cos(angle) * length, y + Math.sin(angle) * length * 0.3]], false);
    ctx.stroke();
  }

  /** @param {FrameShape} frame */
  function drawBevel({ ctx, width, height, cut }) {
    // light from the upper left, shadow at the lower right
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,.08)';
    tracePath(ctx, [[3, height - 4], [3, cut + 3], [cut + 3, 3], [width - 4, 3]], false);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,.6)';
    tracePath(ctx, [[width - 3, 4], [width - 3, height - cut - 3], [width - cut - 3, height - 3], [4, height - 3]], false);
    ctx.stroke();
  }

  /** @param {CanvasRenderingContext2D} ctx  @param {number[]} from  @param {number[]} to */
  function drawWornLine(ctx, [x1, y1], [x2, y2]) {
    // slightly shaky, with small gaps
    const steps = Math.max(1, Math.floor(Math.hypot(x2 - x1, y2 - y1) / 7));
    let isDrawing = false;
    ctx.beginPath();
    for (let step = 0; step <= steps; step++) {
      const x = x1 + (x2 - x1) * step / steps + (random() - 0.5) * 0.9;
      const y = y1 + (y2 - y1) * step / steps + (random() - 0.5) * 0.9;
      if (random() < 0.03 && step) {
        isDrawing = false;
        continue;
      }
      if (isDrawing) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      isDrawing = true;
    }
    ctx.stroke();
  }

  /** @param {FrameShape} frame */
  function drawBorder({ ctx, outline }) {
    ctx.save();
    ctx.strokeStyle = tint(0.16);
    ctx.translate(3, -2);   // a faint double image of the border
    tracePath(ctx, outline(1));
    ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = BORDER_COLOR;
    ctx.lineWidth = 1.1;
    ctx.globalAlpha = 0.85;
    const corners = outline(0.5);
    corners.forEach((corner, i) => drawWornLine(ctx, corner, corners[(i + 1) % corners.length]));
    ctx.globalAlpha = 0.22;
    tracePath(ctx, outline(5));
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  /** @param {FrameShape} frame */
  function drawRuler({ ctx, height, cut }) {
    ctx.fillStyle = tint(0.4);
    for (let y = cut + 14; y < height - cut - 10; y += 11) ctx.fillRect(6, y, y % 55 < 11 ? 6 : 3, 1);
  }

  /** @param {FrameShape} frame */
  function drawBarcode({ ctx, width, height, cut }) {
    const left = width - cut - 120;
    ctx.fillStyle = tint(0.3);
    let x = left;
    for (let i = 0; i < 34; i++) {
      const bar = random() < 0.4 ? 2 : 1;
      ctx.fillRect(x, height - 12, bar, 6);
      x += bar + 1 + randomInt(2);
    }
    ctx.font = JarvisHud.textFont(7);
    ctx.fillStyle = tint(0.4);
    ctx.fillText('AOI-' + (1000 + randomInt(9000)) + ' // CFG', left, height - 16);
  }

  const drawAll = () => /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.jvrug')).forEach(draw);

  return { draw, drawAll };
})();
