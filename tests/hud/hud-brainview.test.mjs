// Tests for frontend/public/hud-brainview.js: the WebGL brain, the breathing, the wings and the title.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud, html } from './hud-page.mjs';

function brainPage({ makes = () => null, ...options } = {}) {
  const page = openHud({ upTo: 'hud-brainview.js', ...options });
  page.made = [];
  page.window.JarvisBrain = (canvas, detail) => { page.made.push({ canvas, detail }); return makes(canvas); };
  return page;
}

test('without WebGL the brain is tried once and its canvas is removed', () => {
  const page = brainPage();
  assert.equal(page.run('ensureBrain(30)'), null);
  assert.equal(page.run('ensureBrain(30)'), null);
  assert.equal(page.made.length, 1);
  assert.equal(page.byId('brainCv'), null);
});

test('detail follows the setting; ?nobrain keeps the old ring', () => {
  const page = brainPage({ settings: { brain: 'MED' }, makes: (canvas) => ({ canvas }) });
  assert.equal(page.run('ensureBrain(30)').canvas, page.byId('brainCv'));
  assert.deepEqual([page.made[0].detail.detail, page.made[0].detail.fps], [0.75, 30]);
  assert.equal(brainPage({ search: '?nobrain' }).run('ensureBrain(30)'), undefined);
});

test('a dropped WebGL picture is replaced, on a phone and on a PC, five times at most', () => {
  for (const phone of [true, false]) {
    const page = brainPage({ phone, makes: (canvas) => ({ canvas }) });
    for (let i = 0; i < 7; i++) page.run('ensureBrain(30)')?.canvas.dispatch('webglcontextlost');
    assert.equal(page.made.length, 5);
    assert.equal(page.run('ensureBrain(30)'), null);
    assert.equal(page.byId('brainCv'), null);
  }
});

test('he breathes faster while thinking, and the ring follows the breath', () => {
  const page = brainPage();
  const breathe = (state) => {
    page.run(`voiceState = '${state}'`);
    let core;
    for (let t = 0; t < 10000; t += 33) core = page.run('updateBreath')(t, 100, 0);
    return core;
  };
  const calm = breathe('idle').speed;
  const busy = breathe('thinking');
  assert.ok(busy.speed > calm * 2);
  assert.ok(busy.radius >= 100 && busy.radius <= 105);
  assert.equal(busy.ringR, busy.radius * 2.1);
});

test('the title shows the credit line that hud.html sets', () => {
  assert.equal(html.split('customized by Chris').length, 2);
  const page = brainPage();
  page.run('drawTitle')({ t: 0, W: 1600, H: 900, cx: 800, cy: 360, rgb: '1,2,3', color: '#fff', dim: '#aaa',
    core: page.run('updateBreath')(0, 100, 0) });
  const texts = page.drawn();
  assert.ok(texts.includes('customized by Chris'));
  assert.ok(texts.some((text) => text.includes('CLICK THE RING')));
});
