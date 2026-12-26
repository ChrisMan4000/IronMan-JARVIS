// Tests for frontend/public/hud-frame.js: the drawing loop, and the panels, ring and map it draws together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud, fakeAudio } from './hud-page.mjs';

const GPU = { name: 'x', load: 40, temp: 50, power: 120, mem_used: 8192, mem_total: 32768, fan: null };
const framePage = ({ gpu = GPU, ...options } = {}) => openHud({ upTo: 'hud-frame.js', draws: true, search: '?nobrain&noterrain',
  respond: ({ url }) => (url === 'http://127.0.0.1:8765' ? { cpu_load: 23, gpu } : { current: {}, hourly: {} }), ...options });

test('one frame draws all nine panels', async () => {
  const page = framePage();
  await page.advance(1000);
  page.drawn();
  await page.advance(40);
  const texts = page.drawn();
  for (const title of ['HARDWARE // NVIDIA RTX 5090 + CPU', 'SYSTEM DIAGNOSTICS // TELEMETRY', 'CORE STATUS', 'BIOMETRIC // AUDIO SPECTROGRAM',
    'CHRONO // SESSION', 'ATMOSPHERICS // YOUR CITY', 'NETWORK TRAFFIC // WORLD', 'DATA STREAM', 'NEURAL CORE']) {
    assert.ok(texts.includes(title), title);
  }
});

test('30 frames a second, 12 without a graphics card, or as chosen', async () => {
  const framesPerSecond = async (options) => {
    const page = framePage(options);
    await page.advance(500);
    page.drawn();
    await page.advance(500);
    return page.drawn().filter((text) => text === 'CORE STATUS').length * 2;
  };
  const near = (value, wanted) => assert.ok(Math.abs(value - wanted) <= 3, value + ' frames instead of ' + wanted);
  near(await framesPerSecond(), 30);
  near(await framesPerSecond({ gpu: null }), 12);
  near(await framesPerSecond({ settings: { fps: 60 } }), 60);
});

test('COMPACT in the settings applies at once', async () => {
  const page = framePage();
  page.window.innerWidth = 3440;
  await page.advance(100);
  const { classList } = page.document.documentElement;
  assert.equal(classList.contains('cmp'), false);
  page.window.HUDS.compact = true;
  await page.advance(100);
  assert.equal(classList.contains('cmp'), true);
});

test('a click on the ring switches the voice, a click beside it does not', async () => {
  const audio = fakeAudio();
  const page = framePage({ globals: audio.globals });
  await page.advance(100);
  const canvas = page.byId('cv');
  canvas.dispatch('click', { clientX: 10, clientY: 890 });
  assert.equal(page.run('voiceOn'), false);
  canvas.dispatch('click', { clientX: 800, clientY: 360 });
  assert.equal(page.run('voiceOn'), true);
});

test('the sound level follows the bins of the analyser', () => {
  const page = framePage();
  const loud = { frequencyBinCount: 128, getByteFrequencyData: (bins) => bins.fill(255) };
  for (let i = 0; i < 30; i++) page.run('measureSound')(i, loud);
  assert.ok(page.run('soundLevel') > 0.99);
  assert.equal(page.run('measureSound')(0, null), null);
});

test('an error in the phone view is reported once and the page goes on', async () => {
  const page = framePage({ phone: true });
  page.run('drawPhone = () => { throw new Error("no canvas") }');
  await page.advance(1000);
  assert.deepEqual(page.warnings, ['HUD drawing: Error: no canvas']);
});

test('an error in one desktop panel is reported once and the next picture is drawn', async () => {
  const page = framePage();
  await page.advance(100);
  page.run('drawCosts = () => { throw new Error("no costs") }');
  await page.advance(1000);
  assert.deepEqual(page.warnings, ['HUD drawing: Error: no costs']);
  page.drawn();
  await page.advance(100);
  assert.ok(page.drawn().includes('CORE STATUS'));
});
