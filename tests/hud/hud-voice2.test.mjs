// Tests for frontend/public/hud-voice2.js: the live voice engine as ears and mouth of the HUD.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud, fakeEngine, fakeAudio, chatReply } from './hud-page.mjs';

const VOICES = [{ id: 'jarvis', label: 'JARVIS', kind: 'design' }, { id: 'clip_me', label: 'ME', kind: 'clone' }];
async function livePage({ connected = true, ...options } = {}) {
  const engine = fakeEngine();
  const audio = fakeAudio();
  const page = openHud({ upTo: 'hud-voice2.js', settings: { qv: true, vol: 80 }, ...options,
    respond: ({ url }) => (url.includes('/chat/') ? chatReply('90% confidence. It costs 5 €.') : {}),
    globals: { WebSocket: engine.WebSocket, ...audio.globals } });
  if (connected) {
    engine.open();
    engine.say({ type: 'hello', voices: VOICES, styles: ['neutral'] });
  }
  return { page, engine, audio };
}
const state = (page) => page.run('voiceState');

test('the engine gets the settings once, and again when one changes; the voice only when it is another one', async () => {
  const { page, engine } = await livePage();
  await page.advance(3000);
  assert.equal(engine.sent.length, 1);
  const { settings } = engine.sent[0];
  assert.deepEqual([settings.voice, settings.volume, settings.chunk, settings.barge_ms, settings.mood], ['jarvis', 80, 8, 250, false]);
  const set = page.run('JarvisSettings.set');
  set('qv_sens', 'HIGH');
  assert.deepEqual([engine.sent[1].settings.barge_ms, 'voice' in engine.sent[1].settings], [150, false]);
  set('qv_voice', 'clip_me');
  assert.equal(engine.sent[2].settings.voice, 'clip_me');
  assert.equal(page.window.jvQvKind(), 'clone');
});

test('a heard sentence is asked and the answer is spoken by the engine', async () => {
  const { page, engine, audio } = await livePage();
  page.key('F6');
  engine.say({ type: 'heard', text: 'what does it cost', lang: 'EN' });
  await page.advance(100);
  assert.deepEqual(engine.sentTypes(), ['settings', 'on', 'say']);
  const say = engine.sent.at(-1);
  assert.deepEqual([say.text, say.lang], ['It costs 5 €.', 'en']);
  assert.equal(audio.microphones, 0); // the microphone belongs to the engine
  engine.say({ type: 'state', state: 'speaking' });
  assert.equal(state(page), 'speaking');
  engine.say({ type: 'said', id: say.id, interrupted: true });
  await page.settle();
  assert.equal(page.log().at(-1), 'sys: (interrupted)');
  assert.equal(state(page), 'listening');
  page.key('F6');
  assert.equal(engine.sentTypes().at(-1), 'off');
});

test('a typed question while he listens is answered and spoken', async () => {
  const { page, engine } = await livePage();
  page.key('F6');
  page.byId('tIn').value = 'typed';
  page.byId('tSend').click();
  await page.advance(100);
  assert.equal(page.asked('/v1/chat/')[0].body.messages.at(-1).content, 'typed');
  assert.equal(engine.sentTypes().at(-1), 'say');
});

test('talking over Jarvis shows LISTENING, and SPEAKING again when it was only echo', async () => {
  const { page, engine } = await livePage();
  page.key('F6');
  engine.say({ type: 'heard', text: 'hello', lang: 'en' });
  await page.advance(100);
  engine.say({ type: 'state', state: 'speaking' });
  engine.say({ type: 'hearing', on: true });
  assert.equal(state(page), 'listening');
  engine.say({ type: 'hearing', on: false });
  assert.equal(state(page), 'speaking');
  page.key('Escape');
  assert.equal(engine.sentTypes().at(-1), 'stop');
});

test('a lost connection ends the answer and is opened again', async () => {
  const { page, engine } = await livePage();
  page.key('F6');
  engine.say({ type: 'heard', text: 'hello', lang: 'en' });
  await page.advance(100);
  engine.close();
  await page.settle();
  assert.equal(page.window.jvQvLive(), false);
  assert.equal(page.run('player'), null);
  await page.advance(3100);
  assert.equal(engine.sockets.length, 2);
});

test('while a known engine is offline no other voice speaks for it; without one the recorded voice does', async () => {
  for (const seen of [true, false]) {
    const { page } = await livePage({ connected: false, storage: seen ? { jvQvSeen: '1' } : {} });
    page.run('ensureAudioContext(); voiceOn = true');
    page.run('speak')('Hello there.').catch(() => {});
    await page.settle();
    assert.equal(page.asked('synthesize').length > 0, !seen);
  }
});

test('the loudness of the engine drives the picture', async () => {
  const { page, engine } = await livePage();
  page.key('F6');
  await page.settle();
  const bins = new Uint8Array(4);
  engine.say({ type: 'lvl', mic: 0.1, out: 0 });
  page.run('micAnalyser').getByteFrequencyData(bins);
  assert.ok(bins[0] > 100);
  engine.say({ type: 'spec', src: 'mic', db: [1, 2] });
  assert.deepEqual([...page.run('micAnalyser').bands()], [1, 2]);
  await page.advance(300);
  assert.equal(page.run('micAnalyser').bands(), null);
});

test('broken and unknown messages are ignored', async () => {
  const { page, engine } = await livePage();
  engine.sockets[0].onmessage({ data: '{broken' });
  engine.say({ type: 'constructor' });
  engine.say({ type: 'heard', text: 'the voice is off', lang: 'en' });
  await page.advance(100);
  assert.equal(page.asked('/v1/chat/').length, 0);
});

test('on the phone one microphone stays open: muted with the voice off, and only closing it ends it', async () => {
  const { page, audio, engine } = await livePage({ port: '8443', connected: false });
  await page.settle();
  assert.equal(engine.sockets[0].url, 'wss://pc:8443/voice/phone');
  assert.equal(audio.microphones, 1);
  const open = () => page.run('requestMicrophone()');
  const [track] = (await open()).getAudioTracks();
  assert.equal(track.enabled, true);
  page.run('releaseMicrophone')(await open());
  await open();
  assert.deepEqual([audio.microphones, audio.stoppedTracks], [1, 0]);
  page.run('setVoiceOn(false)');
  assert.equal(track.enabled, false);
  page.run('closeMicrophone()');
  await open();
  assert.deepEqual([audio.microphones, audio.stoppedTracks], [2, 1]);
});

test('a phone browser without audio worklets keeps the recorded voice', async () => {
  const { page, engine, audio } = await livePage({ port: '8443' });
  page.byId('tMic').click();
  await page.settle();
  assert.match(page.log()[0], /^sys: LIVE VOICE NOT POSSIBLE HERE/);
  assert.equal(audio.recorder.state, 'recording');
  assert.ok(!engine.sentTypes().includes('on'));
});
