// Tests for frontend/public/hud-shared.js and the contract between hud.html and its scripts.
// No packages needed (Node 22 or newer):   node --test "tests/hud/*.test.mjs"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import vm from 'node:vm';

const pub = new URL('../../frontend/public/', import.meta.url);
const read = (name) => readFileSync(new URL(name, pub), 'utf8').replaceAll('\r\n', '\n'); // Windows checkouts have CRLF

function loadShared(port = '5173', { localStorage, ...more } = {}) {
  const window = { location: { port }, ...more };
  vm.runInNewContext(read('hud-shared.js'), { window, location: window.location, localStorage });
  return window.JarvisHud;
}

test('layout matches the HUD formulas for a 16:9 screen (compact)', () => {
  const L = loadShared().layout(1600, 900);
  assert.equal(L.cmp, true);
  assert.equal(L.u, 900 / 1440);
  assert.equal(L.pw, 1600 * 0.16);
  assert.equal(L.R1, 1600 - L.m - 2 * L.pw - L.gap);
  assert.equal(L.mh0, 900 * 0.93 - L.my0);
  assert.deepEqual([L.cx, L.cy, L.coreR], [800, 360, Math.min(900 * 0.115, 1600 * 0.06)]);
});

test('wide screens are not compact and get narrower panels', () => {
  const L = loadShared().layout(3440, 1000);
  assert.equal(L.cmp, false);
  assert.equal(L.pw, 3440 * 0.11);
});

test('nine panels in reveal order, the network panel spans two columns', () => {
  const H = loadShared(), L = H.layout(1600, 900), P = H.panels(L);
  assert.deepEqual(Array.from(P, (p) => p.id), ['hardware', 'diagnostics', 'core', 'biometric', 'chrono', 'atmospherics', 'network', 'stream', 'neural']);
  const net = P.find((p) => p.id === 'network');
  assert.equal(net.w, 2 * L.pw + L.gap);
  for (const p of P) assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.w <= 1600 + 1e-9 && p.y + p.h <= 900 + 1e-9, p.id + ' inside the window');
});

test('the world map fits inside the network panel and keeps its aspect ratio', () => {
  const H = loadShared(), L = H.layout(1600, 900), net = H.panels(L).find((p) => p.id === 'network'), A = H.mapArea(net, L.u);
  assert.ok(A.x >= net.x && A.x + A.w <= net.x + net.w);
  assert.ok(A.top >= net.y && A.top + A.h <= net.y + net.h);
  assert.ok(Math.abs(A.w / A.h - 360 / (A.latTop - A.latBottom)) < 1e-9);
});

test('wings sit between the inner panels and the core ring', () => {
  const H = loadShared(), L = H.layout(3440, 1000), ringR = L.coreR * 2.1, Wg = H.wings(L, ringR);
  assert.ok(Wg.xl < Wg.gl && Wg.gl < L.cx && L.cx < Wg.gr2 && Wg.gr2 < Wg.xr);
  assert.ok(Wg.wl > 0 && Wg.wr > 0);
});

test('helper address: direct on this PC, through /helper behind the LAN gateway', () => {
  assert.equal(loadShared('5173').helperUrl('/x'), 'http://127.0.0.1:8765/x');
  assert.equal(loadShared('8443').helperUrl('/x'), '/helper/x');
});

test('ask handlers: any handler returning true consumes the message; log line handlers all run', () => {
  const H = loadShared();
  assert.equal(H.handleAsk('hi'), false);
  const seen = [];
  H.onAsk((t) => { seen.push('a:' + t); return false; });
  H.onAsk((t) => t === 'mine');
  assert.equal(H.handleAsk('mine'), true);
  assert.equal(H.handleAsk('other'), false);
  let lines = 0; H.onLogLine(() => lines++); H.onLogLine(() => lines++); H.logLineAdded('sys');
  assert.equal(lines, 2);
  assert.deepEqual(seen, ['a:mine', 'a:other']);
});

test('hud.html loads hud-shared.js before every other script', () => {
  const html = read('hud.html');
  const first = html.search(/<script[\s>]/);
  assert.equal(html.indexOf('<script src="hud-shared.js"></script>'), first);
});

test('the page scripts of hud.html exist and are the ones listed in hud-shared.js, in this order', () => {
  const listed = read('hud-shared.js').match(/loaded in this order:([\s\S]*?)\n\n/)[1].match(/hud-[\w-]+/g);
  const html = read('hud.html');
  const inPage = [...html.matchAll(/<script src="(hud-[\w-]+)\.js"/g)].map((m) => m[1]);
  const written = html.match(/of \[([^\]]+)\]\) document\.write/)[1].match(/hud-[\w-]+/g); // the boot animation
  assert.deepEqual([...inPage, ...written], listed);
  const optional = ['hud-home', 'hud-local']; // made by the installer, or private
  for (const name of listed) assert.ok(optional.includes(name) || existsSync(new URL(name + '.js', pub)), name);
});

