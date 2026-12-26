// Tests for frontend/public/hud-boot-scene.js: the pieces of the boot animation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPage, plain } from './fake-page.mjs';

function buildScene({ hardware = null, random = () => 0.5 } = {}) {
  const page = createPage();
  page.load('hud-ring-shape.js', 'hud-boot-scene.js');
  const COLOR = Object.fromEntries(
    ['cyan', 'orange', 'dim', 'blue', 'red'].map((name) => [name, name]));
  return page.window.JarvisBootScene({
    W: 1600, u: 1, coreR: 100, ringR: 210, focal: 800, COLOR, random, getHardware: () => hardware,
  });
}

function gaugeTexts(scene) {
  const gauges = scene.pieces.filter((piece) => piece.update);
  gauges.forEach((gauge) => gauge.update());
  return plain(gauges.map((gauge) => gauge.texts.map(({ text }) => text).join(' ')));
}

test('every piece can be drawn: finite path, centre and flight', () => {
  const { pieces, stars } = buildScene({ random: Math.random });
  assert.equal(stars.length, 90);
  for (const piece of pieces) {
    const { center, startAt, flyTime, fromX, fromY, fromZ, rotX, rotY, rotZ, alpha, lineWidth, spin } = piece;
    const numbers = [...center, startAt, flyTime, fromX, fromY, fromZ, rotX, rotY, rotZ, alpha, lineWidth, spin];
    assert.ok(numbers.every(Number.isFinite));
    assert.ok(piece.lines || piece.polys || piece.dots || piece.texts, 'something to draw');
    assert.ok(startAt + flyTime < 3.3, 'in place before the core flash is over');
  }
});

test('the ring pieces are centred on the core, the compass has all its labels', () => {
  const { pieces } = buildScene();
  const labels = pieces.flatMap((piece) => piece.texts || []).map(({ text }) => text);
  for (const label of ['N', 'E', 'S', 'W', '030', '330', 'HDG 000']) assert.ok(labels.includes(label), label);
  const spinning = pieces.filter((piece) => piece.spin && piece.lines && piece.lines.length >= 12);
  assert.ok(spinning.length >= 4);
  for (const { center } of spinning) assert.ok(Math.hypot(...center) < 1, 'turns around the core');
});

test('the gauges show start values until the helper answers, then the live ones', () => {
  assert.deepEqual(gaugeTexts(buildScene()), ['GPU 60%', 'VRAM 70%', 'CPU 30%']);
  const live = { cpu_load: 12, gpu: { load: 55, mem_used: 8, mem_total: 32 } };
  assert.deepEqual(gaugeTexts(buildScene({ hardware: live })), ['GPU 55%', 'VRAM 25%', 'CPU 12%']);
  assert.deepEqual(gaugeTexts(buildScene({ hardware: { cpu_load: 5, gpu: null } })), ['GPU 60%', 'VRAM 70%', 'CPU 5%']);
});
