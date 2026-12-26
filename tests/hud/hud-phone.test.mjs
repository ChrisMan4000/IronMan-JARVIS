// Tests for frontend/public/hud-phone.js: the phone layout, full screen and the Add to Home Screen button.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud } from './hud-page.mjs';

const phonePage = (options) => openHud({ upTo: 'hud-phone.js', phone: true, search: '?nobrain', ...options });

test('the phone view shows title, and what a tap does or what he is doing', () => {
  const page = phonePage();
  const sound = { soundLevel: 0, frameRateLimit: 30 };
  const texts = () => page.byId('pcv').getContext('2d').calls.splice(0).filter((call) => call.name === 'fillText').map((call) => call.args[0]);
  page.run('drawPhone')(0, 390, 844, sound);
  page.run('drawPhone')(1000, 390, 844, sound);
  assert.ok(texts().some((text) => text.startsWith('Connecting to')));
  page.run('drawPhone')(5000, 390, 844, sound);
  assert.deepEqual(texts(), ['J . A . R . V . I . S .', 'TAP BRAIN TO TALK']);
  page.run("voiceState = 'listening'");
  page.run('drawPhone')(5100, 390, 844, sound);
  assert.ok(texts().includes('LISTENING'));
});

test('the first tap asks for full screen once; a refusal is fine', async () => {
  const page = phonePage();
  let requests = 0;
  page.document.documentElement.requestFullscreen = async () => { requests++; throw new Error('not allowed'); };
  const taps = page.document.listeners.pointerdown;
  assert.equal(taps.length, 1);
  page.document.removeEventListener = (type, listener) => { page.document.listeners[type] = taps.filter((tap) => tap !== listener); };
  page.document.dispatch('pointerdown');
  page.document.dispatch('pointerdown');
  await page.settle();
  assert.equal(requests, 1);
});

test('Add to Home Screen: a guide, until it was closed once', () => {
  const page = phonePage();
  page.byId('a2hs').click();
  assert.equal(page.byId('a2hsP').style.display, 'block');
  page.byId('a2hsP').querySelector('button').click();
  assert.equal(page.byId('a2hs'), null);
  assert.equal(phonePage({ storage: page.storage }).byId('a2hs'), null);
});

test('a PC and the installed app get no Add to Home Screen button', () => {
  assert.equal(openHud({ upTo: 'hud-phone.js' }).byId('a2hs'), null);
  const installed = phonePage({ globals: { matchMedia: () => ({ matches: true }) } });
  assert.equal(installed.byId('a2hs'), null);
});
