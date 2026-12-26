// Tests for frontend/public/hud-settings.js: the rules, the settings file, the panel and the Smart Home fold-out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud } from './hud-page.mjs';
import { plain } from './fake-page.mjs';

const VOICES = {
  voices: [
    { id: 'jarvis', label: 'JARVIS', group: 'main', sample: true },
    { id: 'emily', label: 'EMILY', group: 'chatterbox', sample: true },
    { id: 'uncle', group: 'own' },
  ],
};
const HOME = {
  devices: [{
    id: 'lamps', label: 'LAMPS', state: 'ok', ip: '10.0.0.1', editable: true, test: true,
    actions: [{ id: 'pair', label: 'PAIR', confirm: 'SURE?' }],
  }, { id: 'heat', label: 'HEATING', state: 'off' }],
  others: [{ name: 'Fan', does: 'blows' }],
};

async function openPage({ file = { fps: 60 }, saved = {} } = {}) {
  // server: what the settings route holds; server.isOnline = false makes every settings request fail
  const server = { file, isOnline: true, home: HOME, onPost: null };
  const respond = async ({ url, method, body }) => {
    if (url === '/v1/speech/voices') return VOICES;
    if (url.startsWith('http://127.0.0.1:8765/')) return server.home;
    if (!server.isOnline) throw new TypeError('fetch failed');
    if (method !== 'POST') return server.file;
    await server.onPost?.();
    server.file = body;
    return {};
  };
  const page = openHud({ upTo: 'hud-smart-home.js', starts: false, draws: true, settings: saved, respond });
  ['startSettings', 'startChatterboxVoices', 'startSmartHome'].forEach((name) => page.window[name]?.());
  page.set = page.run('JarvisSettings.set');
  page.server = server;
  page.writes = () => page.requests.filter((request) => request.method === 'POST');
  page.button = (key, value) => page.document.querySelector(`.jvseg[data-k="${key}"] button[data-v="${value}"]`);
  page.homeRequests = () => page.requests.map(({ url }) => url).filter((url) => url.includes('/smarthome'));
  await page.settle();
  return page;
}

function buttonIn(element, label) {
  return element.querySelectorAll('button').find((button) => button.textContent === label);
}

/* ---------- rules ---------- */
const rules = openHud({ upTo: 'hud-token-counter.js', starts: false });
const model = rules.run('JarvisSettingsModel');

test('loaded values of the wrong type are dropped, unknown keys are kept', () => {
  const valid = model.validSettings({ fps: '60', vol: 40, mic: null, voice_mode: 'auto' });
  assert.deepEqual(plain(valid), { vol: 40, voice_mode: 'auto' });
  assert.deepEqual(plain(model.validSettings(null)), {});
});

test('Jarvis speaks the chosen language, else the one of the question', () => {
  const auto = { tts_language: 'auto', reply_language: 'auto' };
  assert.equal(rules.run('speechLanguage')('hello', { ...auto, tts_language: 'fr' }, 'de'), 'fr');
  assert.equal(rules.run('speechLanguage')('das ist gut', { ...auto, reply_language: 'en' }, 'de'), 'en');
  assert.equal(rules.run('speechLanguage')('hola', auto, 'es'), 'es');
  assert.equal(rules.run('speechLanguage')('ahoj', auto, 'cs'), 'en', 'Chatterbox cannot speak Czech');
  assert.equal(rules.run('speechLanguage')('Das Wetter ist heute gut', auto, null), 'de');
  assert.equal(rules.run('speechLanguage')('The weather is good', auto, null), 'en');
});

test('the model is told the reply language', () => {
  assert.equal(rules.run('replyLanguageHint')('en', 'de'), ' Always reply in English.');
  assert.match(rules.run('replyLanguageHint')('auto', 'uk'), /spoke Ukrainian\. Reply in Ukrainian/);
  assert.match(rules.run('replyLanguageHint')('auto', null), /same language/);
});

test('sliders turn into settings and back', () => {
  assert.equal(model.sliderToSetting('x', 125), 1.25);
  assert.equal(model.settingToSlider('d', 0.6), 60);
  assert.equal(model.sliderToSetting('%', 80), 80);
  assert.deepEqual(['x', 'd', '%'].map((format) => model.sliderText(format, 70)), ['0.70x', '0.70', '70%']);
});

/* ---------- settings file ---------- */
test('the settings object of hud.html is kept, repaired and filled with the defaults', async () => {
  const saved = { fps: 120, vol: 'loud', qm: true };
  const page = await openPage({ saved, file: { x: 1 } });
  assert.equal(page.window.HUDS, saved);
  assert.deepEqual([saved.fps, saved.vol, saved.qm, saved.wx_met, saved.net_j], [120, 100, true, 'cond', false]);
});

