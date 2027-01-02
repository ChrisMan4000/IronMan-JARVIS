// Tests for frontend/public/hud-wave.js: the loop, the number's layout, and the wave with a stand-in for WebGL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPage, fakeWebgl, plain } from './fake-page.mjs';

function openPage(webgl) {
  const page = createPage();
  page.load('hud-webgl.js', 'hud-wave.js');
  page.webgl = () => webgl;
  page.wave = page.window.JarvisWave(page.document.createElement('canvas'));
  return page;
}
const model = openPage(null).run('JarvisWaveModel');

test('no WebGL 2, or a driver that rejects the shaders: no wave', () => {
  assert.equal(openPage(null).wave, null);
  assert.equal(openPage(fakeWebgl({ linkFails: true })).wave, null);
});

test('every stage value stays between 0 and 1 and the loop closes without a jump', () => {
  for (let t = 0; t < model.LOOP_SECONDS; t += 0.05) {
    for (const [name, value] of Object.entries(model.stageAt(t))) assert.ok(value >= 0 && value <= 1, name + ' at ' + t);
  }
  const end = model.stageAt(model.LOOP_SECONDS - 0.001);
  for (const [name, value] of Object.entries(model.stageAt(0))) assert.ok(Math.abs(value - end[name]) < 0.01, name);
});

test('at the crush the number and the wave are gone, afterwards they come back', () => {
  const line = model.stageAt(model.LINE_SECONDS);
  assert.ok(line.digits < 0.01 && line.collapse > 0.99);
  const later = model.stageAt(5);
  assert.ok(later.digits === 1 && later.collapse === 0);
});

test('the number is centred and the percent sign is smaller', () => {
  const { width } = model.PICTURE;
  const chars = plain(model.placeChars('42%'));
  assert.deepEqual(chars.map(({ char }) => char), ['4', '2', '%']);
  assert.ok(chars[2].size < chars[1].size);
  assert.ok(chars[0].x > 0 && chars[2].x < width);
  assert.equal(model.placeChars('8')[0].x, width / 2);
});

test('the wave has whole points: four finite numbers each', () => {
  const points = model.wavePoints();
  assert.equal(points.length % 4, 0);
  assert.ok(points.every(Number.isFinite));
});
