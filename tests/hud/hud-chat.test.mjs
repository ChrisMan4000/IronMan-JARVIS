// Tests for frontend/public/hud-chat.js: from a question to the answer in the log.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud, chatReply } from './hud-page.mjs';

/* helper: answers of the hardware helper by path; replies: the model's answers one after the other */
function chatPage({ helper = {}, replies = ['90% confidence. Fine.'], ...options } = {}) {
  const waiting = [...replies];
  return openHud({ upTo: 'hud-token-counter.js', ...options,
    respond: ({ url }) => {
      if (url.includes('/v1/chat/')) return chatReply(waiting.length > 1 ? waiting.shift() : waiting[0]);
      const path = url.replace('http://127.0.0.1:8765', '').split('?')[0];
      return Object.hasOwn(helper, path) ? helper[path] : {};
    } });
}
async function type(page, text) {
  page.byId('tIn').value = text;
  page.byId('tSend').click();
  await page.advance(2000);
}
const models = (page) => page.asked('/v1/chat/').map((request) => request.body.messages);

test('question and answer go to the log and into the next request', async () => {
  const page = chatPage();
  await type(page, 'how are you');
  await type(page, 'and now');
  assert.deepEqual(page.log().slice(0, 2), ['user: how are you', 'jarvis: 90% confidence. Fine.']);
  const messages = models(page)[1];
  assert.deepEqual(messages.slice(1).map((message) => message.role + ' ' + message.content),
    ['user how are you', 'assistant 90% confidence. Fine.', 'user and now']);
  assert.match(messages[0].content, /^You are Jarvis.*Current date and time: Tue Dec 22 2026/s);
});

test('a failed request is reported and its question does not stay in the chat', async () => {
  const page = openHud({ upTo: 'hud-token-counter.js', respond: () => ({ status: 503, body: {} }) });
  await type(page, 'hello');
  assert.deepEqual(page.log(), ['user: hello', 'sys: Chat failed: 503']);
  assert.equal(page.run('chatMessages.length'), 1);
  assert.equal(page.run('voiceState'), 'idle');
});

test('light commands go to the bridge without the model', async () => {
  const page = chatPage({ helper: { '/hue': { ok: true, text: 'verified' } } });
  await type(page, 'turn off the office lights');
  assert.deepEqual(page.asked('/hue').map(({ url }) => url), ['http://127.0.0.1:8765/hue?room=office&state=off']);
  assert.deepEqual(page.log(), ['user: turn off the office lights', 'jarvis: Office lights off (confirmed by the bridge).']);
  assert.equal(models(page).length, 0);
});

test('links that no search returned are hidden', async () => {
  const page = chatPage({ replies: ['Yes. Links: https://made-up.example/a'] });
  await type(page, 'is it true');
  assert.deepEqual(page.log().slice(1), ['jarvis: Yes.', 'lnk: (1 link hidden: not from a web search)']);
});

test('current facts without a web search: the helper searches and the model answers from the results', async () => {
  const page = chatPage({
    replies: ['I do not know.', 'Sunny. Links: https://news.example/1'],
    helper: { '/': { tools: { web: 0 } }, '/search': { ok: true, text: 'Sunny https://news.example/1' } },
  });
  await type(page, 'latest headlines');
  assert.match(models(page)[1].at(-1).content, /^latest headlines\n\nWeb results:\nSunny/);
  assert.deepEqual(page.log(), ['user: latest headlines', 'jarvis: Sunny.', 'lnk: LINKS > news.example']);
});

/* a first answer from the web, then the text; replies: what the model says from the second question on */
async function followUp(text, replies) {
  const page = chatPage({
    replies: ['I do not know.', 'Three zones. Links: https://news.example/1', ...replies],
    helper: { '/': { tools: { web: 0 } }, '/search': { ok: true, text: 'Zones https://news.example/1' } },
  });
  await type(page, 'latest fireworks in Berlin');
  await type(page, text);
  return page;
}
const searches = (page) => page.asked('/search').map(({ url }) => decodeURIComponent(url.split('q=')[1]));

test('a follow-up after a web answer is searched with the topic of the chat', async () => {
  const page = await followUp('the violence was there', ['0% confidence Unknown.', '"violence Berlin fireworks"', 'Some arrests. Links: https://news.example/1']);
  assert.deepEqual(searches(page), ['latest fireworks in Berlin', 'violence Berlin fireworks']);
  assert.match(models(page)[3].at(-1).content, /user: latest fireworks in Berlin\nassistant: Three zones[^]*Last message: the violence was there$/);
  assert.match(models(page)[4].at(-1).content, /^the violence was there\n\(asked about: violence Berlin fireworks\)\n\nWeb results:\nZones/);
  assert.deepEqual(page.log().slice(-2), ['jarvis: Some arrests.', 'lnk: LINKS > news.example']);
});

