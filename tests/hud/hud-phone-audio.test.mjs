// Tests for frontend/public/hud-phone-audio.js: the sound of the phone page in the audio thread.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../../frontend/public/hud-phone-audio.js', import.meta.url), 'utf8');
const BLOCK = 128;
function processor(sampleRate = 48000) {
  const sent = [];
  const registered = {};
  class AudioWorkletProcessor {
    constructor() { this.port = { postMessage: (buffer) => sent.push(new Int16Array(buffer)) }; }
  }
  vm.runInNewContext(code, { AudioWorkletProcessor, sampleRate, registerProcessor: (name, type) => { registered[name] = type; }, ArrayBuffer });
  const node = new registered['jv-phone']();
  let time = 0;
  return {
    sent,
    tell: (data) => node.port.onmessage({ data }),
    /* runs `seconds` with wave(t) at the microphone and returns what the speaker got */
    run(seconds, wave = () => 0) {
      const heard = [];
      for (let i = 0; i < (seconds * sampleRate) / BLOCK; i++) {
        const input = Float32Array.from({ length: BLOCK }, () => wave(time++ / sampleRate));
        const output = new Float32Array(BLOCK);
        assert.equal(node.process([[input]], [[output]]), true);
        heard.push(...output);
      }
      return heard;
    },
  };
}
const tone = (frequency) => (t) => 0.5 * Math.sin(2 * Math.PI * frequency * t);
const loudest = (samples) => samples.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
const voice = (seconds, value = 16384) => new Int16Array(24000 * seconds).fill(value).buffer;

test('microphone: pieces of 512 samples at 16 kHz; speech passes, what lies above 8 kHz does not', () => {
  for (const rate of [48000, 44100]) {
    const speech = processor(rate);
    speech.run(1, tone(1000));
    assert.ok(speech.sent.every((piece) => piece.length === 512));
    assert.ok(Math.abs(speech.sent.length * 512 - 16000) < 1024);
    assert.ok(Math.abs(loudest(speech.sent[5]) - 16384) < 700, 'loudness stays');
    const hiss = processor(rate);
    hiss.run(1, tone(12000));
    assert.ok(loudest(hiss.sent[5]) < 200, 'no folded hiss');
  }
});

test('voice: starts with a cushion of 0.25 s, then plays at the right length', () => {
  const phone = processor();
  phone.tell(voice(0.1));
  assert.equal(loudest(phone.run(0.05)), 0);
  phone.tell(voice(0.2));
  const heard = phone.run(0.5);
  const loud = heard.filter((sample) => Math.abs(sample - 0.5) < 0.001).length / 48000;
  assert.ok(Math.abs(loud - 0.3) < 0.01, loud + ' s played');
});

test('a short rest is played after 0.2 s without new sound', () => {
  const phone = processor();
  phone.tell(voice(0.05));
  assert.ok(loudest(phone.run(0.4)) > 0.49);
});

test('flush drops everything with a short fade; pause waits and play goes on', () => {
  const phone = processor();
  phone.tell(voice(1));
  phone.run(0.1);
  phone.tell('pause');
  assert.ok(Math.abs(phone.run(0.1).at(-1)) < 1e-6);
  phone.tell('play');
  assert.ok(loudest(phone.run(0.1)) > 0.49);
  phone.tell('flush');
  const [first, ...rest] = phone.run(0.2);
  assert.ok(first > 0.4 && rest.at(-1) < 1e-6);
});

test('at most three seconds wait, the oldest sound goes first', () => {
  const phone = processor();
  for (let i = 0; i < 5; i++) phone.tell(voice(1, 1000 * (i + 1)));
  const heard = phone.run(4);
  assert.ok(Math.abs(heard[100] - 3000 / 32768) < 0.001);
});
