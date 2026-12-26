// Tests for frontend/public/hud-log.js: the chat log.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud } from './hud-page.mjs';

test('text is never read as HTML; bold, predictions, bullets and web links are shown', () => {
  const page = openHud({ upTo: 'hud-log.js' });
  page.run('add')('jarvis', '<img src=x> **big** ~~later~~\n* item https://a.example/b');
  const [line] = page.byId('log').children;
  assert.equal(line.textContent, '<img src=x> big later\n\u2022 item https://a.example/b');
  assert.equal(line.querySelector('img'), null);
  assert.equal(line.querySelector('b').textContent, 'big');
  assert.equal(line.querySelector('i').textContent, 'later');
  assert.equal(line.querySelector('a').href, 'https://a.example/b');
});

test('the log keeps the newest 400 lines and reports status lines', () => {
  const page = openHud({ upTo: 'hud-log.js' });
  const seen = [];
  page.window.JarvisHud.onLogLine((className) => seen.push(className));
  for (let i = 0; i < 405; i++) page.run('add')('user', 'line ' + i);
  page.run('add')('sys', 'last');
  page.run('addAnswer')('90% confidence. Yes.'); // answers of the model are not reported
  assert.deepEqual([page.log().length, page.log()[0], page.log().at(-1)], [400, 'user: line 7', 'jarvis: 90% confidence. Yes.']);
  assert.deepEqual(seen, ['sys']);
});

test('the confidence is coloured by its value and always named', () => {
  const page = openHud({ upTo: 'hud-log.js' });
  for (const answer of ['NN90%. Yes.', '60% confidence. Maybe.', '20% confidence. No.']) page.run('addAnswer')(answer);
  const marks = page.document.querySelectorAll('.jvConf').map((mark) => [mark.textContent, mark.style.color]);
  assert.deepEqual(marks, [['90% confidence', '#8fe6b8'], ['60% confidence', '#ff9a3d'], ['20% confidence', '#ff4d4d']]);
});

test('sources: missing documents are reported, the rest are links; only web links get a host name', async () => {
  const page = openHud({ upTo: 'hud-log.js', respond: ({ url }) => ({ exists: !url.includes('gone') }) });
  await page.run('addSources')(['plan 1.pdf', 'gone.pdf'], ['https://www.a.example/x', 'javascript:alert(1)']);
  assert.deepEqual(page.log(), ['src: WARNING: source not found: gone.pdf', 'src: plan 1.pdf', 'lnk: LINKS > a.example']);
  assert.equal(page.document.querySelector('.src a').href, 'http://127.0.0.1:8765/doc?f=plan%201.pdf');
});

test('an offline helper is no proof that a document is missing', async () => {
  const page = openHud({ upTo: 'hud-log.js', respond: () => { throw new Error('offline'); } });
  await page.run('addSources')(['plan.pdf'], []);
  assert.deepEqual(page.log(), ['src: plan.pdf']);
});
