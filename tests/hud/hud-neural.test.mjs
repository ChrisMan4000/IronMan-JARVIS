// Tests for frontend/public/hud-neural.js: the point cloud of the NEURAL CORE panel.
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
