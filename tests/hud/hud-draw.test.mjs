// Tests for frontend/public/hud-draw.js: texts, bars, graphs, panel frames and the wear.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud } from './hud-page.mjs';
import { plain } from './fake-page.mjs';

function drawPage() {
  const page = openHud({ upTo: 'hud-draw.js' });
  const { calls } = page.run('g');
  calls.length = 0;
  return { page, calls, named: (name) => calls.filter((call) => call.name === name) };
}

test('texts are recorded for the boot animation with the documented fields, and not drawn while it copies the canvas', () => {
  const { page, named } = drawPage();
  const { bootHandOver } = page.window.JarvisHud;
  bootHandOver.texts = new Map();
  page.run('drawText')('CPU', 10.4, 20, 13, '#fff');
  assert.deepEqual(plain([...bootHandOver.texts]),
    [['10,20', { text: 'CPU', x: 10.4, y: 20, size: 13, color: '#fff', align: 'left', alpha: 1, font: '13px "HUD Mono",Consolas,monospace' }]]);
  bootHandOver.active = true;
  page.run('drawText')('GPU', 1, 2, 13, '#fff');
  assert.equal(named('fillText').length, 1);
});

test('texts in the compact layout are at least 10 px high', () => {
  const { page, named } = drawPage();
  page.run('drawText')('small', 0, 0, 6, '#fff');
  page.run('compactLayout = true');
  page.run('drawText')('small', 0, 0, 6, '#fff');
  assert.deepEqual(named('fillText').map((call) => call.font), ['6px "HUD Mono",Consolas,monospace', '10px "HUD Mono",Consolas,monospace']);
});

test('a bar lights its share of 28 segments; a deviation bar grows from the middle', () => {
  const { page, calls } = drawPage();
  const lit = (alpha) => calls.splice(0).map((call, i) => (call.name === 'fillRect' && call.globalAlpha === alpha ? i : -1)).filter((i) => i >= 0);
  page.run('drawBar')(0, 0, 280, 10, 0.5, '#fff');
  assert.equal(lit(0.55).length, 14);
  page.run('drawDeviationBar')(0, 0, 280, 10, 0.5);
  assert.deepEqual(lit(0.6), [14, 15, 16, 17, 18, 19, 20]);
  page.run('drawDeviationBar')(0, 0, 280, 10, -0.01); // tiny, but not nothing
  assert.deepEqual(lit(0.6), [13]);
  page.run('drawDeviationBar')(0, 0, 280, 10, undefined);
  assert.deepEqual(lit(0.6), []);
});

test('a graph line stays inside its field', () => {
  const { page, calls } = drawPage();
  page.run('drawGraphLine')([0, 50, 500], { x: 10, y: 100, width: 149, height: 60 }, '#fff', 100);
  const points = calls.filter((call) => /^(move|line)To$/.test(call.name)).map((call) => call.args);
  assert.deepEqual(points.map(([x]) => x), [10, 11, 12]);
  assert.ok(points.every(([, y]) => y >= 100 && y <= 160));
  assert.ok(points[0][1] > points[1][1] && points[1][1] > points[2][1]);
});

test('a button returns the place where it was drawn', () => {
  const { page } = drawPage();
  assert.deepEqual(plain(page.run('drawButton')(5, 6, 70, 16, 'DETAILS', false)), { x: 5, y: 6, w: 70, h: 16 });
});

test('the texture of a panel frame is made once per size', () => {
  const { page, named } = drawPage();
  const cached = () => page.run('Object.keys(boxCache).length');
  page.run('drawBox')(10, 10, 200, 100, 'ONE');
  const first = cached();
  page.run('drawBox')(10, 10, 200, 100, 'ONE');
  assert.equal(cached(), first);
  assert.ok(first > 0);
  assert.equal(named('fillText').filter((call) => call.args[0] === 'ONE').length, 2);
});