test('the file wins over the local copy and is not written back without a change', async () => {
  const page = await openPage({ saved: { fps: 30 }, file: { fps: 60, brain: 'LOW' } });
  assert.equal(page.window.HUDS.fps, 60);
  assert.ok(page.button('brain', 'LOW').classList.contains('on'));
  await page.advance(10000);
  assert.equal(page.writes().length, 0);
});

test('an empty file is filled at once', async () => {
  const page = await openPage({ file: {} });
  assert.equal(page.server.file.tts_model, 'v3');
});

test('a change keeps newer values another HUD has written to the file', async () => {
  const page = await openPage({ file: { fps: 60, vol: 100 } });
  page.server.file = { fps: 120, vol: 100 };
  page.set('vol', 30);
  await page.advance(400);
  assert.deepEqual([page.server.file.fps, page.server.file.vol], [120, 30]);
  assert.equal(page.window.HUDS.fps, 120);
});

test('offline: the change is retried until the server answers', async () => {
  const page = await openPage();
  page.server.isOnline = false;
  page.set('vol', 55);
  await page.advance(7000);
  assert.equal(page.byId('jvsSaved').textContent, 'NOT SAVED YET · RETRYING');
  assert.equal(JSON.parse(page.storage.jvHudS).vol, 55, 'the local copy is there meanwhile');
  assert.equal(page.warnings.length, 1, 'one warning, not one per retry');
  page.server.isOnline = true;
  await page.advance(3000);
  assert.equal(page.server.file.vol, 55);
  assert.match(page.byId('jvsSaved').textContent, /^SAVED/);
});

test('a change made while saving is written in a second round', async () => {
  const page = await openPage();
  page.server.onPost = () => {
    page.server.onPost = null;
    page.set('vol', 20);
  };
  page.set('vol', 10);
  await page.advance(1000);
  assert.deepEqual(page.writes().map(({ body }) => body.vol), [10, 20]);
  assert.equal(page.server.file.vol, 20);
});

test('every change is announced with its key, a RESET and the read file with null', async () => {
  const page = await openPage({ file: { fps: 60 } });
  const heard = [];
  page.run('JarvisSettings').onChange((key) => heard.push([key, page.window.HUDS.vol]));
  page.set('vol', 30);
  assert.deepEqual(heard, [['vol', 30]]);
  page.byId('jvReset').click();
  assert.deepEqual(heard[1], [null, 100]);
  await page.advance(400);
  assert.deepEqual(heard[2], [null, 100]);
});

/* ---------- panel ---------- */
test('controls change and save their setting', async () => {
  const page = await openPage();
  const { HUDS } = page.window;
  page.button('fps', '120').click();
  assert.equal(HUDS.fps, 120, 'a number, not the text of the button');
  const wake = page.document.querySelector('.jvtg[data-k="wake"]');
  wake.click();
  assert.equal(HUDS.wake, false);
  assert.equal(wake.nextElementSibling.textContent, 'OFF');
  const pace = page.document.querySelector('input[data-k="speed"]');
  pace.value = '110';
  pace.dispatch('change');
  assert.equal(HUDS.speed, 1.1);
  assert.equal(pace.nextElementSibling.textContent, '1.10x');
  await page.advance(400);
  assert.deepEqual([page.server.file.fps, page.server.file.wake, page.server.file.speed], [120, false, 1.1]);
});

test('RESET brings back all defaults, also those of the live voice', async () => {
  const page = await openPage({ file: { fps: 120, net_j: true, wx_met: 'uv', qv_temp: 1.3 } });
  page.byId('jvReset').click();
  const { fps, net_j: jarvisOnly, wx_met: metric, qv_temp: warmth } = page.window.HUDS;
  assert.deepEqual([fps, jarvisOnly, metric, warmth], [30, false, 'cond', 0.9]);
});

test('voices: a click selects one, the Chatterbox button names it', async () => {
  const page = await openPage();
  const cards = page.document.querySelectorAll('.jvv[data-id]');
  assert.deepEqual(cards.map((card) => card.dataset.id), ['jarvis', 'emily', 'uncle', 'default']);
  assert.equal(cards[2].querySelector('.jvvn').textContent, 'UNCLE');
  cards[1].click();
  assert.equal(page.window.HUDS.voice, 'emily');
  assert.equal(page.byId('jvCbSub').textContent, 'Active: EMILY');
});

test('the token counter counts up and hides when switched off', async () => {
  const page = await openPage({ file: { tokens: true } });
  const show = page.run('showTokenCount');
  show({ completion_tokens: 50 }, 0);
  await page.advance(1000);
  assert.equal(page.byId('jvTok').textContent, '50 tok · 0 tok/s · ctx 50', 'no total and no duration');
  show({ completion_tokens: 40, prompt_tokens: 60 }, 2000);
  await page.advance(1000);
  assert.equal(page.byId('jvTok').textContent, '40 tok · 20 tok/s · ctx 100');
  page.document.querySelector('.jvtg[data-k="tokens"]').click();
  assert.equal(page.byId('jvTok').style.display, 'none');
});

