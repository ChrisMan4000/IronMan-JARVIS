/* The drawing loop: measures the sound, chooses the layout and draws all panels in order. Loaded last of the drawing scripts. */
/* exported startFrames */
const MAX_FPS = 30; // until the settings are read; phones keep it
const NO_GPU_FPS = 12;
let frameRateLimit = MAX_FPS;
let fps = 60; // measured
let soundLevel = 0; // 0..1, follows the microphone or the voice; without sound a slow movement
let lastDraw = 0;
/** @type {?Uint8Array<ArrayBuffer>} */
let frequencyBins = null;
let lastDrawingError = '';
/** @type {?{x: number, y: number, radius: number}} */
let ringArea = null; // where a click switches the voice

/** Reads the sound that is heard now into frequencyBins and moves soundLevel; returns the bins or null.
 *  @param {number} t  @param {?SoundSource} analyser */
function measureSound(t, analyser) {
  let target = 0.05 + 0.03 * Math.sin(t / 900);
  if (analyser) {
    if (!frequencyBins || frequencyBins.length !== analyser.frequencyBinCount) {
      frequencyBins = new Uint8Array(analyser.frequencyBinCount);
    }
    analyser.getByteFrequencyData(frequencyBins);
    target = frequencyBins.subarray(0, 64).reduce((sum, value) => sum + value, 0) / 64 / 255;
  } else if (voiceState === 'thinking') {
    target = 0.25 + 0.15 * Math.sin(t / 180);
  }
  soundLevel += (target - soundLevel) * 0.25;
  return analyser ? frequencyBins : null;
}

/** @param {string} name  @param {boolean} on */
function setPageClass(name, on) {
  const { classList } = document.documentElement;
  if (classList.contains(name) !== on) classList.toggle(name, on);
}

/** @param {number} W  @param {number} H */
function chooseLayout(W, H) {
  const layout = JarvisHud.layout(W, H);
  const compactChanged = useLayout(layout);
  window.PHN = JarvisHud.isPhone(W, H);
  setPageClass('cmp', layout.cmp);
  setPageClass('phn', window.PHN);
  if (compactChanged) placeModelControls(); // the panel under it has another width now
  return layout;
}

/** The brain replaces the whole ring; without WebGL the old ring is drawn.
 *  @param {Frame} f  @param {Layout} layout */
function drawCore(f, layout) {
  const wings = JarvisHud.wings(layout, f.core.ringR);
  const brain = ensureBrain(f.frameRateLimit);
  g.setLineDash([]);
  g.globalAlpha = 1;
  if (brain) placeBrain(brain, f.cx, f.cy, Math.round(layout.coreR * JarvisRing.outer * 1.03 * 2.6), f);
  else drawRingBackground(f);
  drawBaseline(f, wings);
  drawWings(f, wings);
  if (!brain) drawRing(f);
  g.shadowBlur = 0;
  g.globalAlpha = 1;
  g.setLineDash([]);
}

/** The texts that stay free of scratches: core, clock and temperature.
 *  @param {Layout} layout  @param {Panel} clockPanel  @param {Panel} weatherPanel */
function readableAreas(layout, clockPanel, weatherPanel) {
  const upperPart = (/** @type {Panel} */ { x, y, w, h }) => [x + w * 0.04, y + h * 0.1, w * 0.8, h * 0.3];
  return [[layout.cx, layout.cy, layout.coreR], upperPart(clockPanel), upperPart(weatherPanel)];
}

/**
 * @typedef {object} Sound  what the drawings follow
 * @property {number} soundLevel  0..1  @property {number} frameRateLimit  pictures per second
 *
 * @typedef {object} FrameParts  one picture of the desktop layout
 * @property {number} t  time in ms  @property {number} W  @property {number} H  window
 * @property {number} cx  @property {number} cy  centre of the core
 * @property {?SoundSource} analyser  the sound that is heard now
 * @property {?Uint8Array} bins  its loudness per frequency  @property {number} fps  measured
 * @property {string} rgb  colour of the voice state as "r,g,b"  @property {string} color  @property {string} dim  for lines and texts
 * @property {boolean} compact  @property {ReturnType<typeof updateBreath>} core  the breathing core
 * @typedef {FrameParts & Sound} Frame
 */
/** @param {number} t  @param {Layout} layout  @param {?SoundSource} analyser  @param {?Uint8Array} bins */
function drawDesktop(t, layout, analyser, bins) {
  const { W, H, cx, cy } = layout;
  frameRateLimit = noGpu ? NO_GPU_FPS : window.HUDS.fps;
  const rgb = STATE_RGB[voiceState];
  /** @type {Frame} */
  const f = {
    t, W, H, cx, cy, analyser, bins, soundLevel, frameRateLimit, fps, rgb,
    color: STATE_COLOR[voiceState],
    dim: 'rgba(' + rgb + ',0.6)',
    compact: layout.cmp,
    core: updateBreath(t, layout.coreR, soundLevel),
  };
  ringArea = { x: cx, y: cy, radius: f.core.ringR + JarvisRing.disc.beside * u };
  const panel = Object.fromEntries(JarvisHud.panels(layout).map((p) => [p.id, p]));
  g.clearRect(0, 0, W, H);
  g.shadowBlur = 0;
  drawGlowAndGrid(g, layout, rgb);
  drawCore(f, layout);
  drawTitle(f);
  drawHardware(f, panel.hardware);
  drawDiagnostics(f, panel.diagnostics);
  drawCoreStatus(f, panel.core);
  drawAudio(f, panel.biometric);
  drawClock(f, panel.chrono);
  drawWeather(f, panel.atmospherics);
  drawMap(f, panel.network);
  drawCosts(f, panel.stream);
  drawNeural(f, panel.neural);
  if (window.HUDS.wear) drawWearOverHud(readableAreas(layout, panel.chrono, panel.atmospherics));
}

/** An error in one frame must not stop the page; the same one is reported once.  @param {() => void} draw */
function drawSafely(draw) {
  try {
    draw();
  } catch (error) {
    if (String(error) !== lastDrawingError) console.error('HUD drawing:', error);
    lastDrawingError = String(error);
  }
}

/** @param {number} t */
function frame(t) {
  requestAnimationFrame(frame);
  if (t - lastDraw < 1000 / frameRateLimit - 3) return;
  fps += (1000 / Math.max(1, t - lastDraw) - fps) * 0.05;
  lastDraw = t;
  const layout = chooseLayout(innerWidth, innerHeight);
  const analyser = voiceLevelSource();
  const bins = measureSound(t, analyser);
  drawSafely(() => {
    if (window.PHN) drawPhone(t, layout.W, layout.H, { soundLevel, frameRateLimit });
    else drawDesktop(t, layout, analyser, bins);
  });
}

/* ---------- a click on the ring switches the voice ---------- */
const onRing = (/** @type {MouseEvent} */ { clientX, clientY }) =>
  ringArea !== null && Math.hypot(clientX - ringArea.x, clientY - ringArea.y) <= ringArea.radius;

function startFrames() {
  hudCanvas.style.cursor = 'default';
  hudCanvas.onmousemove = (event) => {
    hudCanvas.style.cursor = onRing(event) ? 'pointer' : 'default';
  };
  hudCanvas.onclick = (event) => {
    if (onRing(event)) toggleVoice();
  };

  requestAnimationFrame(frame);
}
