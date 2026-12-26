/* The phone layout (narrow upright screens): brain, title and state on their own canvas #pcv, full screen with the first tap,
   and the hint how to put the page on the Home Screen. */
/* exported drawPhone, startPhonePage */
const PHONE_FONT = 'px Consolas,monospace';
const PHONE_POINTS = 120;
const openedAsApp = Boolean(
  window.navigator.standalone || matchMedia('(display-mode: fullscreen),(display-mode: standalone)').matches,
);

const phone = {
  canvas: /** @type {HTMLCanvasElement} */ (document.getElementById('pcv')),
  /** @type {CanvasRenderingContext2D} */
  c: null, // its 2D context, set with the first frame
  topMargin: 0, // opened from the Home Screen icon, iOS blurs the first pixels under the clock
  started: 0,
  lastFrame: 0,
  rotation: 0,
  activity: 0,
  signal: 0,
  pulse: 0,
  /** @type {?ReturnType<typeof phoneCloud>} */
  cloud: null,
  cx: 0,
  cy: 0,
  radius: 0,
};

/* the old brain: points on a flattened ball, each with a random start for the intro */
function phoneCloud() {
  const points = [];
  const starts = [];
  for (let i = 0; i < PHONE_POINTS; i++) {
    const height = 1 - (2 * (i + 0.5)) / PHONE_POINTS;
    const ring = Math.sqrt(1 - height * height);
    const angle = i * 2.399963; // golden angle: spreads the points evenly
    const fold = 1 + 0.07 * Math.sin(5 * angle + 3 * height);
    const x = Math.cos(angle) * ring * 1.08 * fold;
    const y = height * 0.78 * fold;
    const z = Math.sin(angle) * ring * 0.92 * fold;
    points.push([x + (x >= 0 ? 0.07 : -0.07), y < -0.45 ? -0.45 + (y + 0.45) * 0.5 : y, z]);
    /** @param {number} range */
    const spread = (range) => (Math.random() * 2 - 1) * range;
    starts.push({ from: [spread(1.8), spread(2), spread(1.8)], delay: Math.random() });
  }
  return { points, starts, edges: nearestEdges(points, 3) };
}

/** @param {number} t */
function startPhone(t) {
  phone.c = phone.canvas.getContext('2d');
  phone.started = t;
  phone.lastFrame = t;
  phone.topMargin = navigator.standalone || matchMedia('(display-mode: standalone)').matches ? 24 : 0;
  document.documentElement.style.setProperty('--pt', phone.topMargin + 'px');
  phone.cloud = phoneCloud();
  phone.canvas.addEventListener('click', ({ clientX, clientY }) => {
    if (Math.hypot(clientX - phone.cx, clientY - phone.cy) < phone.radius * 1.5) toggleVoice();
  });
}

/** @param {number} value */
const easeOut = (value) => 1 - Math.pow(1 - clamp01(value), 3);

/** @param {number} W  @param {number} H */
function clearPhone(W, H) {
  const { canvas, c } = phone;
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.round(W * scale);
  const height = Math.round(H * scale);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  c.setTransform(scale, 0, 0, scale, 0, 0);
  c.globalAlpha = 1;
  c.fillStyle = '#02060b';
  c.fillRect(0, 0, W, H);
}

/** @param {number} t  @param {number} soundLevel */
function movePhone(t, soundLevel) {
  const seconds = Math.min(0.1, Math.max(0, (t - phone.lastFrame) / 1000));
  phone.lastFrame = t;
  phone.activity += (activityTarget(t, soundLevel) - phone.activity) * 0.1;
  phone.rotation += seconds * (0.25 + phone.activity * 1.8);
  phone.pulse += seconds * (1.5 + phone.activity * 4);
  phone.signal += seconds * (0.4 + phone.activity * 1.2);
}

/* Places the brain or, without WebGL, the rings between the header and the chat box in phone.cx, cy and radius.
   Returns {size, labelY}: edge of the brain's square picture and the line below for the label. */
