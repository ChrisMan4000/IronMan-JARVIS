// Tests for frontend/public/hud-start.js and the settings block of hud.html.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { openHud, html, fakeEngine } from './hud-page.mjs';

test('loading the scripts asks nothing; starting them asks every service', async () => {
  const page = openHud({ upTo: 'hud-talk.js', starts: false, respond: () => ({ current: {}, hourly: {} }),
    globals: { WebSocket: fakeEngine().WebSocket } });
  await page.advance(10000);
  assert.deepEqual(page.requests, []);
  page.load('hud-start.js');
  await page.settle();
  for (const part of ['/health', ':8765', '/m/list', '/v1/approvals/pending', 'land-110m', 'hud-settings', '/v1/savings']) {
    assert.ok(page.asked(part).length, part);
  }
  assert.deepEqual(page.warnings, []);
});

test('a script that fails to start is reported and the others start', async () => {
  const page = openHud({ upTo: 'hud-models.js' });
  await page.settle();
  page.requests.length = 0;
  page.window.startData = () => { throw new Error('broken'); };
  page.load('hud-start.js');
  await page.settle();
  assert.ok(page.warnings.some((line) => line.startsWith('startData failed: Error: broken')));
  assert.ok(page.warnings.some((line) => line.startsWith('startMood failed:')), 'a script that is not there');
  assert.ok(page.asked('/m/list').length);
});

/* runs the settings block of hud.html; file: answer for hud-saved.json, null = not there */
function readSettings({ stored = null, file = null, width = 1600, height = 900 }) {
  const code = html.match(/<script>\n( {2}\/\* before anything draws[\s\S]*?)<\/script>/)[1];
  const page = openHud({ upTo: 'hud-settings-store.js', storage: stored === null ? {} : { jvHudS: stored }, globals: {
    innerWidth: width, innerHeight: height,
    XMLHttpRequest: class {
      open() {}
      send() { Object.assign(this, file === null ? { status: 404 } : { status: 200, responseText: file }); }
    },
  } });
  vm.runInContext(code, page.window);
  const { fps, vol, brain } = page.window.HUDS;
  return { settings: { fps, vol, brain }, isPhone: page.document.documentElement.classList.contains('phn') };
}

test('settings: the saved file wins over the browser copy, damaged ones are skipped, missing values get their default', () => {
  const stored = '{"fps":30,"vol":50}';
  assert.deepEqual(readSettings({ stored, file: '{"fps":60}' }).settings, { fps: 60, vol: 50, brain: 'HIGH' });
  assert.deepEqual(readSettings({ stored }).settings, { fps: 30, vol: 50, brain: 'HIGH' });
  assert.deepEqual(readSettings({ stored: '{broken', file: '{"fps":60}' }).settings, { fps: 60, vol: 100, brain: 'HIGH' });
  assert.deepEqual(readSettings({ stored, file: '{broken' }).settings, { fps: 30, vol: 50, brain: 'HIGH' });
  assert.deepEqual(readSettings({ file: '{"fps":"60","vol":20}' }).settings, { fps: 30, vol: 20, brain: 'HIGH' });
});

test('a narrow upright window gets the phone layout before anything draws', () => {
  assert.equal(readSettings({ width: 390, height: 844 }).isPhone, true);
  assert.equal(readSettings({ width: 844, height: 390 }).isPhone, false);
});
