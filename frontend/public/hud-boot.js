/* J.A.R.V.I.S. boot animation, part 2 (part 1, hud-boot-scene.js, builds the pieces): the core's parts fly in from all
   sides and assemble, the core lights up, then the panels of the real HUD are revealed one by one and the overlay fades
   out (about 6 s; a click skips it).
   Loaded by hud.html (not on phones) after the HUD's own scripts, and starts at once: it must cover the first paint.
   JarvisHud.bootHandOver (hud-shared.js) holds what the HUD leaves for it: the texts of its first frames, the brain, the point
   cloud, the wear. It draws with hud-draw.js, hud-brainview.js and hud-neural.js and reads the hardware status `hw` (hud-data.js)
   and HUD_CREDIT (hud.html).

   Timeline (seconds after start):
     0.0-2.0  pieces fly in (each starts at its own time)      1.5-3.0  status lines        2.4  HUD texts captured
     3.0-4.2  panels unroll (one every 0.12 s), wings at 3.3   3.1-4.1  core flash          4.2  brain assembles
     5.9      fade out (or on click)                                                         */
/** @typedef {(point: number[]) => [number, number, number]} Projector  a point of a piece on the screen, and its scale */
/** @typedef {number | 'wings'} RevealGroup  the panel (index) or the wings that reveal a text */
/** @typedef {Rect & {centerX: number, centerY: number, scale: number, turn: number}} BrainView */
/** @typedef {{arrived: number, remaining: number, startX: number, startY: number, x: number, y: number}} FlyingPoint  0..1 of
 *           the way from its start */
