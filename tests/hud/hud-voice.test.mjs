// Tests for frontend/public/hud-voice.js: the recorded voice (record, transcribe, answer, speak) and the switches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud, fakeAudio, chatReply } from './hud-page.mjs';

function voicePage({ heard = 'what is new', answer = 'All is well here.', port } = {}) {
  const audio = fakeAudio();
  const texts = [heard].flat();
  const page = openHud({
    upTo: 'hud-token-counter.js', port, globals: audio.globals,
    respond: ({ url }) => {
      if (url.includes('/transcribe')) return { text: texts.shift() || '', language: 'EN' };
      if (url.includes('/chat/')) return chatReply(answer);
      return url.includes('/synthesize') ? { status: 500, body: {} } : {};
    },
  });
  return { page, audio };
}
const hearSentence = async ({ page, audio }) => {
  audio.loudness = 0.3;
  await page.advance(500);
  audio.loudness = 0;
  await page.advance(1500);
};
const voice = (page) => page.run('({ on: voiceOn, state: voiceState })');

test('a spoken sentence ends with silence, is transcribed, asked and answered, then he listens again', async () => {
  const hud = voicePage();
  hud.page.key('F6');
  await hearSentence(hud);
  assert.equal(hud.page.asked('/v1/speech/transcribe').length, 1);
  assert.equal(hud.page.asked('/v1/chat/')[0].body.messages.at(-1).content, 'what is new');
  assert.equal(hud.page.run('recentSpokenLanguage()'), 'en');
  await hud.page.advance(500);
  const spoken = hud.page.asked('synthesize_stream').map((request) => request.body.text).join(' ');
  assert.equal(spoken, 'All is well here.');
  assert.deepEqual({ ...voice(hud.page) }, { on: true, state: 'listening' });
});

test('silence alone is not sent; the recording starts again after ten seconds', async () => {
  const { page, audio } = voicePage();
  page.key('F6');
  await page.advance(10500);
  assert.equal(page.asked('/transcribe').length, 0);
  assert.equal(audio.recorder.state, 'recording');
  assert.equal(audio.microphones, 2);
});

test('"thanks" ends the conversation without a question', async () => {
  const hud = voicePage({ heard: 'Thanks, Jarvis!' });
  hud.page.key('F6');
  await hearSentence(hud);
  assert.equal(hud.page.asked('/v1/chat/').length, 0);
  assert.deepEqual({ ...voice(hud.page) }, { on: false, state: 'idle' });
});

test('a typed question while he listens is answered, and he goes on listening', async () => {
  const { page } = voicePage();
  page.key('F6');
  await page.advance(100);
  page.byId('tIn').value = 'typed';
  page.byId('tSend').click();
  await page.advance(1000);
  assert.equal(page.asked('/v1/chat/')[0].body.messages.at(-1).content, 'typed');
  assert.equal(page.asked('/transcribe').length, 0);
  assert.equal(voice(page).state, 'listening');
});

test('a refused microphone switches the voice off and says why', async () => {
  const { page, audio } = voicePage();
  audio.refuse = 'Permission denied';
  page.byId('tMic').click();
  assert.equal(page.byId('tMic').classList.contains('on'), true);
  await page.settle();
  assert.deepEqual(page.log(), ['sys: Microphone error: Permission denied']);
  assert.deepEqual({ ...voice(page) }, { on: false, state: 'idle' });
  assert.equal(page.byId('tMic').classList.contains('on'), false);
});

test('a recorder that cannot start frees the microphone and says why', async () => {
  const { page, audio } = voicePage();
  page.window.MediaRecorder = class { constructor() { throw new Error('no recorder'); } };
  page.run('MediaRecorder = window.MediaRecorder');
  page.byId('tMic').click();
  await page.settle();
  assert.deepEqual(page.log(), ['sys: Microphone error: no recorder']);
  assert.equal(voice(page).on, false);
  assert.equal(audio.recorder, undefined);
});

test('the wake word switches the voice on, unless it is off in the settings', async () => {
  for (const wake of [true, false]) {
    const audio = fakeAudio();
    let count = 4; // heard before this page opened: does not count
    const page = openHud({ upTo: 'hud-token-counter.js', settings: { wake }, globals: audio.globals,
      respond: ({ url }) => (url.includes(':8766') ? { wake_count: count } : {}) });
    await page.advance(1500);
    assert.equal(voice(page).on, false);
    count++;
    await page.advance(800);
    assert.equal(voice(page).on, wake);
  }
});

test('an answer without any sound is reported, one with sound is not', async () => {
  const { page } = voicePage();
  const stream = { isOver: () => false, push() {}, endPiece() {} };
  const play = (bytes) => page.run('playPiece')(stream, 'Hello.', Promise.resolve(new Response(new Uint8Array(bytes))));
  await play(4);
  assert.deepEqual(page.log(), []);
  await play(0);
  assert.deepEqual(page.log(), ['sys: (the voice failed, the reason is in voice.log)']);
});

test('the stop word clip is a 16-bit mono WAV file', async () => {
  const { page } = voicePage();
  const blob = page.run('wavBlob')([new Float32Array([0, 1]), new Float32Array([-1, 2])], 48000);
  const view = new DataView(await blob.arrayBuffer());
  assert.equal(new TextDecoder().decode(new Uint8Array(view.buffer, 0, 4)), 'RIFF');
  assert.deepEqual([view.getUint32(24, true), view.getUint16(34, true), view.getUint32(40, true)], [48000, 16, 8]);
  assert.deepEqual([44, 46, 48, 50].map((at) => view.getInt16(at, true)), [0, 32767, -32768, 32767]);
});

test('the player holds the end of a piece back and cuts its silence', () => {
  const { page, audio } = voicePage();
  page.run('ensureAudioContext(); voiceOn = true');
  const player = page.run('createStreamPlayer')(50);
  player.push(new Int16Array(24000).fill(8000)); // 1 s of sound: 0.55 s are held back
  player.push(new Int16Array(12000)); // then 0.5 s of silence
  player.endPiece();
  const played = audio.played.reduce((sum, samples) => sum + samples.length, 0);
  assert.equal(audio.volume, 0.5);
  assert.equal(played, 24000 + 1200); // the sound and 0.05 s
  assert.equal(voice(page).state, 'speaking');
});
