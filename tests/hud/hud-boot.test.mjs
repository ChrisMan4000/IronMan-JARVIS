// Tests for frontend/public/hud-boot.js: the hand-over between the boot animation and the real HUD.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud, fakeEngine } from './hud-page.mjs';

/* starts: false = no HUD behind the animation; the tests then leave its texts themselves */
function startBoot({ webglBrain, compact = false, drawWear, starts = false, respond } = {}) {
  const page = openHud({ upTo: starts ? 'hud-talk.js' : 'hud-frame.js', starts, draws: true, width: 3200, height: 900, frameMs: 50,
    search: '?nobrain&noterrain', settings: { compact }, respond, globals: { WebSocket: fakeEngine().WebSocket } });
  const { bootHandOver } = page.window.JarvisHud;
  page.handOver = bootHandOver;
  page.byId('log').textContent = 'HELLO SIR';
  if (webglBrain) bootHandOver.webglBrain = webglBrain;
  if (drawWear) bootHandOver.drawWear = drawWear;
  page.load('hud-boot-scene.js', 'hud-boot.js');
  page.overlay = page.byId('bootOv');
  page.drawing = page.overlay.querySelectorAll('canvas').at(-1).getContext('2d');
  page.input = page.byId('bar').querySelector('input');
  page.drawnTexts = () => page.drawing.calls.filter(({ name }) => name === 'fillText').map(({ args }) => args[0]);
  return page;
}

function hudText(page, text, panelId) {
  // what hud-draw.js records when it draws a text into a panel
  const { JarvisHud } = page.window;
  const panel = JarvisHud.panels(JarvisHud.layout(3200, 900)).find(({ id }) => id === panelId);
  const place = panel ? { x: panel.x + 20, y: panel.y + 30 } : { x: 1600, y: 890 };
  page.handOver.texts.set(text, { text, ...place, size: 12, color: '#fff', align: 'left', alpha: 1 });
}

test('the HUD is covered at the start and completely restored at the end', async () => {
  const page = startBoot();
  const { placeholder } = page.input;
  assert.ok(placeholder);
  assert.match(page.byId('log').style.clipPath, /^inset\(100%/);
  hudText(page, 'RAM 20 GB', 'hardware');
  await page.advance(3600);
  assert.notEqual(page.input.placeholder, placeholder, 'still decoding');
  await page.advance(4000);
  assert.equal(page.byId('bootOv'), null);
  assert.equal(page.byId('log').textContent, 'HELLO SIR');
  assert.equal(page.input.placeholder, placeholder);
  assert.deepEqual([page.byId('log').style.clipPath, page.byId('log').style.zIndex], ['', '']);
  assert.deepEqual([page.handOver.texts, page.handOver.active], [null, false]);
});

test('the HUD draws without texts for a moment, then its texts come back with their panels', async () => {
  const page = startBoot();
  hudText(page, 'RAM 20 GB', 'hardware');
  hudText(page, 'OUTSIDE ALL PANELS');
  await page.advance(2300);
  assert.equal(page.handOver.active, false);
  await page.advance(150);
  assert.equal(page.handOver.active, true, 'the canvas is copied now');
  await page.advance(400);
  assert.equal(page.handOver.active, false);
  assert.ok(!page.drawnTexts().includes('RAM 20 GB'));
  await page.advance(2400);
  assert.ok(page.drawnTexts().includes('RAM 20 GB'));
  assert.ok(!page.drawnTexts().includes('OUTSIDE ALL PANELS'));
});

test('a click skips the animation', async () => {
  const page = startBoot();
  await page.advance(500);
  page.overlay.click();
  await page.advance(600);
  assert.equal(page.byId('bootOv'), null);
  assert.equal(page.byId('log').style.clipPath, '');
});

test('a click just before the texts are captured does not take them away again', async () => {
  for (const at of [1900, 1950, 2000, 2350, 2450]) {
    const page = startBoot();
    hudText(page, 'RAM 20 GB', 'hardware');
    await page.advance(at);
    page.overlay.click();
    await page.advance(1000);
    assert.equal(page.byId('bootOv'), null);
    assert.equal(page.handOver.active, false, 'clicked at ' + at);
  }
});

test('an error while drawing never leaves the HUD covered', async () => {
  const page = startBoot({ drawWear: () => { throw new Error('no picture'); } });
  await page.advance(700);
  assert.equal(page.byId('bootOv'), null);
  assert.match(page.warnings[0], /boot animation stopped: Error: no picture/);
});

test('with the neural brain its intro runs once instead of the ring pieces', async () => {
  const intros = [];
  const page = startBoot({ webglBrain: { canvas: { style: {} }, intro: (seconds) => intros.push(seconds) } });
  await page.advance(2300);
  assert.deepEqual(intros, [4]);
  assert.ok(!page.drawnTexts().includes('GPU'), 'no gauges');
  await page.advance(5000);
  assert.equal(page.handOver.webglBrain.canvas.style.zIndex, '1', 'back below the panels');
  const rings = startBoot();
  await rings.advance(4500);
  assert.ok(rings.drawnTexts().includes('GPU'));
});

test('the status lines tell a stopped helper from a broken one', async () => {
  const statusWith = async (respond) => {
    const page = startBoot({ respond });
    await page.advance(2800);
    return [...new Set(page.drawnTexts().filter((text) => text.startsWith('> ')))];
  };
  const running = { model: 'gemma', gpu: { name: 'NVIDIA GeForce RTX 1' } };
  assert.deepEqual(await statusWith(async () => running), [
    '> HELPER 8765 ... OK', '> MODEL gemma ... LOADED', '> SERVER 8000 ... OK', '> GPU RTX 1 ... OK',
  ]);
  const [stopped] = await statusWith(async () => { throw new TypeError('refused'); });
  assert.equal(stopped, '> HELPER 8765 ... OFFLINE');
  const [broken] = await statusWith(async () => ({ status: 500, body: {} }));
  assert.equal(broken, '> HELPER 8765 ... ERROR');
});

test('over the running HUD: its own texts are revealed, and the whole page is back afterwards without a warning', async () => {
  const page = startBoot({ starts: true, respond: ({ url }) => (url === 'http://127.0.0.1:8765' ? { cpu_load: 23, gpu: null } : { current: {}, hourly: {} }) });
  await page.advance(5700);
  for (const text of ['CORE STATUS', 'NEURAL CORE', 'DATA STREAM']) assert.ok(page.drawnTexts().includes(text), text);
  assert.ok(page.handOver.neuralCloud && page.handOver.neuralPose);
  await page.advance(1500);
  assert.equal(page.byId('bootOv'), null);
  assert.deepEqual([page.handOver.texts, page.handOver.active, page.byId('log').style.clipPath], [null, false, '']);
  page.drawn();
  await page.advance(200);
  assert.ok(page.drawn().includes('CORE STATUS'), 'the HUD draws its texts again');
  assert.deepEqual(page.warnings, []);
});

test('the wave of the neural core builds itself up once, in place of the flying points', async () => {
  const page = startBoot();
  let restarts = 0;
  const canvas = { wave: true };
  page.handOver.neuralWave = { canvas, restart: () => { restarts++; }, draw() {}, stage: () => ({}) };
  hudText(page, 'RAM 20 GB', 'hardware');
  await page.advance(3900);
  assert.equal(restarts, 0);
  await page.advance(1500);
  assert.equal(restarts, 1);
  assert.ok(page.drawing.calls.some(({ name, args }) => name === 'drawImage' && args[0] === canvas));
});
