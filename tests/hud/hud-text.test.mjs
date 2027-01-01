// Tests for frontend/public/hud-text.js: recognising questions, splitting answers, and turning answers into speech.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud } from './hud-page.mjs';
import { plain } from './fake-page.mjs';

const page = openHud({ upTo: 'hud-text.js' });
const call = (name, ...args) => plain(page.run(name)(...args));

test('light commands in English and German, one or more rooms', () => {
  const both = { rooms: ['kitchen', 'office'], state: 'on' };
  assert.deepEqual(call('parseLightCommand', 'Turn on the kitchen and the office lights'), both);
  assert.deepEqual(call('parseLightCommand', 'switch the lights off in the bedroom'), { rooms: ['bedroom'], state: 'off' });
  assert.deepEqual(call('parseLightCommand', 'Kannst du bitte das Licht im Flur ausschalten?'), { rooms: ['Flur'], state: 'off' });
  assert.deepEqual(call('parseLightCommand', 'Mach das Licht in der Küche und im Bad aus'), { rooms: ['Küche', 'Bad'], state: 'off' });
});

test('lights of the whole house, no room or no light word are left to the model', () => {
  for (const text of ['turn off all lights', 'schalte alle Lampen aus', 'mach überall das Licht an', 'mach das Licht im ganzen Haus aus', 'turn on the lights', 'turn on the music in the kitchen', 'is the kitchen light on?']) {
    assert.equal(call('parseLightCommand', text), null, text);
  }
});

test('heating commands need exactly one room and no temperature', () => {
  assert.deepEqual(call('parseHeatingCommand', 'turn the bathroom heating off'), { room: 'bathroom', action: 'off' });
  assert.deepEqual(call('parseHeatingCommand', 'Schalte die Heizung in der Küche aus'), { room: 'kitchen', action: 'off' });
  assert.deepEqual(call('parseHeatingCommand', 'Heizungen in der Küche ausschalten'), { room: 'kitchen', action: 'off' });
  assert.deepEqual(call('parseHeatingCommand', 'kitchen heating back to schedule'), { room: 'kitchen', action: 'resume' });
  for (const text of ['set the kitchen heating to 21', 'turn off the kitchen and bathroom heating', 'turn off the heating', 'turn off the kitchen']) {
    assert.equal(call('parseHeatingCommand', text), null, text);
  }
});

test('the word of a document count question', () => {
  assert.equal(call('countQuestion', 'How many documents mention "solar panel"?'), 'solar panel');
  assert.equal(call('countQuestion', 'how many files contain the word invoice'), 'invoice');
  assert.equal(call('countQuestion', 'how many planets are there'), null);
});

test('an answer is split into text, files and links', () => {
  const reply = '90% confidence. It rains, see [the report](https://a.example/x). Links: https://b.example/y.; https://b.example/y\nSources: 1. plan.pdf (chunk 3); notes';
  assert.deepEqual(call('splitReply', reply), {
    shown: '90% confidence. It rains, see the report.', files: ['plan.pdf'],
    urls: ['https://b.example/y', 'https://a.example/x'], spoken: 'It rains, see the report.',
  });
});

test('only addresses from the search count as found', () => {
  const found = ['https://www.news.example/world/story-1'];
  assert.equal(call('linkFromSearch', 'http://news.example/world', found), true);
  assert.equal(call('linkFromSearch', 'https://news.example/wor', found), false);
  assert.equal(call('linkFromSearch', 'not an address', found), false);
});

test('sentences about the future get prediction marks and bold numbers', () => {
  assert.equal(call('markFuture', 'It is 5 now. It will be 8.5 tomorrow.'), 'It is 5 now. ~~It will be **8.5** tomorrow.~~');
  assert.equal(call('markFuture', '~~It will rain.~~'), '~~It will rain.~~');
});

test('speech: temperatures, units, short forms, and no web addresses or marks', () => {
  assert.equal(call('cleanForSpeech', '**-3 °C** at https://x.example now'), 'minus 3 degrees centigrade at now');
  assert.equal(call('cleanForSpeech', 'Done. Sources: plan.pdf'), 'Done.');
  assert.equal(call('sayable', 'z.B. 5 € & 20 % bei 30 km/h', 'de'), 'zum Beispiel 5 Euro und 20 Prozent bei 30 Kilometer pro Stunde');
  assert.equal(call('sayable', 'Dr. Who paid $5, e.g. 3%', 'en'), 'Doctor Who paid 5 dollars, for example 3 percent');
});

test('speech pieces: short start, nothing lost', () => {
  const text = 'The first sentence of this answer is a rather long one, and it goes on for quite a while with more words. ' +
    'A second one follows here. Then there is a third sentence with some more text in it. And finally the end comes.';
  const pieces = call('speechPieces', text, 30);
  assert.ok(pieces.length >= 3 && pieces[0].length < 60, pieces.join(' | '));
  assert.equal(pieces.join(' '), text);
});

test('what stops Jarvis while he speaks', () => {
  for (const heard of ['Stop!', 'please stop', 'enough now']) assert.equal(call('isInterruption', heard), true, heard);
  for (const heard of ['you', '', 'the train will stop at the next station']) assert.equal(call('isInterruption', heard), false, heard);
});

test('the measured confidence takes the place of the guess, a percentage of the answer stays', () => {
  const rate = page.run('withMeasuredConfidence');
  for (const guess of ['0% confidence ', '95% confidence\n', 'NN90%. ', '**80% confidence.** ', '']) {
    assert.equal(rate(guess + 'Yes, 5% more.', 71), '71% confidence. Yes, 5% more.');
  }
  assert.equal(rate('50% of them agree.', 71), '71% confidence. 50% of them agree.');
  assert.equal(rate('0% confidence Yes.', null), '0% confidence Yes.');
  assert.equal(rate('', 71), '');
});

test('links given as a list leave no empty list points', () => {
  const { shown, urls } = call('splitReply', 'Two reports.\n\nLinks:\n- https://a.example/1\n- https://b.example/2');
  assert.deepEqual([shown, urls], ['Two reports.', ['https://a.example/1', 'https://b.example/2']]);
});