(function () {
  'use strict';
  const TIME = {
    textFill: 2.4, capture: 2.4,
    panels: 3.0, panelStagger: 0.12, panelUnroll: 0.45, logBar: 3.15,
    wings: 3.3, wingTexts: 3.4, domText: 3.4,
    flash: 3.1, burst: 3.4,
    brainShown: 4.1, brain: 4.2,
    status: 1.5, statusStep: 0.3,
    starsFade: 3.2, gridFade: 0.8,
    end: 5.9, last: 6.2,
  };
  const BRAIN_INTRO_SECONDS = 4;   // the shortest build-up hud-brain.js offers
  const FREEZE_FRAMES = 6;         // frames the HUD draws its panels without texts before its canvas is copied
  const TRAIL_DELAYS = [0.1, 0.05];
  const DECODE_SECONDS = 0.9;      // how long a text takes to turn from random characters into itself
  const COLOR = {
    cyan: '#19d3ff', orange: '#ff9a3d', dim: 'rgba(150,215,235,0.6)', blue: '#2b9bff', red: '#ff4d4d',
  };
  const CAPTURE = { COLLECTING: 'collecting', FREEZING: 'freezing', DONE: 'done' };
  /** @type {'wings'} */
  const WINGS = 'wings';           // reveal group of the texts in the wing areas (the others: a panel index)
  const TAU = Math.PI * 2;
  const random = Math.random;
  /** @param {number} v */
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  /** @param {number} p */
  const easeOut = (p) => 1 - Math.pow(1 - p, 3);
  /** @param {number} t  @param {number} start  @param {number} duration */
  const progress = (t, start, duration) => clamp01((t - start) / duration);

  /* ---------- overlay and layout ---------- */
  const overlay = document.createElement('div');
  overlay.id = 'bootOv';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:100;background:#02080c;cursor:pointer;transition:opacity .9s';
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%';
  overlay.appendChild(canvas);
  document.body.appendChild(overlay);

  const W = canvas.width = innerWidth;
  const H = canvas.height = innerHeight;
  const ctx = canvas.getContext('2d');
  const LAYOUT = JarvisHud.layout(W, H, window.HUDS.compact);
  const { u, cmp: compact, cx: CX, cy: CY, coreR } = LAYOUT;
  const ringR = coreR * JarvisRing.outer;
  const focal = H * 0.9;
  const PANELS = JarvisHud.panels(LAYOUT);
  const NETWORK = PANELS.findIndex((p) => p.id === 'network');
  const NEURAL = PANELS.findIndex((p) => p.id === 'neural');
  const WING_AREAS = compact ? null : wingAreas(JarvisHud.wings(LAYOUT, ringR));
  /** @param {number} i */
  const panelStart = (i) => TIME.panels + i * TIME.panelStagger;
  /** @param {number} t  @param {number} i */
  const panelProgress = (t, i) => easeOut(progress(t, panelStart(i), TIME.panelUnroll));

  /** @param {Wings} wing */
  function wingAreas(wing) {
    // left: core diagnostics graphs, right: fan bars; used to clip, reveal and group texts
    const y = wing.y0 - 40 * u;
    const h = 6 * wing.rh + 60 * u;
    const leftEnd = CX - ringR - 58 * u;
    const rightStart = CX + ringR + 58 * u;
    return {
      left: { x: wing.xl - 12, y, w: leftEnd - (wing.xl - 12), h },
      right: { x: rightStart, y, w: wing.xr + 12 - rightStart, h },
    };
  }

  // the inner area of the neural panel, where the brain cloud is drawn live
  function neuralInside() {
    const p = PANELS[NEURAL];
    return { x: p.x + 10 * u, y: p.y + 42 * u, w: p.w - 20 * u, h: p.h - 68 * u };
  }

  const { pieces, stars } = JarvisBootScene({
    W, u, coreR, ringR, focal, COLOR, random, getHardware: () => (hwOk ? hw : null),
  });

  /* ---------- status lines under the core: what is already running ---------- */
  const status = ['HELPER 8765 ... CHECKING', 'MODEL ... CHECKING', 'SERVER 8000 ... CHECKING', 'GPU ... CHECKING'];

  /** @param {HelperStatus} stats */
  function showHelperStatus(stats) {
    status[0] = 'HELPER 8765 ... OK';
    status[1] = stats.model ? 'MODEL ' + String(stats.model).slice(0, 28) + ' ... LOADED' : 'MODEL ... NONE LOADED';
    const gpuName = stats.gpu && stats.gpu.name;
    status[3] = gpuName
      ? 'GPU ' + String(gpuName).replace('NVIDIA GeForce ', '').slice(0, 24) + ' ... OK'
      : 'GPU ... NOT FOUND';
  }

  /** @param {unknown} error */
  function showHelperError(error) {
    // a network error means the helper is not running; anything else (HTTP status, broken JSON) is its own fault
    status[0] = 'HELPER 8765 ... ' + (error instanceof TypeError ? 'OFFLINE' : 'ERROR');
    status[1] = 'MODEL ... UNKNOWN';
    status[3] = 'GPU ... UNKNOWN';
  }

  async function askHelper() {
    try {
      showHelperStatus(await JarvisHud.helperJson(''));
    } catch (error) {
      showHelperError(error);
    }
  }

  async function askServer() {
    try {
      const response = await fetch('/v1/telemetry/stats');
      status[2] = 'SERVER 8000 ... ' + (response.ok ? 'OK' : 'ERROR');
    } catch {
      status[2] = 'SERVER 8000 ... OFFLINE';
    }
  }

  askHelper();
  askServer();

  /* ---------- drawing the pieces ---------- */
  const SCRAMBLE_CHARS = '01ABCDEF#$%&*+<>/=?XYZ';

  /** @param {string} value  @param {number} t  @param {number} start  @param {number} duration */
  function scramble(value, t, start, duration) {
    // text that "decodes" from random characters to value between start and start + duration
    const text = String(value);
    const done = progress(t, start, duration);
    if (done >= 1) return text;
    const readable = Math.floor(text.length * done);
    let result = text.slice(0, readable);
    for (let i = readable; i < text.length; i++) {
      result += text[i] === ' ' ? ' ' : SCRAMBLE_CHARS[Math.floor(random() * SCRAMBLE_CHARS.length)];
    }
    return result;
  }

  /** @param {Piece} piece  @param {number} t  @param {number} remaining  @returns {Projector} */
  function makeProjector(piece, t, remaining) {
    // piece coordinates -> screen [x, y, scale]; remaining: 1 = far away and rotated, 0 = in place
    const cosA = Math.cos(piece.rotX * remaining), sinA = Math.sin(piece.rotX * remaining);
    const cosB = Math.cos(piece.rotY * remaining), sinB = Math.sin(piece.rotY * remaining);
    const cosC = Math.cos(piece.rotZ * remaining), sinC = Math.sin(piece.rotZ * remaining);
    const spin = piece.spin * Math.max(0, t - piece.startAt - piece.flyTime);
    const cosS = Math.cos(spin), sinS = Math.sin(spin);
    const [centerX, centerY] = piece.center;
    return ([px, py]) => {
      const x = px * cosS - py * sinS - centerX;
      const y = px * sinS + py * cosS - centerY;
      const y1 = y * cosA, z1 = y * sinA;
      const x2 = x * cosB + z1 * sinB, z2 = -x * sinB + z1 * cosB;
      const x3 = x2 * cosC - y1 * sinC, y3 = x2 * sinC + y1 * cosC;
      const scale = focal / Math.max(focal * 0.15, focal + z2 + piece.fromZ * remaining);
      return [
        CX + (centerX + x3 + piece.fromX * remaining) * scale,
        CY + (centerY + y3 + piece.fromY * remaining) * scale,
        scale,
      ];
    };
  }

  /** @param {Projector} project  @param {number[][]} points */
  function projectPath(project, points) {
    points.forEach((point, i) => {
      const [x, y] = project(point);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
  }

  /** @param {Piece} piece  @param {Projector} project  @param {number} alpha */
  function drawPieceLines(piece, project, alpha) {
    // plain lines in one stroke, then the lines with their own colour or alpha
    const lines = piece.lines || [];
    const plain = lines.filter(Array.isArray);
    if (plain.length) {
      ctx.strokeStyle = piece.color;
      ctx.globalAlpha = alpha * piece.alpha;
      ctx.beginPath();
      plain.forEach((line) => projectPath(project, line));
      ctx.stroke();
    }
    lines.forEach((line) => {
      if (Array.isArray(line)) return;
      ctx.strokeStyle = line.color || piece.color;
      ctx.globalAlpha = alpha * piece.alpha * (line.alpha ?? 1);
      ctx.beginPath();
      projectPath(project, line.points);
      ctx.stroke();
    });
  }

  /** @param {Piece} piece  @param {Projector} project  @param {number} alpha  @param {number} fill */
  function drawPiecePolys(piece, project, alpha, fill) {
    // outlines first, filled once the piece is near its place
    (piece.polys || []).forEach((poly) => {
      ctx.beginPath();
      projectPath(project, poly.points);
      ctx.closePath();
      if (fill > 0) {
        ctx.globalAlpha = alpha * (poly.alpha ?? piece.alpha) * fill;
        ctx.fillStyle = poly.color || piece.color;
        ctx.fill();
      }
      if (fill < 1) {
        ctx.globalAlpha = alpha * 0.6 * (1 - fill);
        ctx.strokeStyle = poly.color && poly.color.startsWith('#') ? poly.color : COLOR.cyan;
        ctx.lineWidth = u;
        ctx.stroke();
      }
    });
  }

  /** @param {Piece} piece  @param {Projector} project  @param {number} alpha */
  function drawPieceDots(piece, project, alpha) {
    (piece.dots || []).forEach((dot) => {
      const [x, y, scale] = project([dot.x, dot.y]);
      ctx.globalAlpha = alpha * (dot.alpha ?? 1);
      ctx.fillStyle = dot.color || piece.color;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(0.5, dot.radius * scale), 0, TAU);
      ctx.fill();
    });
  }

  /** @param {Piece} piece  @param {Projector} project  @param {number} alpha  @param {number} fill  @param {number} t */
  function drawPieceTexts(piece, project, alpha, fill, t) {
    (piece.texts || []).forEach((label) => {
      const [x, y, scale] = project([label.x, label.y]);
      ctx.globalAlpha = alpha * (0.2 + 0.8 * fill);
      ctx.fillStyle = label.color || piece.color;
      ctx.font = JarvisHud.textFont(Math.max(4, label.size * scale));
      ctx.textAlign = 'center';
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(label.turn || 0);
      ctx.fillText(scramble(label.text, t, piece.startAt + piece.flyTime, DECODE_SECONDS), 0, 0);
      ctx.restore();
    });
  }

  /** @param {Piece} piece  @param {number} t  @param {boolean} isGhost */
  function drawPiece(piece, t, isGhost) {
    // one piece at time t: flies in rotated and far away, then spins in place; a ghost is a faint motion trail
    if (t < piece.startAt) return;
    const flown = progress(t, piece.startAt, piece.flyTime);
    const fill = progress(t, TIME.textFill, 1);
    const project = makeProjector(piece, t, 1 - easeOut(flown));
    const alpha = Math.min(1, flown * 4) * (0.35 + 0.65 * fill) * (isGhost ? 0.2 : 1);
    ctx.setLineDash(piece.dash || []);
    ctx.lineWidth = piece.lineWidth * u * (0.4 + 0.6 * fill);
    ctx.shadowColor = piece.color;
    ctx.shadowBlur = piece.glow && fill > 0.5 && !isGhost ? 10 * u : 0;
    drawPieceLines(piece, project, alpha);
    ctx.setLineDash([]);
    ctx.shadowBlur = 0;
    if (isGhost) return;
    drawPiecePolys(piece, project, alpha, fill);
    drawPieceDots(piece, project, alpha);
    drawPieceTexts(piece, project, alpha, fill, t);
  }

  /** @param {number} t */
  function drawPieces(t) {
    const zoom = 1.08 - 0.08 * easeOut(progress(t, TIME.starsFade, 0.8));
    ctx.save();
    ctx.translate(CX, CY);
    ctx.scale(zoom, zoom);
    ctx.translate(-CX, -CY);
    pieces.forEach((piece) => {
      if (piece.update) piece.update();
      if (t < piece.startAt + piece.flyTime) TRAIL_DELAYS.forEach((delay) => drawPiece(piece, t - delay, true));
      drawPiece(piece, t, false);
    });
    ctx.restore();
  }

  /* ---------- title, stars, core flash, status ---------- */
  /** @param {number} alpha */
  function drawTitle(alpha) {
    const y = H * 0.04;
    ctx.globalAlpha = alpha;
    ctx.font = JarvisHud.titleFont(36 * u);
    ctx.textAlign = 'center';
    ctx.fillStyle = COLOR.orange;
    ctx.shadowColor = COLOR.orange;
    ctx.shadowBlur = 14 * u;
    ctx.fillText('J   .   A   .   R   .   V   .   I   .   S   .', CX, y);
    ctx.shadowBlur = 0;
    drawTitleMeaning(CX, y + 47 * u, ctx);
    ctx.textAlign = 'center';
    ctx.font = JarvisHud.textFont(9 * u);
    ctx.fillStyle = 'rgba(180,230,255,.6)';
    ctx.fillText(HUD_CREDIT, CX, y + 59 * u);
    ctx.globalAlpha = 1;
  }

  /** @param {number} t */
  function drawStars(t) {
    const fade = 1 - progress(t, TIME.starsFade, 0.6);
    if (fade <= 0) return;
    ctx.fillStyle = COLOR.cyan;
    stars.forEach((star) => {
      const depth = (star.phase + t * 0.25) % 1;
      const distance = depth * depth * W * 0.45 * (0.3 + star.spread);
      const size = u * (2 + depth * 4);
      ctx.globalAlpha = fade * 0.7 * depth;
      ctx.fillRect(CX + Math.cos(star.angle) * distance, CY + Math.sin(star.angle) * distance * 0.6, size, size);
    });
  }

  /** @param {number} t */
  function drawCoreGlow(t) {
    // the core lights up and pulses
    const strength = progress(t, TIME.flash, 0.4);
    const pulse = 0.5 + 0.5 * Math.sin((t - TIME.burst) * 7);
    const radius = coreR * 0.46;
    const glow = ctx.createRadialGradient(CX, CY, 0, CX, CY, radius);
    glow.addColorStop(0, 'rgba(255,255,255,' + (0.6 + 0.2 * pulse) * strength + ')');
    glow.addColorStop(0.4, 'rgba(25,211,255,' + 0.4 * strength + ')');
    glow.addColorStop(1, 'rgba(25,211,255,0)');
    ctx.globalAlpha = 1;
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(CX, CY, radius, 0, TAU);
    ctx.fill();
  }

  /** @param {number} t */
  function drawCoreBurst(t) {
    // white flash and an orange shock ring
    const spread = progress(t, TIME.burst, 0.7);
    ctx.globalAlpha = (1 - spread) * 0.9;
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(CX, CY, coreR * 0.35 * (1 + spread * 2), 0, TAU);
    ctx.fill();
    ctx.globalAlpha = 1 - spread;
    ctx.strokeStyle = COLOR.orange;
    ctx.lineWidth = 3 * u;
    ctx.beginPath();
    ctx.arc(CX, CY, coreR * (0.4 + spread * 5), 0, TAU);
    ctx.stroke();
  }

  /** @param {number} t */
  function drawStatusLines(t) {
    const size = Math.round(14 * u);
    ctx.font = JarvisHud.textFont(size);
    ctx.textAlign = 'center';
    ctx.fillStyle = COLOR.cyan;
    status.forEach((line, i) => {
      const start = TIME.status + i * TIME.statusStep;
      if (t <= start) return;
      ctx.globalAlpha = progress(t, start, 0.2) * (1 - progress(t, TIME.panels, 0.3));
      ctx.fillText('> ' + line, CX, CY + ringR + 90 * u + i * size * 1.5);
    });
  }

  /* ---------- hand-over to the real HUD ---------- */
  const handOver = JarvisHud.bootHandOver;
  const log = document.getElementById('log');
  const bar = document.getElementById('bar');
  const chatElements = [log, bar].filter(Boolean);
  let captureState = CAPTURE.COLLECTING;
  let freezeCount = 0;
  /** @type {?HTMLCanvasElement} */
  let snapshot = null;      // copy of the HUD canvas without texts
  /** @type {TextRecord[]} */
  let collected = [];       // the texts of the HUD's last frame
  /** @type {{rec: TextRecord, group: RevealGroup}[]} */
  let textReveal = [];      // every text with the panel or wing that reveals it
  /** @type {?Float32Array} */
  let mapDelays = null;     // seconds until each map dot appears
  /** @type {?number[][]} */
  let brainSeeds = null;    // four random numbers per brain point
  /** @type {?{node: any, key: string, text: string}[]} */
  let domTexts = null;      // the page texts being decoded, with their original
  let brainStarted = false;
  let waveStarted = false;
  let done = false;

  handOver.texts = new Map();
  chatElements.forEach((element) => {
    element.style.zIndex = '101';
    element.style.clipPath = 'inset(100% 0 0 0)';
  });
  const background = document.createElement('div');   // the page background, faded in behind the panels
  copyPageBackground();
  overlay.insertBefore(background, canvas);

  function copyPageBackground() {
    const body = getComputedStyle(document.body);
    const root = getComputedStyle(document.documentElement);
    const image = body.backgroundImage !== 'none' ? body : root;
    background.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;opacity:0';
    background.style.backgroundColor =
      (body.backgroundColor === 'rgba(0, 0, 0, 0)' ? root : body).backgroundColor;
    ['backgroundImage', 'backgroundSize', 'backgroundPosition', 'backgroundRepeat'].forEach((name) => {
      background.style[name] = image[name];
    });
  }

  /** @param {Rect} rect  @param {number} x  @param {number} y */
  const isInside = (rect, x, y) => x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;

  /** @param {TextRecord} rec */
  function revealGroup(rec) {
    // which panel (index) or wing reveals this text, or null for texts outside all of them
    const panel = PANELS.findIndex((p) => isInside({ x: p.x - 4, y: p.y - 4, w: p.w + 8, h: p.h + 12 }, rec.x, rec.y));
    if (panel >= 0) return panel;
    const inWing = WING_AREAS && Object.values(WING_AREAS).some((area) => isInside(area, rec.x, rec.y));
    return inWing ? WINGS : null;
  }

  /** @param {number} t */
  function captureHud(t) {
    // 1. collect the texts the HUD draws; 2. at TIME.capture ask the HUD to draw without texts for a few frames;
    // 3. copy its canvas
    if (captureState === CAPTURE.COLLECTING) {
      if (handOver.texts && handOver.texts.size) {
        collected = Array.from(handOver.texts.values());
        handOver.texts.clear();
      }
      if (t >= TIME.capture && collected.length) {
        handOver.texts = null;
        handOver.active = true;
        captureState = CAPTURE.FREEZING;
      }
    } else if (captureState === CAPTURE.FREEZING && ++freezeCount >= FREEZE_FRAMES) {
      copyHudCanvas();
      handOver.active = false;
      captureState = CAPTURE.DONE;
    }
  }

  function copyHudCanvas() {
    snapshot = document.createElement('canvas');
    snapshot.width = hudCanvas.width;
    snapshot.height = hudCanvas.height;
    snapshot.getContext('2d').drawImage(hudCanvas, 0, 0);
    textReveal = collected.map((rec) => ({ rec, group: revealGroup(rec) })).filter(({ group }) => group !== null);
  }

  /** @param {number} t */
  function drawGrid(t) {
    // background glow and grid, outside the panels (the panels come from the HUD snapshot)
    const alpha = progress(t, TIME.panels, TIME.gridFade);
    background.style.opacity = String(alpha);
    if (alpha <= 0) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    PANELS.forEach((p) => ctx.rect(p.x - 6, p.y - 6, p.w + 12, p.h + 12));
    if (WING_AREAS) Object.values(WING_AREAS).forEach((area) => ctx.rect(area.x, area.y, area.w, area.h));
    ctx.clip('evenodd');
    ctx.globalAlpha = alpha;
    drawGlowAndGrid(ctx, LAYOUT, '25,211,255');
    ctx.restore();
  }

  /** @param {number} x  @param {number} y  @param {number} w  @param {number} h */
  function drawSnapshotPart(x, y, w, h) {
    const ratio = snapshot.width / W;
    ctx.drawImage(snapshot, x * ratio, y * ratio, w * ratio, h * ratio, x, y, w, h);
  }

  /** @param {Panel} panel  @param {number} index  @param {number} t */
  function drawPanel(panel, index, t) {
    // unrolls from the top with a bright edge
    const shown = panelProgress(t, index);
    if (shown <= 0) return;
    const frame = { x: panel.x - 6, y: panel.y - 6, w: panel.w + 12, h: (panel.h + 12) * shown };
    ctx.save();
    ctx.globalAlpha = 1;
    if (index === NEURAL) {   // its inner area stays open: the brain is drawn there live
      const inside = neuralInside();
      ctx.beginPath();
      ctx.rect(frame.x, frame.y, frame.w, frame.h);
      ctx.rect(inside.x, inside.y, inside.w, inside.h);
      ctx.clip('evenodd');
    }
    drawSnapshotPart(frame.x, frame.y, frame.w, frame.h);
    ctx.restore();
    if (shown >= 1) return;
    ctx.globalAlpha = 0.9 * (1 - shown);
    ctx.fillStyle = COLOR.cyan;
    ctx.fillRect(panel.x, panel.y + panel.h * shown, panel.w, 2 * u);
  }

  /** @param {number} t */
  function drawWings(t) {
    // the wings open sideways from the core
    const shown = easeOut(progress(t, TIME.wings, 0.7));
    if (shown <= 0) return;
    const { left, right } = WING_AREAS;
    ctx.globalAlpha = 1;
    drawSnapshotPart(left.x + left.w * (1 - shown), left.y, left.w * shown, left.h);
    drawSnapshotPart(right.x, right.y, right.w * shown, right.h);
  }

  /** @param {number} t */
  function drawMapDots(t) {
    // the world map's dots appear west to east while the network panel unrolls
    const dots = handOver.mapDots;
    if (!dots || !dots.length) return;
    if (!mapDelays) mapDelays = Float32Array.from(dots, ([lon]) => (lon + 180) / 360 * 0.9 + random() * 0.4);
    const panel = PANELS[NETWORK];
    const area = JarvisHud.mapArea(panel, u);
    const start = panelStart(NETWORK) + 0.3;
    const size = 0.4 * u;
    const bottom = panel.y - 6 + (panel.h + 12) * panelProgress(t, NETWORK);
    ctx.globalAlpha = 0.38;
    ctx.fillStyle = COLOR.cyan;
    ctx.beginPath();
    dots.forEach(([lon, lat], i) => {
      if (t < start + mapDelays[i]) return;
      const y = area.top + (area.latTop - lat) / (area.latTop - area.latBottom) * area.h;
      if (y <= bottom) ctx.rect(area.x + (lon + 180) / 360 * area.w, y, size, size);
    });
    ctx.fill();
  }

  /** @param {TextRecord} rec  @param {RevealGroup} group  @param {number} t */
  function textTiming(rec, group, t) {
    // when a captured text starts to decode, and whether its panel is already unrolled that far
    if (group === WINGS) return { start: TIME.wingTexts + 0.1 + Math.abs(rec.x - CX) / W * 0.8, isUncovered: true };
    const panel = PANELS[group];
    return {
      start: panelStart(group) + 0.3 + clamp01((rec.y - panel.y) / panel.h) * 0.6,
      isUncovered: rec.y < panel.y - 2 + (panel.h + 12) * panelProgress(t, group),
    };
  }

  /** @param {number} t */
  function drawRevealedTexts(t) {
    // the HUD's texts, decoded line by line while their panel unrolls
    textReveal.forEach(({ rec, group }) => {
      const { start, isUncovered } = textTiming(rec, group, t);
      if (t < start || !isUncovered) return;
      const isClock = /^\d\d:\d\d:\d\d$/.test(rec.text);
      const text = isClock ? new Date().toLocaleTimeString('en-GB') : rec.text;
      ctx.globalAlpha = Math.min(1, (t - start) * 3) * (rec.alpha ?? 1);
      ctx.fillStyle = rec.color;
      ctx.font = rec.font;
      ctx.textAlign = rec.align;
      ctx.fillText(scramble(text, t, start, DECODE_SECONDS), rec.x, rec.y);
    });
  }

  /* ---------- the neural core's point cloud (made by hud-neural.js) flies together inside its panel ---------- */
  /** @param {number[]} point  @param {number[]} seed  @param {number} t  @param {BrainView} view */
  function placeBrainPoint(point, seed, t, view) {
    // spirals from a random spot of the panel to its place in the slowly turning cloud
    const arrived = progress(t, TIME.brain + seed[0] * 0.5, 0.85);
    const near = easeOut(arrived);
    const remaining = 1 - near;
    const [turnedX, turnedY] = turnPoint(point, view.turn);
    const dx = turnedX * view.scale;
    const dy = -turnedY * view.scale;
    const swirl = (seed[3] - 0.5) * 7 * remaining;
    const cos = Math.cos(swirl), sin = Math.sin(swirl);
    const startX = view.x + seed[1] * view.w;
    const startY = view.y + seed[2] * view.h;
    return {
      arrived,
      remaining,
      startX,
      startY,
      x: startX * remaining + (view.centerX + dx * cos - dy * sin) * near,
      y: startY * remaining + (view.centerY + dx * sin + dy * cos) * near,
    };
  }

  /** @returns {BrainView} */
  function brainView() {
    const panel = PANELS[NEURAL];
    return {
      ...neuralInside(),
      centerX: panel.x + panel.w / 2,
      centerY: panel.y + panel.h * 0.5,
      scale: neuralScale(panel) * 1.03,
      turn: handOver.neuralPose ? handOver.neuralPose.rot : 0,
    };
  }

  /** @param {BrainView} view  @param {number} strength */
  function drawBrainGlow(view, strength) {
    const { centerX, centerY, scale } = view;
    const glow = ctx.createRadialGradient(centerX, centerY, 0, centerX, centerY, scale * 1.3);
    glow.addColorStop(0, 'rgba(25,211,255,' + 0.1 * strength + ')');
    glow.addColorStop(1, 'rgba(25,211,255,0)');
    ctx.globalAlpha = 1;
    ctx.fillStyle = glow;
    ctx.fillRect(view.x, view.y, view.w, view.h);
  }

  /** @param {FlyingPoint[]} points */
  function drawBrainTrails(points) {
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    points.forEach(({ arrived, remaining, startX, startY, x, y }) => {
      if (arrived <= 0 || arrived >= 1) return;
      ctx.moveTo(x, y);
      ctx.lineTo(x + (startX - x) * 0.12 * remaining, y + (startY - y) * 0.12 * remaining);
    });
    ctx.stroke();
  }

  /** @param {FlyingPoint[]} points  @param {number[][]} edges  @param {number} alpha */
  function drawBrainEdges(points, edges, alpha) {
    if (alpha <= 0) return;
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    edges.forEach(([i, j]) => {
      const from = points[i], to = points[j];
      if (!from || !to) return;
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
    });
    ctx.stroke();
  }

  /** @param {FlyingPoint[]} points */
  function drawBrainPoints(points) {
    ctx.fillStyle = COLOR.cyan;
    points.forEach(({ arrived, x, y }, i) => {
      if (arrived <= 0) return;
      const isInnerCore = i >= INNER_CORE_START;
      const size = (isInnerCore ? 2.6 : 2.2) * u;
      ctx.globalAlpha = Math.min(1, arrived * 4) * (isInnerCore ? 1 : 0.75);
      ctx.fillRect(x - size / 2, y - size / 2, size, size);
    });
  }

  /** @param {RunningWave} wave */
  function drawNeuralWave(wave) {
    // the HUD under this overlay goes on drawing the wave; here it starts as a line and builds itself up
    if (!waveStarted) wave.restart();
    waveStarted = true;
    const { x, y, w, h } = neuralInside();
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 1;
    ctx.drawImage(wave.canvas, x, y, w, h);
    ctx.restore();
  }

  /** @param {number} t */
  function drawBrain(t) {
    if (handOver.neuralWave) {
      if (t >= TIME.brainShown) drawNeuralWave(handOver.neuralWave);
      return;
    }
    const cloud = handOver.neuralCloud;
    if (!cloud || t < TIME.brainShown) return;
    if (!brainSeeds) brainSeeds = cloud.points.map(() => [random(), random(), random(), random()]);
    const view = brainView();
    const points = cloud.points.map((point, i) => placeBrainPoint(point, brainSeeds[i], t, view));
    ctx.save();
    ctx.beginPath();
    ctx.rect(view.x, view.y, view.w, view.h);
    ctx.clip();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = COLOR.cyan;
    ctx.lineWidth = u;
    drawBrainGlow(view, progress(t, TIME.brain, 1.2));
    drawBrainTrails(points);
    drawBrainEdges(points, cloud.edges, progress(t, TIME.brain + 0.8, 0.6) * 0.3);
    drawBrainPoints(points);
    ctx.restore();
  }

  /* ---------- the real chat log and input bar unroll too, their texts decoding like the panels' ---------- */
  function collectDomTexts() {
    const texts = [];
    chatElements.forEach((element) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (node.nodeValue.trim()) texts.push({ node, key: 'nodeValue', text: node.nodeValue });
      }
    });
    /** @type {?HTMLInputElement} */
    const input = bar && bar.querySelector('input[type=text]');
    if (input && input.placeholder) texts.push({ node: input, key: 'placeholder', text: input.placeholder });
    return texts;
  }

  /** @param {HTMLElement} element  @param {number} shown */
  function unrollElement(element, shown) {
    if (element) element.style.clipPath = 'inset(' + (100 * (1 - shown)).toFixed(1) + '% 0 0 0)';
  }

  /** @param {number} t */
  function revealChatAndBar(t) {
    unrollElement(log, easeOut(progress(t, TIME.panels, TIME.panelUnroll)));
    unrollElement(bar, easeOut(progress(t, TIME.logBar, 0.4)));
    if (t <= TIME.wings) return;
    if (!domTexts) domTexts = collectDomTexts();
    domTexts.forEach(({ node, key, text }) => { node[key] = scramble(text, t, TIME.domText, 1.0); });
  }

  function restoreHud() {
    captureState = CAPTURE.DONE; // the animation runs on while it fades out: it must not take the texts away again
    handOver.active = false;
    handOver.texts = null;
    if (domTexts) domTexts.forEach(({ node, key, text }) => { node[key] = text; });
    chatElements.forEach((element) => { element.style.clipPath = ''; });
    setTimeout(() => chatElements.forEach((element) => { element.style.zIndex = ''; }), 600);
  }

  /* ---------- frame loop ---------- */
  /** @param {number} t */
  function drawHandOver(t) {
    captureHud(t);
    if (captureState !== CAPTURE.DONE) return;
    if (snapshot) {
      PANELS.forEach((panel, i) => drawPanel(panel, i, t));
      if (WING_AREAS) drawWings(t);
    }
    drawMapDots(t);
    drawBrain(t);
    drawRevealedTexts(t);
    if (!done) revealChatAndBar(t);
  }

  /** @param {number} t */
  function drawCore(t) {
    // hud-brain.js builds its brain above this overlay; without WebGL the ring pieces and a flash take its place
    const neural = handOver.webglBrain;
    if (!neural) {
      drawPieces(t);
      if (t > TIME.flash) drawCoreGlow(t);
      if (t > TIME.burst) drawCoreBurst(t);
      return;
    }
    if (brainStarted) return;
    brainStarted = true;
    neural.canvas.style.zIndex = '101';
    neural.intro(BRAIN_INTRO_SECONDS);
  }

  /** @param {number} t */
  function drawFrame(t) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, W, H);
    drawGrid(t);
    drawStars(t);
    drawCore(t);
    drawStatusLines(t);
    if (handOver.drawWear) handOver.drawWear(ctx, W, H);
    drawTitle(progress(t, 0, 0.5));
    drawHandOver(t);
    ctx.globalAlpha = 1;
  }

  function finish() {
    if (done) return;
    done = true;
    restoreHud();
    overlay.style.transition = 'opacity .4s';
    overlay.style.pointerEvents = 'none';
    overlay.style.opacity = '0';
    setTimeout(() => {
      overlay.remove();
      if (handOver.webglBrain) handOver.webglBrain.canvas.style.zIndex = '1';
    }, 500);
  }

  const startedAt = performance.now();

  /** @param {number} now */
  function tick(now) {
    if (!overlay.isConnected) return;
    const t = (now - startedAt) / 1000;
    try {
      drawFrame(Math.min(t, TIME.last));
    } catch (error) {
      console.error('boot animation stopped:', error);
      finish();   // never leave the HUD covered
      return;
    }
    if (t >= TIME.end) finish();
    requestAnimationFrame(tick);
  }

  overlay.addEventListener('click', finish);
  requestAnimationFrame(tick);
})();