test('hud.html keeps the marks that the build scripts replace', () => {
  const html = read('hud.html');
  for (const mark of ['<meta charset="utf-8"><title>', '<script src="hud-home.js" onerror="this.remove()"></script>',
    '<script src="hud-local.js" onerror="this.remove()"></script>', 'customized by Chris']) {
    assert.equal(html.split(mark).length, 2, mark);
  }
});

test('the scripts only use JarvisHud members that hud-shared.js documents and defines', () => {
  const H = loadShared();
  const known = new Set(Object.keys(H));
  const documented = read('hud-shared.js').split('*/')[0];
  const files = readdirSync(pub).filter((file) => /^hud.*\.(js|html)$/.test(file) && file !== 'hud-shared.js');
  assert.ok(files.length > 20);
  for (const file of files) {
    for (const [, name] of read(file).matchAll(/JarvisHud\.([A-Za-z]+)/g)) assert.ok(known.has(name), file + ' uses JarvisHud.' + name);
  }
  const handOver = Object.keys(H.bootHandOver);
  for (const name of handOver) assert.match(documented, new RegExp('^ {5}' + name + '\\b', 'm'), name);
  const used = [...read('hud-boot.js').matchAll(/handOver\.([A-Za-z]+)/g)].map((m) => m[1]);
  assert.ok(used.length > 5);
  for (const name of used) assert.ok(handOver.includes(name), 'bootHandOver.' + name);
});

test('COMPACT in the settings counts for every caller that does not say otherwise', () => {
  const H = loadShared('5173', { HUDS: { compact: true } });
  assert.equal(H.layout(3440, 1000).cmp, true);
  assert.equal(H.layout(3440, 1000, false).cmp, false);
});

test('wake word and voice engine have their own addresses, direct and behind the gateway', () => {
  const [direct, phone] = [loadShared(), loadShared('8443')];
  assert.deepEqual([direct.wakeUrl(), direct.voiceUrl('/mood')], ['http://127.0.0.1:8766', 'http://127.0.0.1:8767/mood']);
  assert.deepEqual([phone.wakeUrl(), phone.voiceUrl('/mood')], ['/wake', '/voice/mood']);
});

test('routeDirectRequests: behind the gateway the direct helper addresses of extension scripts are rewritten, other requests are not', () => {
  const asked = [];
  const fetch = (url, options) => asked.push([url, options]);
  const window = { location: { port: '8443' }, fetch };
  vm.runInNewContext(read('hud-shared.js'), { window, location: window.location });
  assert.equal(window.fetch, fetch, 'loading alone changes nothing');
  window.JarvisHud.routeDirectRequests();
  const options = { method: 'POST' };
  window.fetch('http://127.0.0.1:8765/some/page', options);
  window.fetch('http://127.0.0.1:8766/');
  window.fetch('/v1/savings');
  assert.deepEqual(asked, [['/helper/some/page', options], ['/wake/', undefined], ['/v1/savings', undefined]]);
  const direct = { location: { port: '5173' }, fetch };
  vm.runInNewContext(read('hud-shared.js'), { window: direct, location: direct.location });
  direct.JarvisHud.routeDirectRequests();
  assert.equal(direct.fetch, fetch);
});

test('storage: values are kept, null removes them, and a blocked storage is no error', () => {
  const kept = new Map();
  const localStorage = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value), removeItem: (key) => kept.delete(key) };
  const H = loadShared('5173', { localStorage });
  H.writeStorage('a', '1');
  assert.equal(H.readStorage('a'), '1');
  H.writeStorage('a', null);
  assert.equal(H.readStorage('a'), null);
  const blocked = loadShared(); // no localStorage at all
  assert.doesNotThrow(() => blocked.writeStorage('a', '1'));
  assert.equal(blocked.readStorage('a'), null);
});

test('the phone layout needs a narrow and clearly upright window', () => {
  const { isPhone } = loadShared();
  assert.deepEqual([[390, 844], [820, 862], [820, 860], [821, 1200], [844, 390]].map(([W, H]) => isPhone(W, H)), [true, true, false, false, false]);
});

test('helperJson: a failed status or an error in the answer is an error with the reason of the helper', async () => {
  const ask = (response) => {
    const window = { location: { port: '5173' } };
    vm.runInNewContext(read('hud-shared.js'), { window, location: window.location, fetch: async () => response });
    return window.JarvisHud.helperJson('/x');
  };
  assert.deepEqual(await ask({ ok: true, json: async () => ({ ok: false }) }), { ok: false });
  await assert.rejects(ask({ ok: true, json: async () => ({ error: 'unknown model' }) }), { message: 'unknown model' });
  await assert.rejects(ask({ ok: false, status: 403, json: async () => ({ text: 'refused', error: 'forbidden' }) }), { message: 'refused' });
  await assert.rejects(ask({ ok: false, status: 502, json: async () => { throw new SyntaxError('no JSON'); } }), { message: 'HTTP 502' });
});