/** @param {number} W  @param {number} H  @param {boolean} hasBrain */
function layoutPhone(W, H, hasBrain) {
  const top = 115 + phone.topMargin;
  const logTop = H - 64 - (H * 0.24 - 17); // same height as #log in the styles of hud.html
  const gap = logTop - top;
  phone.cx = W / 2;
  if (!hasBrain) {
    phone.radius = Math.max(40, Math.min(W * 0.26, (gap - 56) / 2.95));
    phone.cy = top + gap / 2 - 24;
    return { size: 0, labelY: phone.cy + phone.radius * 1.22 * 1.2 + 16 };
  }
  const size = Math.round(Math.max(120, Math.min(W, gap - 58))); // room below for the label, version, tokens and trash
  phone.radius = size / 3;
  phone.cy = top + size / 2;
  return { size, labelY: phone.cy + size / 2 + 10 };
}

/** @param {number} W  @param {number} H  @param {number} seconds */
function drawPhoneGlow(W, H, seconds) {
  const { c, cx, cy, radius, activity } = phone;
  const glow = c.createRadialGradient(cx, cy, 0, cx, cy, radius * 1.8);
  glow.addColorStop(0, 'rgba(25,211,255,' + (0.07 + activity * 0.1) * easeOut(seconds / 1.2) + ')');
  glow.addColorStop(1, 'rgba(25,211,255,0)');
  c.fillStyle = glow;
  c.fillRect(0, 0, W, H);
}

/** @param {string} color  @param {number} seconds */
function drawPhoneRings(color, seconds) {
  const { c, rotation, activity } = phone;
  const radius = phone.radius * 1.22;
  const progress = easeOut((seconds - 0.15) / 1.3);
  /** @param {number} r  @param {number} from  @param {number} to  @param {number} alpha  @param {number} lineWidth */
  const ring = (r, from, to, alpha, lineWidth) => {
    c.globalAlpha = alpha;
    c.lineWidth = lineWidth;
    c.beginPath();
    c.arc(0, 0, r, from, to);
    c.stroke();
  };
  c.save();
  c.translate(phone.cx, phone.cy);
  c.strokeStyle = color;
  for (let k = 0; k < 3; k++) {
    const start = rotation * 0.6 + k * 2.0944;
    ring(radius, start, start + 1.35 * progress, 0.75, 2.4);
  }
  ring(radius, 0, PI * 2 * progress, 0.28, 1);
  c.setLineDash([3, 7]);
  ring(radius * 0.9, -rotation * 0.8, -rotation * 0.8 + PI * 2 * progress, 0.45, 1);
  c.setLineDash([]);
  c.strokeStyle = COLOR.orange;
  ring(radius * 1.08, -PI / 2 - activity * PI, -PI / 2 + activity * PI, 0.85 * progress, 3);
  c.strokeStyle = color;
  c.lineWidth = 1;
  c.globalAlpha = 0.5 * progress;
  for (let k = 0; k < 48; k++) {
    const angle = (k * PI) / 24;
    const inner = radius * 1.14;
    const outer = inner + (k % 4 === 0 ? 7 : 3.5);
    line(Math.cos(angle) * inner, Math.sin(angle) * inner, Math.cos(angle) * outer, Math.sin(angle) * outer, c);
  }
  c.restore();
}