test('small talk after a web answer is not searched, and the question after it is no follow-up', async () => {
  const page = await followUp('tell me a joke', ['You are welcome.', 'NONE', 'Fine.']);
  assert.equal(searches(page).length, 1);
  assert.ok(page.log().includes('jarvis: You are welcome.'));
  await type(page, 'how are you');
  assert.equal(models(page).filter(([system]) => /Write only NONE/.test(system.content)).length, 1);
});

test('thanks after a web answer is answered at once', async () => {
  const page = await followUp('ok, thank you', ['You are welcome.']);
  assert.deepEqual([searches(page).length, models(page).some(([system]) => /Write only NONE/.test(system.content))], [1, false]);
});

test('a deleted chat leaves nothing to follow up', async () => {
  const page = await followUp('thank you', ['You are welcome.', 'NONE', 'Fine.']);
  page.run('lastAnswerFromWeb = true');
  page.run('resetChat')();
  assert.equal(page.run('lastAnswerFromWeb'), false);
});

test('the measured confidence replaces the guess of the model', async () => {
  const page = openHud({ upTo: 'hud-token-counter.js',
    respond: ({ url }) => (url.includes('/v1/chat/') ? { ...chatReply('0% confidence Paris.'), confidence: 97 } : {}) });
  await type(page, 'capital of France');
  assert.equal(page.log()[1], 'jarvis: 97% confidence. Paris.');
  assert.equal(page.run('chatMessages').at(-1).content, '97% confidence. Paris.');
});

test('sources of an answer without a document search are not shown', async () => {
  const page = chatPage({ replies: ['Paris.\nSources: plan.pdf'], helper: { '/': { tools: { doc: 0 } } } });
  await type(page, 'capital of France');
  assert.deepEqual(page.log().slice(1), ['jarvis: Paris.', 'src: NOTE: document search did not run, sources hidden: plan.pdf']);
});

test('an extension can take a question over', async () => {
  const page = chatPage();
  page.window.JarvisHud.onAsk((text) => text === 'show my home');
  await type(page, 'show my home');
  assert.deepEqual([page.log().length, models(page).length], [0, 0]);
});

test('a text file is sent with the next question only, a program is refused', async () => {
  class FileReader {
    readAsText(file) { this.result = file.text; this.onload(); }
  }
  const page = chatPage({ globals: { FileReader } });
  const attach = page.run('attachFile');
  attach({ name: 'tool.exe', type: '', size: 1 });
  assert.deepEqual(page.log(), ['sys: Not supported: only images and text files']);
  attach({ name: 'list.txt', type: 'text/plain', size: 9, text: 'eggs' });
  assert.equal(page.byId('tChip').textContent, 'FILE list.txt  \u2715');
  await type(page, '');
  await type(page, 'thanks for that');
  assert.equal(models(page)[0].at(-1).content, 'Please summarize this file.\n\n--- list.txt ---\neggs');
  assert.equal(models(page)[1].at(-1).content, 'thanks for that');
  assert.equal(page.byId('tChip').style.display, 'none');
});

test('the mood tag counts for one question only', async () => {
  const page = chatPage();
  page.window.jvMoodTag = (text, heard) => ({ tag: '[mood: ' + heard.mood + '] ', voiceStyle: '' });
  await page.run('ask')('hello', { mood: 'sad' });
  await page.run('ask')('again');
  assert.equal(models(page)[0].at(-1).content, '[mood: sad] hello');
  assert.deepEqual(models(page)[1].filter((message) => message.role === 'user').map((message) => message.content), ['hello', 'again']);
});

test('the model gets at most the last ten questions with their answers', async () => {
  const page = chatPage();
  for (let i = 0; i < 14; i++) await page.run('ask')('question ' + i);
  const messages = models(page).at(-1);
  assert.equal(messages.length, 22);
  assert.equal(messages[1].content, 'question 3'); // no answer without its question
  assert.equal(messages.at(-1).content, 'question 13');
});

test('the model that the hardware helper reports answers the questions, also after a reload', async () => {
  const page = chatPage({ helper: { '': { cpu_load: 5, gpu: null, model: 'new/model' } } });
  await page.settle();
  await type(page, 'hello');
  assert.equal(page.asked('/v1/chat/')[0].body.model, 'new/model');
  assert.equal(page.storage.jvModel, 'new/model');
});
