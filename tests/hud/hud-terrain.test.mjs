// Tests for frontend/public/hud-terrain.js: frequency scale, levels, camera, and the terrain with a stand-in for WebGL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPage, fakeWebgl } from './fake-page.mjs';

function openPage(webgl) {
  const page = createPage();
  page.load('hud-webgl.js', 'hud-terrain.js');
  page.webgl = () => webgl;
  page.gl = webgl;
  page.terrain = page.window.VoiceTerrain(page.document.createElement('canvas'));
  return page;
}

const model = openPage(null).run('JarvisTerrainModel');
const { ROWS } = model;
const rowOf = (hz) => Math.round(model.frequencyPosition(hz) * (ROWS - 1));
const loudestRow = (column) => column.indexOf(Math.max(...column));

test('the frequency scale runs from 70 Hz to 9 kHz in equal steps per octave', () => {
  assert.equal(model.frequencyPosition(70), 0);
  assert.equal(model.frequencyPosition(9000), 1);
  const octave = (hz) => model.frequencyPosition(2 * hz) - model.frequencyPosition(hz);
  assert.ok(Math.abs(octave(100) - octave(2000)) < 1e-9);
});

test('a tone in the spectrum lands on the row of its frequency', () => {
  const binHz = 48000 / 4096;
  for (const hz of [200, 1000, 5000]) {
    const spectrum = new Float32Array(2048).fill(-100);
    spectrum[Math.round(hz / binHz)] = -20;
    const column = new Float32Array(ROWS);
    model.sampleSpectrum(spectrum, binHz, column);
    assert.ok(Math.abs(loudestRow(column) - rowOf(hz)) <= 4, hz + ' Hz');
  }
});

test('digital silence (-Infinity dB) becomes a finite level', () => {
  const column = new Float32Array(ROWS);
  model.sampleSpectrum(new Float32Array(2048).fill(-Infinity), 11.7, column);
  assert.ok(column.every((db) => db === -200));
});

test('bands are stretched over all rows', () => {
  const column = new Float32Array(ROWS);
  model.sampleBands([-90, -60, -30], column);
  assert.deepEqual([column[0], column[ROWS - 1]], [-90, -30]);
  assert.ok(column[ROWS / 2] > -61 && column[ROWS / 2] < -59);
});

test('heights stay between 0 and 1, and a quiet voice is lifted more than its share', () => {
  const heightsFor = (peak) => {
    const column = new Float32Array(ROWS).fill(-100);
    for (let row = 150; row < 155; row++) column[row] = peak;
    model.createLeveller().level(column);
    return column;
  };
  const loud = heightsFor(-20);
  const quiet = heightsFor(-50);
  assert.ok([...loud, ...quiet].every((height) => height >= 0 && height <= 1));
  assert.ok(quiet[152] > 0.4, 'visible');
  assert.ok(loud[152] >= quiet[152]);
  assert.equal(loudestRow(loud) >= 150 && loudestRow(loud) < 155, true);
});

test('the floor is projected with old on the left, now on the right, low notes in front', () => {
  const matrix = model.cameraMatrix(1.6, 0);
  const [oldLow, nowLow, oldHigh] = [[0, 0], [1, 0], [0, 1]].map(([x, y]) => model.projectFloor(matrix, x, y));
  assert.ok(oldLow[0] < nowLow[0]);
  assert.ok(oldHigh[1] < oldLow[1], 'high notes are further up');
  for (const [x, y] of [oldLow, nowLow, oldHigh]) assert.ok(x > 0 && x < 1 && y > 0 && y < 1, 'inside the box');
});

test('no WebGL: null; a rejected shader program: null and a message', () => {
  assert.equal(openPage(null).terrain, null);
  const broken = openPage(fakeWebgl({ linkFails: true }));
  assert.equal(broken.terrain, null);
  assert.deepEqual(broken.warnings, ['voice-terrain: varyings do not match']);
});

function newestColumn(page) {
  // the last column written to the height map the graphics card gets
  const heights = page.gl.calls.findLast(({ name }) => name === 'texSubImage2D').args.at(-1);
  const head = page.gl.calls.findLast(({ name, args }) => name === 'uniform1f' && args[0].args[1] === 'head');
  const position = Math.round(head.args[1] * 1024 - 0.5);
  return Array.from({ length: ROWS }, (_, row) => heights[row * 1024 + position]);
}

test('only a voice raises the terrain, and it sinks when the voice ends', () => {
  const page = openPage(fakeWebgl());
  const { terrain } = page;
  let ms = 0;
  const drawFor = (frames) => { for (let i = 0; i < frames; i++) terrain.draw(ms += 33); };
  terrain.setSource({ bands: () => Array.from({ length: 256 }, (_, i) => (i === 128 ? -20 : -100)) });
  drawFor(20);
  assert.equal(Math.max(...newestColumn(page)), 0, 'idle: flat');
  terrain.setState('speaking');
  drawFor(20);
  assert.ok(Math.max(...newestColumn(page)) > 100);
  terrain.setState('idle');
  drawFor(60);
  assert.ok(Math.max(...newestColumn(page)) < 5);
});

test('a finer analyser is attached to a sound source once and taken off again', () => {
  const { terrain } = openPage(fakeWebgl());
  const events = [];
  const source = {
    context: { sampleRate: 48000, createAnalyser: () => ({ frequencyBinCount: 2048 }) },
    connect: (node) => events.push('connect ' + node.fftSize),
    disconnect: () => { events.push('disconnect'); throw new Error('not connected'); },
  };
  terrain.setSource(source);
  terrain.setSource(source);
  terrain.setSource(null);
  assert.deepEqual(events, ['connect 4096', 'disconnect']);
});