/** @param {number} t  @param {string} color  @param {number} seconds  since the start  @param {number} soundLevel */
function drawPhoneCloud(t, color, seconds, soundLevel) {
  const { c, cloud, activity, pulse, signal } = phone;
  const scale = phone.radius * 0.92 * (1 + 0.04 * Math.sin(t / 900) + soundLevel * 0.08);
  const points = cloud.points.map((target, i) => {
    const { from, delay } = cloud.starts[i];
    const arrived = easeOut((seconds - 0.45 - delay * 0.9) / 0.9);
    const now = target.map((value, axis) => value * arrived + from[axis] * (1 - arrived));
    const [x, y, , size] = turnPoint(now, phone.rotation, -1.5);
    return { x: phone.cx + x * scale, y: phone.cy - y * scale, size, arrived };
  });
  const edgeAlpha = easeOut((seconds - 1.5) / 0.9);
  c.save();
  c.globalCompositeOperation = 'lighter';
  cloud.edges.forEach(([from, to], i) => {
    const a = points[from];
    const b = points[to];
    const nearness = (a.size + b.size) / 2;
    c.strokeStyle = color;
    c.lineWidth = 0.7 + 0.7 * nearness;
    c.globalAlpha = edgeAlpha * 0.55 * edgeGlow(nearness, pulse, i, activity);
    line(a.x, a.y, b.x, b.y, c);
    if (!firesPulse(i, activity)) return;
    const part = (signal + i * 0.37) % 1;
    c.globalAlpha = edgeAlpha * 0.8;
    c.fillStyle = i % 7 === 0 ? COLOR.orange : '#ffffff';
    dot(a.x + (b.x - a.x) * part, a.y + (b.y - a.y) * part, Math.max(0.5, 1.2 + nearness), c);
  });
  points.forEach(({ x, y, size, arrived }, i) => {
    const flicker = nodeFlicker(pulse * 1.3, i);
    c.globalAlpha = Math.min(1, 0.45 + 0.5 * size * flicker + 0.2) * 0.8 * arrived;
    c.fillStyle = i % 9 === 0 ? COLOR.orange : color;
    dot(x, y, Math.max(0.4, (1.2 + 1.8 * size * size) * (1 + 0.6 * flicker * activity)), c);
  });
  c.restore();
  c.globalAlpha = 1;
}

/** The title types itself, then the line below grows; returns the font size.
 *  @param {number} W  @param {string} color  @param {number} seconds */
function drawPhoneTitle(W, color, seconds) {
  const { c, topMargin } = phone;
  const title = 'J . A . R . V . I . S .';
  c.font = 20 + PHONE_FONT;
  const size = Math.min(22, (20 * (W - 172)) / c.measureText(title).width);
  const letters = Math.floor(title.length * clamp01((seconds - 0.9) / 0.9));
  c.font = size + PHONE_FONT;
  c.textAlign = 'left';
  c.textBaseline = 'middle';
  c.fillStyle = color;
  c.shadowColor = color;
  c.shadowBlur = 8;
  c.fillText(title.slice(0, letters), W / 2 - c.measureText(title).width / 2, 24 + topMargin);
  c.shadowBlur = 0;
  const half = W * 0.38 * easeOut((seconds - 1.2) / 0.8);
  c.strokeStyle = color;
  c.globalAlpha = 0.35;
  c.lineWidth = 1;
  line(W / 2 - half, 44 + topMargin, W / 2 + half, 44 + topMargin, c);
  return size;
}

/** @param {number} W  @param {number} y  @param {string} color  @param {number} size  @param {number} seconds */
function drawPhoneLabel(W, y, color, size, seconds) {
  const { c } = phone;
  const label = { idle: 'TAP BRAIN TO TALK', listening: 'LISTENING', thinking: 'THINKING', speaking: 'SPEAKING' };
  c.font = Math.max(11, size * 0.55) + PHONE_FONT;
  c.textAlign = 'center';
  c.fillStyle = color;
  c.globalAlpha = 0.75 * easeOut((seconds - 2.5) / 0.6);
  c.fillText(label[voiceState], W / 2, y);
  c.globalAlpha = 1;
  if (seconds >= 2.6) return;
  const greeting = 'Connecting to Jarvis...';
  const letters = Math.min(greeting.length, Math.floor(seconds * 16));
  const cursor = letters < greeting.length && Math.floor(seconds * 6) % 2 ? '_' : '';
  c.fillStyle = COLOR.green;
  c.shadowColor = COLOR.green;
  c.shadowBlur = 6;
  c.globalAlpha = 0.9 * (seconds < 2 ? 1 : Math.max(0, 1 - (seconds - 2) / 0.6));
  c.fillText(greeting.slice(0, letters) + cursor, W / 2, y);
  c.shadowBlur = 0;
  c.globalAlpha = 1;
}

