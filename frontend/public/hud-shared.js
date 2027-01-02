/* The contract between the HUD's scripts. Loaded first, in <head>. hud.html is only the frame of the page: its scripts are classic
   scripts that share their top-level names, loaded in this order:
   hud-shared (this file), hud-settings-model, hud-settings-store, hud-version, hud-text, hud-webgl, hud-brain, hud-terrain,
   hud-wave | hud-home (optional) | hud-log, hud-voice, hud-chat, hud-data, hud-weather-data, hud-models, hud-approvals, hud-draw,
   hud-ring-shape, hud-brainview, hud-ring, hud-panels, hud-map, hud-neural, hud-phone, hud-history, hud-frame | hud-local (optional),
   hud-weather, hud-token-counter, hud-panel-frame, hud-settings, hud-chatterbox-voices, hud-smart-home, hud-voice2,
   hud-voice-settings, hud-mood, hud-talk, hud-start | hud-boot-scene, hud-boot.

   Loading a script only defines things and builds its elements. Polls, timers and listeners begin in the start function of each
   script, and hud-start.js calls these in order. Only the boot animation starts itself, because it must cover the first paint.
   A top-level variable is changed only by the script that declares it; the others read it or call a function of that script.
   Names on `window` are for scripts that run in their own function and for names that may be missing (optional or failed script):
   callers of the second kind check for them first.

   ---------- window.JarvisHud ----------
   JarvisHud.layout(W, H, compact)  the panel layout for a window size (hud-frame.js draws it, hud-boot.js reveals it);
                               compact: wide panels without the wing graphs. Default: the COMPACT setting, and always below 2.8:1
   JarvisHud.panels(layout)    the nine panel rectangles {id, x, y, w, h}, in the boot reveal order
   JarvisHud.wings(layout, ringR)  the two graph wings left and right of the core ring (ringR: the ring's current radius)
   JarvisHud.mapArea(panel, u) where the world map sits inside the network panel
   JarvisHud.helperUrl(path)   the hardware helper's address: direct on this PC, /helper through the LAN gateway (port 8443)
   JarvisHud.wakeUrl(path)     the same for the wake-word service
   JarvisHud.voiceUrl(path)    the same for the live voice engine
   JarvisHud.helperJson(path)  asks the hardware helper; throws when it refuses or fails, with its reason as the message. An answer
                               {ok: false, text} is no failure: its text is what the user is told
   JarvisHud.helperAnswer(path)   the same, but an answer with an `error` field is returned (/m/list reports old errors there)
   JarvisHud.overGateway       true on a page served by the LAN gateway (phone): its services and its microphone work differently
   JarvisHud.routeDirectRequests()   changes window.fetch, for hud-local.js only; called once in hud.html
   JarvisHud.isPhone(W, H)     whether a window of this size gets the phone layout
   JarvisHud.readStorage(key), writeStorage(key, value)   localStorage that never throws (blocked in private windows)
   JarvisHud.newElement(tag, className, text)   a new page element, not yet in the page
   JarvisHud.addStyleSheet(css)   adds the styles of one script to the page
   JarvisHud.confirmClick(button, showArmed, ms, action)   a button that asks first and acts on the second click

   JarvisHud.bootHandOver      what the drawing scripts leave here for the boot animation (the only state in JarvisHud):
     texts    Map "x,y" -> TextRecord while hud-boot.js collects the texts the HUD draws, else null
     active   true while hud-boot.js copies the HUD canvas: the HUD then draws its panels without texts and map dots
     mapDots  the world map's dots ([lon, lat]), set while active and kept for the boot animation
     webglBrain   the WebGL brain (hud-brain.js), made by hud-brainview.js with the first frame:
                  undefined = not tried yet, null = no WebGL here, object = running
     neuralCloud  the point cloud {points, edges} of the NEURAL CORE panel, made by hud-neural.js
     neuralPose   its current rotation {rot, ...}, updated by hud-neural.js every frame
     neuralWave   the WebGL wave (hud-wave.js) that replaces the cloud on a PC with a graphics card, made by hud-neural.js:
                  undefined = not tried yet, null = not possible here, object = running
     drawWear(ctx, W, H)  paints the HUD's scratches and dust over another canvas (set by hud-draw.js)

   Extension hooks (used by the private hud-local.js; any number of handlers):
   JarvisHud.onAsk(fn)         fn(text) runs before a chat message is sent; returning true means "handled, do not send"
   JarvisHud.onLogLine(fn)     fn(className) runs after every status line ('sys') and every answer of a shortcut ('jarvis'); not after
                               the user's own lines and not after answers of the language model

   ---------- other window names, by the file that sets them ----------
   hud.html                    HUDS (HudSettings, saved in ~/.openjarvis/hud-settings.json)
   hud-settings-model.js       JarvisSettingsModel: names, types, defaults and rules of the settings
   hud-settings-store.js       JarvisSettings {set(key, value), onChange(fn), reset(), sync(), ...}: changes, saves and announces them
   hud-version.js              HUD_VERSION, HUD_DATE
   hud-home.js, hud-data.js    HOME_CFG {name, lat, lon, tz}: the installer's file, else London
   hud-log.js                  add(className, text): one line in the chat log
   hud-voice.js                jvVoice {toggle, isOn, onChange(fn), setBackend(backend)}
   hud-ring-shape.js           JarvisRing: sizes and angles of the ring around the core
   hud-panels.js               WXBTN, WXBOX: places of the weather DETAILS button and box
   hud-frame.js                PHN: true in the phone layout
   hud-weather.js              WXD: the weather details are open; jvWeatherDetails(on): opens or closes them; JarvisWeatherModel: the
                               texts, scales and series of the details
   hud-settings.js             JarvisPanel (SettingsPanel): what the scripts that add a part to the settings panel build it with
   hud-voice2.js               jvQvKind(): kind of the chosen voice or null, jvQvLive(): the live voice is chosen and connected
   hud-mood.js                 jvMoodMsg(message), jvMoodHeard(mood), jvMoodClip(blob), jvMoodTag(text, mood)
   hud-webgl.js                JarvisGl: shader and texture helpers for both WebGL pictures
   hud-brain.js                JarvisBrain(canvas, options), JarvisBrainModel: the numbers behind the picture
   hud-terrain.js              VoiceTerrain(canvas), JarvisTerrainModel: the same
   hud-boot-scene.js           JarvisBootScene(env)
*/
/**
 * @typedef {'idle'|'listening'|'thinking'|'speaking'} VoiceState
 *
 * @typedef {{x: number, y: number, w: number, h: number}} Rect  @typedef {Rect & {id: string}} Panel
 *
 * @typedef {object} Layout  every length in CSS pixels
 * @property {number} W  @property {number} H  window size  @property {number} u  one unit: H / 1440
 * @property {boolean} cmp  compact: wide panels, no wing graphs
 * @property {number} pw  panel width  @property {number} gap  between two columns  @property {number} m  margin of the window
 * @property {number} L1  @property {number} L2  @property {number} R1  @property {number} R2  left edges of the four columns
 * @property {number} top  @property {number} h1  first row on the left  @property {number} y2  @property {number} h2  second row
 * @property {number} h3  @property {number} hcs  height of clock and costs  @property {number} wy  @property {number} wh  weather
 * @property {number} my0  @property {number} mh0  network panel
 * @property {number} cx  @property {number} cy  centre of the core  @property {number} coreR  its resting radius
 *
 * @typedef {object} Wings  the graphs left and right of the core ring
 * @property {number} xl  @property {number} xr  outer ends  @property {number} gl  @property {number} gr2  inner ends
 * @property {number} x0  @property {number} wl  left graphs  @property {number} x1  @property {number} wr  right bars
 * @property {number} y0  first row  @property {number} rh  row height
 *
 * @typedef {{left: number, width: number, x: number, top: number, w: number, h: number, latTop: number, latBottom: number}} MapArea
 *   left and width: the inner panel; x, top, w, h: the map in it
 *
 * @typedef {{text: string, x: number, y: number, size: number, color: string | CanvasGradient, align: CanvasTextAlign,
 *   alpha: number, font: string}} TextRecord
 *
 * @typedef {object} SoundSource  the sound that is heard now: an AnalyserNode, or the live engine's imitation of one
 * @property {number} frequencyBinCount  @property {number} fftSize
 * @property {(bins: Uint8Array<ArrayBuffer>) => void} getByteFrequencyData
 * @property {(samples: Float32Array<ArrayBuffer>) => void} getFloatTimeDomainData
 * @property {(samples: Uint8Array<ArrayBuffer>) => void} getByteTimeDomainData
 * @property {() => ?number[]} [bands]  the real loudness per frequency band in dB, only of the live engine
 *
 * @typedef {object} VoiceBackend  a live voice engine
 * @property {() => boolean} active  @property {() => Promise<boolean>} listen  false: left to the recorded voice
 * @property {(text: string, style?: string) => Promise<?{interrupted: boolean}>} speak  null: left to the recorded voice
 * @property {() => void} stop  ends the answer that is spoken now  @property {(text: string) => void} ask
 *
 * @typedef {{name: string, load: number, temp: number, power: number, mem_used: number, mem_total: number, fan: ?number}} GpuStatus
 *
 * @typedef {{lat: number, lon: number, n: number, j?: number, city?: string, country?: string, org?: string}} Connection
 *           n: number of connections to this place, j: those of Jarvis
 *
 * @typedef {object} HelperStatus  Answer of the hardware helper (tools/hwstats.py) on GET /
 * @property {number} cpu_load  percent
 * @property {?GpuStatus} gpu
 * @property {{down_pct: number, up_pct: number, down_mbps: number, up_mbps: number, link_mbps: number}} [net]
 * @property {{used: number, total: number}} [ram]  MB
 * @property {?{name: string, rpm: number}[]} [fans]  null: LibreHardwareMonitor is not running
 * @property {Connection[]} [conns]
 * @property {{ppm: number, date: string}} [co2]
 * @property {{web?: number, doc?: number, web_links?: {at: number, urls: string[]}}} [tools]  when each tool last ran (seconds)
 * @property {string} [model]  @property {number} [model_gb]  @property {{accuracy: ?number}} [bench]
 */