test('a microphone with a new id is found again by its name', async () => {
  const page = await openPage({ file: { mic: 'old', mic_label: 'Desk mic' } });
  const devices = [{ kind: 'audioinput', deviceId: 'new', label: 'Desk mic' }];
  page.window.navigator.mediaDevices = { enumerateDevices: async () => devices };
  assert.equal(await page.run('findMicrophoneAgain()'), true);
  assert.equal(page.window.HUDS.mic, 'new');
  assert.equal(await page.run('findMicrophoneAgain()'), false, 'nothing to fix the second time');
});

/* ---------- fold-outs ---------- */
test('only one fold-out is open, and closing the panel closes it', async () => {
  const page = await openPage();
  const isOpen = (id) => !page.byId(id).classList.contains('hide');
  page.byId('jvGear').click();
  page.byId('jvCb').click();
  assert.deepEqual([isOpen('jvSet'), isOpen('jvFly'), isOpen('jvSh')], [true, true, false]);
  page.byId('jvShBtn').click();
  assert.deepEqual([isOpen('jvFly'), isOpen('jvSh')], [false, true]);
  page.document.dispatch('keydown', { key: 'Escape' });
  assert.deepEqual([isOpen('jvSet'), isOpen('jvSh')], [false, false]);
});

test('Smart Home: devices, address and confirmed actions', async () => {
  const page = await openPage();
  page.byId('jvShBtn').click();
  await page.settle();
  assert.equal(page.byId('jvShSub').textContent, '1 of 2 ready');
  const card = page.byId('jvShList').children[0];
  card.querySelector('input').value = ' 10.0.0.9 ';
  buttonIn(card, 'SAVE').click();
  assert.match(page.homeRequests().at(-1), /action=set&device=lamps&ip=10\.0\.0\.9$/);
  const before = page.homeRequests().length;
  buttonIn(card, 'PAIR').click();
  assert.equal(page.homeRequests().length, before, 'the first click only asks');
  buttonIn(card, 'SURE?').click();
  assert.match(page.homeRequests().at(-1), /action=run&device=lamps&do=pair$/);
});

test('Smart Home: every button reports a helper that is not running', async () => {
  const page = await openPage();
  page.byId('jvShBtn').click();
  await page.settle();
  page.respond = async () => { throw new TypeError('fetch failed'); };
  const device = page.byId('jvShList').children[0];
  const [other, add] = page.byId('jvShOth').children;
  for (const [card, label] of [[device, 'SAVE'], [device, 'TEST'], [other, 'REMOVE'], [add, 'ADD']]) {
    buttonIn(card, label).click();
    buttonIn(card, 'SURE?')?.click();
    await page.settle();
    assert.equal(card.querySelector('.jvshmsg').textContent, 'HELPER NOT REACHABLE', label);
  }
});

test('Tado login only opens a page of Tado', async () => {
  const page = await openPage();
  page.server.home = { devices: [{ id: 't', label: 'TADO', actions: [{ id: 'tado_login', label: 'LOGIN' }] }] };
  page.byId('jvShBtn').click();
  await page.settle();
  const tab = { closed: false, close() { this.closed = true; } };
  page.window.open = () => tab;
  const card = page.byId('jvShList').children[0];
  for (const url of ['https://example.com/login', 'https://eviltado.com/login']) {
    tab.closed = false;
    page.server.home = { ok: true, url };
    buttonIn(card, 'LOGIN').click();
    await page.settle();
    assert.deepEqual([tab.closed, tab.location], [true, undefined]);
  }
  page.server.home = { ok: true, url: 'https://login.tado.com/device?code=1', state: 'waiting' };
  buttonIn(card, 'LOGIN').click();
  await page.settle();
  assert.equal(tab.location, 'https://login.tado.com/device?code=1');
  await page.advance(5000);
  assert.equal(card.querySelector('.jvshmsg').textContent, 'WAITING FOR YOUR APPROVAL...');
});

test('Smart Home: REMOVE asks first, and a refusal of the helper is shown with its reason', async () => {
  const page = await openPage();
  page.byId('jvShBtn').click();
  await page.settle();
  const [other] = page.byId('jvShOth').children;
  const before = page.homeRequests().length;
  buttonIn(other, 'REMOVE').click();
  await page.advance(4100);
  assert.equal(page.homeRequests().length, before);
  buttonIn(other, 'REMOVE').click();
  page.respond = async () => ({ status: 403, body: { text: 'refused: not the HUD' } });
  buttonIn(other, 'SURE?').click();
  await page.settle();
  assert.match(page.homeRequests().at(-1), /action=other_del&name=Fan$/);
  assert.equal(other.querySelector('.jvshmsg').textContent, 'refused: not the HUD');
});
