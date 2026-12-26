// Tests for frontend/public/hud-ring.js: the ring that replaces the brain on a PC without WebGL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud } from './hud-page.mjs';

function ringPage() {
  const page = openHud({ upTo: 'hud-ring.js' });
  const { calls } = page.run('g');
  const f = { t: 1000, W: 1600, H: 900, cx: 800, cy: 360, rgb: '1,2,3', color: '#fff', dim: '#aaa', compact: true, analyser: null, bins: null, soundLevel: 0.2,
    core: { inhale: 0.5, radius: 90, ringR: 189, speed: 1, rotation: 0.3 } };
  return { page, calls, f };
}

test('the ring is centred on the core and does not leave its area', () => {
  const { page, calls, f } = ringPage();
  calls.length = 0;
  page.run('drawRingBackground')(f);
  page.run('drawRing')(f);
  const arcs = calls.filter((call) => call.name === 'arc');
  const centred = arcs.filter(({ args: [x, y] }) => x === 800 && y === 360);
  assert.ok(centred.length > 10);
  for (const { args: [x, y, radius] } of arcs) assert.ok(Math.hypot(x - 800, y - 360) + radius < 189 * 1.6 || (x === 0 && y === 0));
});

test('the dials show the loads of the PC, and saved canvas states are given back', () => {
  const { page, calls, f } = ringPage();
  page.run('hwOk = true; hw = { cpu_load: 23, gpu: { load: 41, mem_used: 1, mem_total: 2 } }');
  calls.length = 0;
  page.run('drawRing')(f);
  const count = (name) => calls.filter((call) => call.name === name).length;
  assert.equal(count('save'), count('restore'));
  const texts = calls.filter((call) => call.name === 'fillText').map((call) => String(call.args[0]));
  for (const text of ['CPU', '23%', 'GPU', '41%', 'VRAM', '50%']) assert.ok(texts.includes(text), text + ' in ' + texts.join());
});