const JarvisHud = (function () {
  'use strict';
  /** @type {((text: string) => boolean)[]} */
  const askHandlers = [];
  /** @type {((className: string) => void)[]} */
  const logLineHandlers = [];
  const MAP_LAT_TOP = 84;      // the world map shows latitudes 84 N ... 58 S (no Antarctica)
  const MAP_LAT_BOTTOM = -58;

  const compactSetting = () => Boolean(window.HUDS && window.HUDS.compact === true);

  /** @param {number} W  @param {number} H  @param {boolean} [compact]  @returns {Layout} */
  function layout(W, H, compact = compactSetting()) {
    const cmp = compact || W / H < 2.8;   // screens narrower than 2.8:1 get wider panels and no wing graphs
    const pw = W * (cmp ? 0.16 : 0.11), gap = W * (cmp ? 0.008 : 0.01), m = W * (cmp ? 0.01 : 0.015);
    const top = H * 0.07, h1 = H * 0.56, y2 = top + h1 + H * 0.02, h2 = H * 0.93 - y2;
    const L1 = m, L2 = m + pw + gap, R2 = W - m - pw, R1 = W - m - 2 * pw - gap;
    const h3 = H * 0.26, hcs = h3 * 0.88, wy = top + hcs + H * 0.02, wh = 2 * h3 - hcs, my0 = wy + wh + H * 0.02, mh0 = H * 0.93 - my0;
    const cx = W / 2, cy = H * 0.40, coreR = Math.min(H * 0.115, W * 0.06);   // the core: its centre and resting radius
    return { W, H, u: H / 1440, cmp, pw, gap, m, top, h1, y2, h2, L1, L2, R1, R2, h3, hcs, wy, wh, my0, mh0, cx, cy, coreR };
  }

  /** @param {Layout} L  @param {number} ringR  @returns {Wings} */
  function wings(L, ringR) {
    const u = L.u;
    const xl = L.L2 + L.pw + 30 * u, xr = L.R1 - 30 * u;                  // outer ends of the wings
    const gl = L.cx - ringR - 60 * u, gr2 = L.cx + ringR + 60 * u;        // inner ends, next to the ring
    const x0 = xl + 50 * u, wl = L.cx - ringR - 130 * u - x0;              // left graphs: start and width
    const rh = 62 * u, y0 = L.cy - 3 * rh;                                 // row height, first row (6 rows around the centre line)
    const x1 = L.cx + ringR + 130 * u, wr = xr - 50 * u - x1;              // right bars: start and width
    return { xl, xr, gl, gr2, x0, wl, rh, y0, x1, wr };
  }

  /** @param {Layout} L  @returns {Panel[]} */
  function panels(L) {
    return [
      { id: 'hardware', x: L.L1, y: L.top, w: L.pw, h: L.h1 },
      { id: 'diagnostics', x: L.L2, y: L.top, w: L.pw, h: L.h1 },
      { id: 'core', x: L.L1, y: L.y2, w: L.pw, h: L.h2 },
      { id: 'biometric', x: L.L2, y: L.y2, w: L.pw, h: L.h2 },
      { id: 'chrono', x: L.R1, y: L.top, w: L.pw, h: L.hcs },
      { id: 'atmospherics', x: L.R1, y: L.wy, w: L.pw, h: L.wh },
      { id: 'network', x: L.R1, y: L.my0, w: 2 * L.pw + L.gap, h: L.mh0 },
      { id: 'stream', x: L.R2, y: L.top, w: L.pw, h: L.hcs },
      { id: 'neural', x: L.R2, y: L.wy, w: L.pw, h: L.wh },
    ];
  }

  /** @param {Rect} panel  @param {number} u  @returns {MapArea} */
  function mapArea(panel, u) {
    const left = panel.x + 28 * u, width = panel.w - 56 * u;
    const h = Math.min(panel.h - 60 * u, width * (MAP_LAT_TOP - MAP_LAT_BOTTOM) / 360);
    const w = h * 360 / (MAP_LAT_TOP - MAP_LAT_BOTTOM);
    return { left, width, x: left + (width - w) / 2, top: panel.y + 50 * u, w, h, latTop: MAP_LAT_TOP, latBottom: MAP_LAT_BOTTOM };
  }

  /* the LAN gateway (phone, port 8443) serves the local services under its own address */
  const overGateway = location.port === '8443';
  const HELPER = 'http://127.0.0.1:8765', WAKE = 'http://127.0.0.1:8766', VOICE = 'http://127.0.0.1:8767';
  /** @type {(direct: string, gatewayPath: string) => (path?: string) => string} */
  const serviceUrl = (direct, gatewayPath) => (path = '') => (overGateway ? gatewayPath : direct) + path;
  const helperUrl = serviceUrl(HELPER, '/helper'), wakeUrl = serviceUrl(WAKE, '/wake'), voiceUrl = serviceUrl(VOICE, '/voice');

  /** @param {string} path  @returns {Promise<any>} */
  async function helperAnswer(path) {
    const response = await fetch(helperUrl(path));
    if (response.ok) return response.json();
    const reason = await response.json().catch(() => ({})); // an error page that is not JSON
    throw new Error(reason.text || reason.error || 'HTTP ' + response.status);
  }

  /** The helper answers some failures with a status, some with {error} and status 200: both are exceptions here.
   *  @param {string} path  @returns {Promise<any>} */
  async function helperJson(path) {
    const answer = await helperAnswer(path);
    if (answer && answer.error) throw new Error(answer.text || answer.error);
    return answer;
  }

  /** @param {number} W  @param {number} H  @returns {boolean} */
  const isPhone = (W, H) => W <= 820 && H > W * 1.05;

  /** For the private hud-local.js only, which fetches the direct addresses of this PC: over the gateway they are rewritten. The
   *  HUD's own scripts use the functions above. Must run before hud-local.js is loaded. */
  function routeDirectRequests() {
    if (!overGateway) return;
    const originalFetch = window.fetch;
    /** @type {[string, (path?: string) => string][]} */
    const services = [[HELPER, helperUrl], [WAKE, wakeUrl]];
    window.fetch = (request, options) => {
      const [address, routed] = services.find(([direct]) => typeof request === 'string' && request.startsWith(direct)) || [];
      const target = address ? routed(/** @type {string} */ (request).slice(address.length)) : request;
      return originalFetch.call(window, target, options);
    };
  }

  /** @param {string} key  @returns {?string} */
  function readStorage(key) {
    try { return localStorage.getItem(key); } catch { return null; }   // storage blocked (private window)
  }

  /** @param {string} key  @param {?string} value  null removes it */
  function writeStorage(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch { /* storage blocked (private window): kept for this session only */ }
  }

  /** @param {string} tag  @param {string} [className]  @param {?(string|number)} [text]  @returns {HTMLElement} */
  function newElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text != null) element.textContent = String(text);
    return element;
  }

  /** @param {string} css */
  function addStyleSheet(css) {
    document.head.appendChild(newElement('style', '', css));
  }

  /** The first click arms the button for `ms`, a second one in that time runs the action.
   *  @param {HTMLElement} button  @param {(armed: boolean) => void} showArmed  @param {number} ms  @param {() => void} action */
  function confirmClick(button, showArmed, ms, action) {
    let disarmTimer = 0;
    const setArmed = (/** @type {boolean} */ armed) => {
      clearTimeout(disarmTimer);
      disarmTimer = armed ? setTimeout(setArmed, ms, false) : 0;
      showArmed(armed);
    };
    setArmed(false);
    button.onclick = () => {
      const confirmed = Boolean(disarmTimer);
      setArmed(!confirmed);
      if (confirmed) action();
    };
  }

  /** The canvas font of all normal texts.
   *  @param {number} size  in px  @param {string} [weight]  '' or 'bold ' */
  function textFont(size, weight = '') {
    return weight + size + 'px "HUD Mono",Consolas,monospace';
  }

  /** The canvas font of the titles.
   *  @param {number} size  in px */
  function titleFont(size) {
    return '600 ' + size + 'px "Saira Condensed","HUD Mono",Consolas,monospace';
  }

  return {
    textFont, titleFont,
    layout, panels, wings, mapArea, isPhone, overGateway, helperUrl, wakeUrl, voiceUrl, helperAnswer, helperJson,
    routeDirectRequests, readStorage, writeStorage, newElement, addStyleSheet, confirmClick,
    /** @type {{texts: ?Map<string, TextRecord>, active: boolean, mapDots: ?number[][], webglBrain: ?RunningBrain | undefined,
     *   neuralCloud: ?PointCloud, neuralPose: ?BrainPose, neuralWave: ?RunningWave | undefined,
     *   drawWear: ?((context: CanvasRenderingContext2D, W: number, H: number) => void)}} */
    bootHandOver: {
      texts: null, active: false, mapDots: null, webglBrain: undefined, neuralCloud: null, neuralPose: null,
      neuralWave: undefined, drawWear: null,
    },
    /** @param {(text: string) => boolean} fn */
    onAsk(fn) { askHandlers.push(fn); },
    /** @param {(className: string) => void} fn */
    onLogLine(fn) { logLineHandlers.push(fn); },
    /** @param {string} text  @returns {boolean} */
    handleAsk(text) { return askHandlers.some((fn) => fn(text) === true); },
    /** @param {string} className */
    logLineAdded(className) { logLineHandlers.forEach((fn) => fn(className)); },
  };
})();
window.JarvisHud = JarvisHud; // hud-local.js finds it here too
