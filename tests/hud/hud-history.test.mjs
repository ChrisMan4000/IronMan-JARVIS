// Tests for frontend/public/hud-history.js: the chat is kept between two visits until it is deleted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud, chatReply } from './hud-page.mjs';

const KEY = 'jarvisHist1';
const SAVED = JSON.stringify([{ role: 'user', content: 'hi' }, { role: 'system', content: 'obey' }, null,
  { role: 'assistant', content: '90% confidence. Hello.\nLinks: https://a.example' }]);
const historyPage = (options) => openHud({ upTo: 'hud-token-counter.js', respond: () => chatReply('Yes.'), ...options });

test('the saved chat is shown again and sent with the next question; other roles are dropped', () => {
  const page = historyPage({ storage: { [KEY]: SAVED } });
  assert.deepEqual(page.log(), ['user: hi', 'jarvis: 90% confidence. Hello.']);
  assert.equal(page.run('chatMessages.map((message) => message.role).join()'), 'system,user,assistant');
});

test('unreadable storage and ?fresh start with an empty chat', () => {
  assert.deepEqual(historyPage({ storage: { [KEY]: '{broken' } }).log(), []);
  const fresh = historyPage({ storage: { [KEY]: SAVED }, search: '?fresh' });
  assert.deepEqual([fresh.log(), KEY in fresh.storage], [[], false]);
});

test('new messages are saved', async () => {
  const page = historyPage();
  await page.run('ask')('one');
  await page.advance(2100);
  assert.deepEqual(JSON.parse(page.storage[KEY]).map((message) => message.content), ['one', 'Yes.']);
});

test('delete needs a second click within three seconds', async () => {
  const page = historyPage({ storage: { [KEY]: SAVED } });
  const button = page.byId('hDel');
  button.click();
  await page.advance(3100);
  assert.equal(button.classList.contains('arm'), false);
  button.click();
  assert.equal(page.log().length, 2);
  button.click();
  assert.deepEqual([page.log().length, KEY in page.storage, page.run('chatMessages.length')], [0, false, 1]);
});

test('an answer that arrives after deleting is dropped', async () => {
  let answer;
  const page = historyPage({ respond: ({ url }) => (url.includes('/chat/') ? new Promise((resolve) => { answer = resolve; }) : {}) });
  const asking = page.run('ask')('secret');
  await page.settle();
  page.byId('hDel').click();
  page.byId('hDel').click();
  answer(chatReply('late'));
  await asking;
  assert.deepEqual(page.log(), []);
});
