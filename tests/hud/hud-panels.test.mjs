// Tests for frontend/public/hud-panels.js: what the data panels show.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud } from './hud-page.mjs';

const f = { t: 1000, rgb: '1,2,3', color: '#fff', dim: '#aaa', compact: false, analyser: null, fps: 60, soundLevel: 0 };
const box = { x: 0, y: 0, w: 400, h: 800 };
function panel(name, data = '', options = {}) {
  const page = openHud({ upTo: 'hud-panels.js', ...options });
  page.run(data);
  page.drawn();
  page.run(name)(f, box);
  return page.drawn();
}
const includesAll = (texts, wanted) => wanted.forEach((text) => assert.ok(texts.includes(text), text + ' in ' + texts.join(' | ')));

test('hardware: numbers of the helper, N/A for what is missing, and a message when it is offline', () => {
  const texts = panel('drawHardware', `hwOk = true; hw = { cpu_load: 23.4, model_gb: 15.24, ram: null,
    gpu: { load: 40, temp: 51, power: 120, mem_used: 8192, mem_total: 32768, fan: null } }`);
  includesAll(texts, ['23%', '51\u00B0C', '8.0 / 32.0 GB', '120 W', 'N/A']);
  assert.ok(texts.some((text) => text.endsWith('15.2 GB')));
  includesAll(panel('drawHardware'), ['HARDWARE HELPER OFFLINE (tools\\hwstats.py)']);
});

test('hardware of a PC without a graphics card has no GPU values', () => {
  const texts = panel('drawHardware', 'hwOk = noGpu = true; hw = { cpu_load: 5, gpu: null }');
  includesAll(texts, ['HARDWARE // CPU', '5%']);
  assert.ok(!texts.some((text) => text.includes('GPU')));
});

test('core status: server and voice', () => {
  includesAll(panel('drawCoreStatus'), ['OFFLINE', 'BACKEND UNREACHABLE', 'NO DATA']);
  includesAll(panel('drawCoreStatus', "serverOnline = voiceOn = true; voiceState = 'thinking'"), ['PROCESSING', 'SYSTEM ONLINE']);
});

test('weather: loading, failed, and the forecast with snow', () => {
  includesAll(panel('drawWeather'), ['ACQUIRING SIGNAL...', 'DETAILS']);
  includesAll(panel('drawWeather', 'weatherFailed = true'), ['NO WEATHER DATA']);
  includesAll(panel('drawWeather', `wx = { temperature_2m: -1.6, apparent_temperature: -4, weather_code: 73,
    relative_humidity_2m: 80, wind_speed_10m: 12, pp: 70, mix: { sun: 20, rain: 50, cloud: 30, snow: true, pmax: 70 } }`),
  ['-2\u00B0C', 'SNOW', 'DAYLIGHT HOURS   MAX SNOW CHANCE 70%', '\u25A0 SNOW 50%', 'WIND  12 km/h']);
});

test('the place of the weather button is known to hud-weather.js; open details cover the panel', () => {
  const page = openHud({ upTo: 'hud-panels.js' });
  page.run('drawWeather')(f, box);
  const { WXBTN, WXBOX } = page.window;
  assert.ok(WXBTN.x > WXBOX.x && WXBTN.x + WXBTN.w < WXBOX.x + WXBOX.w);
  page.window.WXD = true;
  page.drawn();
  page.run('drawWeather')(f, box);
  assert.ok(!page.drawn().includes('ACQUIRING SIGNAL...'));
});

test('costs: savings only where the cloud is more expensive', () => {
  const texts = panel('drawCosts', `savings = { total_tokens: 1000000, total_calls: 7,
    per_provider: [{ label: 'dear', total_cost: 10 }, { label: 'cheap', total_cost: 0.1 }] }`);
  includesAll(texts, ['\u20ac0.4250', '7 REQ / 1000.0K TOK', 'DEAR', '\u20ac9.2000', 'SAVED \u20ac8.7750', 'CHEAP']);
  assert.equal(texts.filter((text) => text.startsWith('SAVED')).length, 1);
  includesAll(panel('drawCosts'), ['AWAITING FIRST INFERENCE']);
});

test('diagnostics and clock', () => {
  includesAll(panel('drawDiagnostics', "metrics = [['A.B.TOKENS', 1234.5], ['RATE', 0.5]]"), ['B.TOKENS', '1235', '0.500']);
  includesAll(panel('drawDiagnostics'), ['AWAITING TELEMETRY...']);
  includesAll(panel('drawClock', "hw = { co2: { ppm: 427.1, date: '2026-12-20' } }"), ['427.10 PPM', 'TUESDAY, 22 DECEMBER 2026', '00:00']);
});
