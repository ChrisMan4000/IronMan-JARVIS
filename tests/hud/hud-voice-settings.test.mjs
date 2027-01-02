// Tests for frontend/public/hud-voice-settings.js: the VOICE section for the live voice engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud, fakeEngine } from './hud-page.mjs';

const VOICES = [{ id: 'jarvis', label: 'JARVIS', kind: 'design', desc: 'British butler' }, { id: 'ryan', label: 'RYAN', kind: 'custom', desc: 'Character' },
  { id: 'clip_me', label: 'MY_CLIP', kind: 'clone', desc: 'Clone of your clip' }];
async function settingsPage({ connected = true, respond } = {}) {
  const engine = fakeEngine();
  const page = openHud({ upTo: 'hud-voice-settings.js', respond, globals: { WebSocket: engine.WebSocket } });
  if (connected) {
    engine.open();
    engine.say({ type: 'hello', voices: VOICES, styles: ['neutral', 'custom'] });
  }
  await page.settle();
  const visible = (id) => page.byId(id).style.display !== 'none';
  const choose = (id, value) => {
    page.byId(id).value = value;
    page.byId(id).onchange({ target: page.byId(id) });
  };
  return { page, engine, visible, choose };
}

test('a PC that never had an engine sees only the old voice settings', async () => {
  const { visible } = await settingsPage({ connected: false });
  assert.deepEqual(['jvQvEngRow', 'jvQv', 'jvCbGrp'].map(visible), [false, false, true]);
});

test('with an engine its rows replace the old ones, and an engine that goes away is reported', async () => {
  const { page, engine, visible } = await settingsPage();
  assert.deepEqual(['jvQvEngRow', 'jvQv', 'jvCbGrp', 'jvQvSt'].map(visible), [true, true, false, false]);
  engine.close();
  assert.equal(page.byId('jvQvSt').textContent, 'ENGINE STARTING / OFFLINE');
});

test('voices are grouped; a clone has no style; a chosen voice goes to the engine', async () => {
  const { page, engine, choose } = await settingsPage();
  const groups = page.byId('jvQvVoice').children.map((group) => [group.label, group.children[0].textContent]);
  assert.deepEqual(groups, [['DESIGNED', 'JARVIS \u00b7 British butler'], ['CHARACTERS (QWEN)', 'RYAN'], ['YOUR CLIPS (CLONED)', 'MY CLIP']]);
  choose('jvQvVoice', 'clip_me');
  assert.equal(page.byId('jvQvStyle').disabled, true);
  assert.equal(engine.sent.at(-1).settings.voice, 'clip_me');
  choose('jvQvVoice', 'ryan');
  assert.equal(page.byId('jvQvStyle').disabled, false);
});

test('the own style field shows only with the style CUSTOM', async () => {
  const { visible, choose } = await settingsPage();
  assert.equal(visible('jvQvCustom'), false);
  choose('jvQvStyle', 'custom');
  assert.equal(visible('jvQvCustom'), true);
});

test('MORE opens and closes', async () => {
  const { page, visible } = await settingsPage();
  const more = page.byId('jvQvMoreB');
  const state = () => [visible('jvQvMore'), more.querySelector('.jvexp')['aria-expanded']];
  assert.deepEqual(state(), [false, 'false']);
  more.click();
  assert.deepEqual(state(), [true, 'true']);
  more.click();
  assert.deepEqual(state(), [false, 'false']);
});

test('an uploaded clip becomes the voice; a refused one says why', async () => {
  let answer = { ok: true, id: 'clip_new', label: 'NEW', file: 'new.wav' };
  const { page } = await settingsPage({ respond: () => answer });
  const upload = async () => {
    page.byId('jvQvFile').files = [{ name: 'my voice.wav' }];
    await page.byId('jvQvFile').onchange();
    return page.byId('jvQvUpH').textContent;
  };
  assert.match(await upload(), /^ADDED: NEW/);
  assert.equal(page.window.HUDS.qv_voice, 'clip_new');
  assert.ok(page.asked('http://127.0.0.1:8767/upload?name=my%20voice.wav').length);
  answer = { ok: false, msg: 'too short' };
  assert.equal(await upload(), 'FAILED: too short');
  assert.equal(page.byId('jvQvUp').disabled, false);
});

test('only own clips can be deleted, after a second click', async () => {
  const { page } = await settingsPage({ respond: () => ({ msg: 'DELETED' }) });
  page.byId('jvVmB').click();
  const rows = page.byId('jvVmList').children;
  assert.deepEqual(rows.map((row) => row.querySelector('input').value), ['MY_CLIP']);
  const remove = rows[0].querySelectorAll('button')[1];
  remove.click();
  assert.equal(remove.textContent, 'SURE?');
  await page.advance(4100);
  assert.equal(remove.textContent, 'DELETE');
  remove.click();
  remove.click();
  await page.settle();
  assert.deepEqual(page.asked('/voice?').map(({ url }) => url), ['http://127.0.0.1:8767/voice?action=delete&id=clip_me']);
  assert.equal(rows[0].querySelector('.jvshmsg').textContent, 'DELETED');
});

test('an open list of own clips shows a new clip at once', async () => {
  const { page } = await settingsPage({ respond: () => ({ ok: true, id: 'clip_new', label: 'NEW', file: 'new.wav' }) });
  page.byId('jvVmB').click();
  page.byId('jvQvFile').files = [{ name: 'new.wav' }];
  await page.byId('jvQvFile').onchange();
  const names = page.byId('jvVmList').children.map((row) => row.querySelector('input').value);
  assert.deepEqual(names, ['MY_CLIP', 'NEW']);
});
