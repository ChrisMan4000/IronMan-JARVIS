// The HUD page for tests: the body of hud.html in the fake browser (fake-page.mjs) and its scripts, in the order of hud.html.
import { readFileSync } from 'node:fs';
import { createPage } from './fake-page.mjs';

const pub = new URL('../../frontend/public/', import.meta.url);
export const html = readFileSync(new URL('hud.html', pub), 'utf8').replaceAll('\r\n', '\n'); // Windows checkouts have CRLF
const OPTIONAL = ['hud-home.js', 'hud-local.js']; // private files, not part of the tests
export const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]).filter((name) => !OPTIONAL.includes(name));
const startNames = [...readFileSync(new URL('hud-start.js', pub), 'utf8').matchAll(/^ {4}'(start\w+)'/gm)].map((m) => m[1]);
const bodyHtml = html.slice(html.indexOf('<body>') + 6, html.indexOf('<script>', html.indexOf('<body>')));

const NO_LAND = { transform: { scale: [1, 1], translate: [0, 0] }, arcs: [], objects: {} };

/* upTo: last script to load (default none). respond and land: see createPage. settings: the saved ones, filled with the defaults
   like in hud.html. draws: let the drawing loop run; starts: false = the scripts are only loaded, no polls */
export function openHud({ upTo = null, port = '5173', search = '', storage = {}, settings = {}, phone = false,
  respond, land, width = phone ? 390 : 1600, height = phone ? 844 : 900, frameMs, draws = false, starts = true, globals = {} } = {}) {
  const page = createPage({
    width, height, frameMs, storage, land,
    respond: (request) => (request.url.startsWith('vendor/world-atlas') ? NO_LAND : page.answer(request)),
    globals: {
      URL, URLSearchParams, AbortSignal, AbortController, Blob, FormData, structuredClone,
      location: { port, search, pathname: '/hud.html', host: 'pc:' + port },
      history: { replaceState: (_state, _title, url) => { page.replacedUrl = url; } },
      navigator: { hardwareConcurrency: 8 }, HUDS: settings, matchMedia: () => ({ matches: false }),
      Option: function (text, value) {
        const option = page.document.createElement('option');
        return Object.assign(option, { value, textContent: text });
      },
      MutationObserver: class { observe() {} },
      ...(draws ? {} : { requestAnimationFrame: () => 0 }),
      ...globals,
    },
  });
  const { document } = page;
  page.answer = respond || (() => ({}));
  document.createTextNode = String;
  document.hidden = false;
  const { style } = document.documentElement;
  style.setProperty = (name, value) => { style[name] = value; };
  if (phone) document.documentElement.classList.add('phn');
  document.body.innerHTML = bodyHtml;
  page.run("const HUD_CREDIT = 'customized by Chris'");
  for (const name of upTo ? scripts.slice(0, scripts.indexOf(upTo) + 1) : []) {
    page.load(name);
    if (name === 'hud-settings-model.js') page.run('JarvisSettingsModel.fillSettings(HUDS)');
  }
  // the start functions of the loaded scripts, in the order of hud-start.js; that script itself reports the missing ones
  if (starts) startNames.forEach((name) => page.window[name]?.());
  page.log = () => page.byId('log').children.map((line) => line.className + ': ' + line.textContent);
  page.asked = (part) => page.requests.filter(({ url }) => url.includes(part));
  page.key = (key) => document.dispatch('keydown', { key });
  /* the texts drawn on the canvas since the last call */
  page.drawn = () => page.byId('cv').getContext('2d').calls.splice(0).filter((call) => call.name === 'fillText')
    .map((call) => String(call.args[0]));
  return page;
}

export const chatReply = (content) => ({ choices: [{ message: { content } }], usage: {} });

/* the live voice engine at the other end of the WebSocket */
export function fakeEngine() {
  const engine = { sockets: [], sent: [] };
  engine.WebSocket = class {
    constructor(url) {
      Object.assign(this, { url, readyState: 0 });
      engine.sockets.push(this);
    }
    send(data) { engine.sent.push(typeof data === 'string' ? JSON.parse(data) : data); }
  };
  engine.open = () => {
    const socket = engine.sockets.at(-1);
    socket.readyState = 1;
    socket.onopen();
  };
  engine.close = () => {
    const socket = engine.sockets.at(-1);
    socket.readyState = 3;
    socket.onclose();
  };
  engine.say = (message) => engine.sockets.at(-1).onmessage({ data: JSON.stringify(message) });
  engine.sentTypes = () => engine.sent.map((message) => message.type);
  return engine;
}

/* microphone, recorder and speaker; audio.loudness is what the microphone hears (0..1) */
export function fakeAudio() {
  const audio = { loudness: 0, microphones: 0, stoppedTracks: 0, played: [], refuse: null, volume: null };
  const node = () => ({ connect() {}, disconnect() {} });
  audio.AudioContext = class {
    constructor() { Object.assign(this, { state: 'running', currentTime: 0, sampleRate: 48000, destination: {} }); }
    async resume() { this.state = 'running'; }
    createAnalyser() {
      return { ...node(), frequencyBinCount: 512, getFloatTimeDomainData: (samples) => samples.fill(audio.loudness),
        getByteFrequencyData: (bins) => bins.fill(audio.loudness * 255) };
    }
    createGain() { return { ...node(), gain: { set value(value) { audio.volume = value; } } }; }
    createMediaStreamSource(mediaStream) { return { ...node(), mediaStream }; }
    createScriptProcessor() { return (audio.tap = node()); }
    createBuffer(_channels, length, rate) {
      return { duration: 0, length, rate, copyToChannel(samples) { this.samples = samples; } };
    }
    createBufferSource() {
      return { ...node(), start() { audio.played.push(this.buffer.samples); }, stop() { audio.playerStopped = true; } };
    }
  };
  audio.MediaRecorder = class {
    constructor() { this.state = 'inactive'; audio.recorder = this; }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable({ data: new Blob(['sound']) });
      this.onstop();
    }
  };
  const track = () => ({ readyState: 'live', enabled: true, stop() { audio.stoppedTracks++; } });
  audio.navigator = { mediaDevices: { async getUserMedia() {
    if (audio.refuse) throw new Error(audio.refuse);
    audio.microphones++;
    const tracks = [track()];
    return { getTracks: () => tracks, getAudioTracks: () => tracks };
  } } };
  audio.globals = { AudioContext: audio.AudioContext, MediaRecorder: audio.MediaRecorder, navigator: audio.navigator };
  return audio;
}