/** @param {number} t  @param {number} W  @param {number} H  @param {Sound} sound */
function drawPhone(t, W, H, sound) {
  if (!phone.c) startPhone(t);
  const color = STATE_COLOR[voiceState];
  const seconds = (t - phone.started) / 1000;
  clearPhone(W, H);
  movePhone(t, sound.soundLevel);
  const isFirstBrain = JarvisHud.bootHandOver.webglBrain === undefined && !brainLosses;
  const brain = ensureBrain(sound.frameRateLimit);
  const { size, labelY } = layoutPhone(W, H, Boolean(brain));
  if (brain) placeBrain(brain, phone.cx, phone.cy, size, sound);
  if (brain && isFirstBrain && window.HUDS.intro) brain.intro(4);
  drawPhoneGlow(W, H, seconds);
  if (!brain) {
    drawPhoneRings(color, seconds);
    drawPhoneCloud(t, color, seconds, sound.soundLevel);
  }
  const titleSize = drawPhoneTitle(W, color, seconds);
  drawPhoneLabel(W, labelY, color, titleSize, seconds);
}

/* ---------- full screen with the first tap (browsers allow it only after one) ---------- */
function enterFullscreen() {
  document.removeEventListener('pointerdown', enterFullscreen, true);
  const page = document.documentElement;
  const request = page.requestFullscreen || page.webkitRequestFullscreen;
  if (!request || document.fullscreenElement || document.webkitFullscreenElement) return;
  // older browsers return nothing instead of a promise
  Promise.resolve(request.call(page, { navigationUI: 'hide' })).catch(() => {}); // not allowed here: stays in the browser
}

/* ---------- Add to Home Screen button with a short guide, until it was used or closed once ---------- */
const HOME_SCREEN_KEY = 'jvA2hs';

function offerHomeScreen() {
  let installPrompt = null; // only some browsers can install the page themselves
  addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installPrompt = event;
  });
  const button = document.createElement('button');
  button.id = 'a2hs';
  button.title = 'Add to Home Screen (fullscreen)';
  button.setAttribute('aria-label', 'Add to Home Screen');
  button.innerHTML =
    '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="4"/>' +
    '<path d="M12 8v8M8 12h8"/></svg>';
  const shareIcon =
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="#ff9a3d" stroke-width="2" ' +
    'style="vertical-align:-2px"><path d="M12 15V3M8 7l4-4 4 4M5 11v9h14v-9"/></svg>';
  const guide = document.createElement('div');
  guide.id = 'a2hsP';
  guide.innerHTML =
    '<b>ADD TO HOME SCREEN</b><div>Jarvis then opens fullscreen from its own icon.</div><ol>' +
    `<li>Tap <i>Share</i> ${shareIcon} (Firefox: menu, then <i>Share</i>)</li>` +
    '<li>Choose <i>Add to Home Screen</i>, then <i>Add</i></li>' +
    '<li>Open <i>JARVIS</i> from the new icon and log in once</li></ol><button>GOT IT</button>';
  const finish = () => {
    JarvisHud.writeStorage(HOME_SCREEN_KEY, '1');
    button.remove();
    guide.remove();
  };
  button.onclick = () => {
    if (installPrompt) {
      installPrompt.prompt();
      installPrompt.userChoice.then(finish, finish);
      return;
    }
    guide.style.display = guide.style.display === 'block' ? 'none' : 'block';
  };
  guide.querySelector('button').onclick = finish;
  document.body.append(button, guide);
}

function startPhonePage() {
  if (openedAsApp) return;
  if (document.documentElement.classList.contains('phn')) document.addEventListener('pointerdown', enterFullscreen, true);
  if (JarvisHud.isPhone(innerWidth, innerHeight) && !JarvisHud.readStorage(HOME_SCREEN_KEY)) offerHomeScreen();
}
