// Tests for frontend/public/hud-neural.js: the wave and the point cloud of the NEURAL CORE panel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud } from './hud-page.mjs';
import { plain } from './fake-page.mjs';

const page = openHud({ upTo: 'hud-neural.js' });

test('each point is joined with its nearest neighbours, every pair once', () => {
  const edges = plain(page.run('nearestEdges')([[0, 0, 0], [1, 0, 0], [5, 0, 0]], 1));
  assert.deepEqual(edges, [[0, 1], [2, 1]]);
});

test('the cloud is the same with every start, because the boot animation replays it', () => {
  const other = openHud({ upTo: 'hud-neural.js' });
  assert.deepEqual(plain(page.run('brainCloud()')), plain(other.run('brainCloud()')));
  assert.equal(page.run('brainCloud()').points.length, 220);
});

test('a half turn brings a point to the other side; nearer points are bigger', () => {
  const turn = page.run('turnPoint');
  const [x] = turn([1, 0, 0], Math.PI);
  assert.ok(Math.abs(x + 1) < 1e-9);
  assert.ok(turn([0, 0, -1], 0)[3] > turn([0, 0, 1], 0)[3]);
});

test('drawing publishes cloud and pose for the boot animation and shows the activity', () => {
  const p = { x: 0, y: 0, w: 300, h: 300 };
  page.drawn();
  const f = { t: 0, rgb: '1,2,3', color: '#fff', dim: '#aaa', core: { inhale: 0 }, soundLevel: 0 };
  for (f.t = 0; f.t <= 4000; f.t += 100) page.run('drawNeural')(f, p);
  const { neuralCloud, neuralPose } = page.window.JarvisHud.bootHandOver;
  assert.equal(neuralCloud.points.length, 220);
  assert.ok(neuralPose.rot > 0);
  assert.ok(page.drawn().includes('08%'));
});

const frameAt = (t) => ({ t, rgb: '1,2,3', color: 'rgb(60,190,235)', dim: '#aaa', core: { inhale: 0 }, soundLevel: 0 });
const box = { x: 0, y: 0, w: 300, h: 300 };
function pageWithWave(make) {
  const other = openHud({ upTo: 'hud-neural.js' });
  other.window.JarvisWave = make;
  other.scenes = [];
  other.wave = { canvas: {}, draw: (scene) => other.scenes.push(scene), restart() {},
    stage: () => other.run('JarvisWaveModel').stageAt(1) };
  other.draw = (from, to) => { for (let t = from; t <= to; t += 50) other.run('drawNeural')(frameAt(t), box); };
  return other;
}

test('without a graphics card the cloud stays and no wave is made', () => {
  let made = 0;
  const other = pageWithWave(() => { made++; return null; });
  other.draw(0, 500);
  assert.equal(made, 0);
  assert.ok(other.window.JarvisHud.bootHandOver.neuralCloud);
});

test('with a graphics card the wave gets the activity as text, in the colour of the state', () => {
  const other = pageWithWave(() => other.wave);
  other.run('hw.gpu = { load: 1 }');
  other.drawn();
  other.draw(0, 4000);
  const last = other.scenes.at(-1);
  assert.equal(last.text, '8%');
  assert.equal(last.color.length, 3);
  assert.ok(Math.abs(last.activity - 0.08) < 0.01);
  const texts = other.drawn();
  assert.ok(texts.includes('ACTIVITY') && texts.includes('STANDBY'));
  assert.ok(!texts.includes('08%'), 'the old number is gone');
  const changes = other.scenes.filter(({ text }, i) => i && text !== other.scenes[i - 1].text).length;
  assert.ok(changes <= 6, 'the number stays long enough to be read');
});

test('a browser without WebGL 2 falls back to the cloud and is asked once', () => {
  let made = 0;
  const other = pageWithWave(() => { made++; return null; });
  other.run('hw.gpu = { load: 1 }');
  other.draw(0, 500);
  assert.equal(made, 1);
  assert.ok(other.window.JarvisHud.bootHandOver.neuralCloud);
});
