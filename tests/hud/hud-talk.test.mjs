// Tests for frontend/public/hud-talk.js: hud.html?talk=1 from a phone widget.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud, fakeAudio, fakeEngine, chatReply } from './hud-page.mjs';

function talkPage(search, prepare = () => {}) {
  const audio = fakeAudio();
  prepare(audio);
  const page = openHud({ upTo: 'hud-talk.js', search, settings: { qv: false },
    respond: ({ url }) => (url.includes('/chat/') ? chatReply('Yes.') : {}),
    globals: { ...audio.globals, WebSocket: fakeEngine().WebSocket } });
  return { page, audio };
}
const questions = (page) => page.asked('/v1/chat/').map((request) => request.body.messages.at(-1).content);

test('without ?talk=1 nothing happens', async () => {
  const { page } = talkPage('?ask=brief');
  await page.advance(1000);
  assert.equal(page.run('voiceOn'), false);
});

test('talk switches the voice on and a reload does not repeat it', async () => {
  const { page } = talkPage('?talk=1');
  await page.advance(1000);
  assert.deepEqual([page.run('voiceOn'), page.run('voiceState'), page.replacedUrl], [true, 'listening', '/hud.html']);
  assert.deepEqual(questions(page), []);
  page.document.hidden = true;
  page.document.dispatch('visibilitychange');
  assert.equal(page.run('voiceOn'), false);
});

test('only the fixed questions can be asked by a link', async () => {
  const { page } = talkPage('?talk=1&ask=brief');
  await page.advance(1000);
  assert.match(questions(page)[0], /^Give me a short briefing/);
  for (const ask of ['open the door', 'constructor']) {
    const other = talkPage('?talk=1&ask=' + encodeURIComponent(ask)).page;
    await other.advance(1000);
    assert.deepEqual(questions(other), [], ask);
  }
});

test('a blocked microphone shows what to do, and a tap tries again', async () => {
  const { page, audio } = talkPage('?talk=1', (sound) => { sound.refuse = 'denied'; });
  await page.settle();
  assert.match(page.byId('jvTalk').textContent, /^MICROPHONE BLOCKED/);
  audio.refuse = null;
  page.byId('jvTalk').click();
  await page.advance(1000);
  assert.equal(page.byId('jvTalk'), null);
  assert.equal(page.run('voiceOn'), true);
});
