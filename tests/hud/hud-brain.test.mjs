// Tests for frontend/public/hud-brain.js: the motion model, and the brain with a stand-in for WebGL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPage, fakeWebgl, plain } from './fake-page.mjs';

function openPage(webgl) {
  const page = createPage();
  page.load('hud-webgl.js', 'hud-brain.js');
  page.gl = webgl;
  page.webgl = () => webgl;
  page.canvas = page.document.createElement('canvas');
  page.document.body.append(page.canvas);
  page.overlays = () => page.document.body.children.filter((element) => element !== page.canvas);
  return page;
}

const model = openPage(null).run('JarvisBrainModel');

function run(motion, seconds) {
  for (let i = 0; i < seconds * model.STEPS_PER_SECOND; i++) model.stepMotion(motion);
  return motion;
}

test('LOW, MED and HIGH detail differ in size and in particles', () => {
  const levels = [0.5, 0.75, 1].map(model.quality);
  for (const [low, high] of [[levels[0], levels[1]], [levels[1], levels[2]]]) {
    assert.ok(low.size < high.size);
    assert.ok(low.particles < high.particles);
  }
});

test('the intro takes 4 to 7 seconds', () => {
  assert.deepEqual([1, 5, 20, undefined].map(model.introSeconds), [4, 5, 7, 6.6]);
});

test('the frame limit keeps the low cap of machines without a graphics card', () => {
  assert.deepEqual([12, 15, 30, undefined].map(model.frameLimit), [12, 15, 120, 30]);
});

test('colour and loudness glide to a new state', () => {
  const motion = model.createMotion();
  motion.state = 'thinking';
  model.stepMotion(motion);
  assert.ok(motion.color[0] > 60 && motion.color[0] < 70, 'no jump');
  run(motion, 5);
  assert.deepEqual(plain(motion.color.map(Math.round)), [235, 160, 95]);
  assert.ok(motion.thinking > 0.99);
});

test('while speaking the loudness follows the voice', () => {
  const quiet = model.createMotion();
  const loud = model.createMotion();
  quiet.state = loud.state = 'speaking';
  loud.level = 1;
  assert.ok(Math.abs(run(quiet, 1).loudness - 0.1) < 1e-3);
  assert.ok(Math.abs(run(loud, 1).loudness - 1) < 1e-3);
});

test('the wave turns while thinking and settles flat afterwards', () => {
  const motion = model.createMotion();
  motion.state = 'thinking';
  assert.ok(run(motion, 1).waveAngle > 0.1);
  motion.state = 'idle';
  assert.ok(Math.abs(run(motion, 10).waveAngle) < 1e-3);
});

test('no WebGL: null; a rejected shader program: null and a message', () => {
  const without = openPage(null);
  assert.equal(without.window.JarvisBrain(without.canvas), null);
  const broken = openPage(fakeWebgl({ linkFails: true }));
  assert.equal(broken.window.JarvisBrain(broken.canvas), null);
  assert.deepEqual(broken.warnings, ['jarvis-brain: varyings do not match']);
});

test('the engine keeps its 120 steps per second at the low frame rate', async () => {
  const page = openPage(fakeWebgl());
  page.window.JarvisBrain(page.canvas, { detail: 0.75, fps: 30 });
  assert.equal(page.canvas.width, 640);
  await page.advance(1016);
  const times = page.gl.calls.filter(({ name, args }) => name === 'uniform1f' && args[0].args[1] === 't');
  assert.ok(Math.abs(times.at(-1).args[1] - 1) < 0.05, 'simulated time after one second');
});

test('the intro lands all its pixels, then removes its overlay', async () => {
  const page = openPage(fakeWebgl());
  const brain = page.window.JarvisBrain(page.canvas);
  brain.intro(4);
  assert.equal(page.overlays().length, 1);
  await page.advance(3500);
  assert.equal(page.overlays().length, 1);
  await page.advance(1500);
  assert.equal(page.overlays().length, 0);
});

test('a lost WebGL context stops the drawing and the intro', async () => {
  const page = openPage(fakeWebgl());
  page.window.JarvisBrain(page.canvas).intro(5);
  await page.advance(200);
  page.canvas.dispatch('webglcontextlost');
  const drawn = page.gl.calls.length;
  await page.advance(500);
  assert.equal(page.gl.calls.length, drawn);
  assert.equal(page.overlays().length, 0);
});
