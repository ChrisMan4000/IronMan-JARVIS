// Tests for frontend/public/hud-weather.js: the texts and scales of the details view, and the view itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud } from './hud-page.mjs';
import { plain } from './fake-page.mjs';

const HOURS = [...Array(48).keys()];
const DATES = ['2026-12-22', '2026-12-23'];

function sampleForecast() {
  const each = (value) => HOURS.map(value);
  return {
    hourly: {
      time: each((i) => DATES[Math.floor(i / 24)] + 'T' + String(i % 24).padStart(2, '0') + ':00'),
      temperature_2m: each((i) => i % 24), apparent_temperature: each((i) => i % 24 - 3),
      relative_humidity_2m: each(() => 80), dew_point_2m: each((i) => i % 24 / 10),
      precipitation_probability: each(() => 30), precipitation: each((i) => (i % 24 < 4 ? 0.5 : 0)),
      weather_code: each((i) => (i < 24 ? 61 : 71)), uv_index: each((i) => (i % 24 === 12 ? 6.4 : 1)),
      wind_speed_10m: each((i) => i % 24), wind_gusts_10m: each((i) => 20 + i % 24),
      wind_direction_10m: each(() => 180), visibility: each((i) => 1000 + i * 1000),
      pressure_msl: each((i) => 1000 + i), is_day: each(() => 1),
    },
    daily: {
      time: DATES, weather_code: [61, 71], temperature_2m_max: [23, 23], temperature_2m_min: [0, 0],
      apparent_temperature_max: [20, 20], apparent_temperature_min: [-3, -3],
      precipitation_probability_max: [40, 60], wind_gusts_10m_max: [43, 43],
    },
  };
}

function openPage() {
  const page = openHud({
    upTo: 'hud-weather.js', starts: false, respond: sampleForecast,
    globals: {
      HOME_CFG: { lat: 1, lon: 2, tz: 'UTC' },
      WXBOX: { x: 100, y: 50, w: 400, h: 300, u: 1 }, WXBTN: { x: 200, y: 60, w: 60, h: 20 },
    },
  });
  page.window.startWeatherDetails();
  page.byId('wxC').box = { left: 0, top: 0, width: 400, height: 200 };
  page.text = (id) => page.byId(id).textContent;
  return page;
}

const model = openPage().run('JarvisWeatherModel');

function describe(metric, at, dayIndex = 0) {
  const forecast = sampleForecast();
  const hours = model.hoursByDay(forecast)[dayIndex];
  const series = model.series(metric, forecast.hourly);
  return model.describeDay(metric, { forecast, series, hours, dayIndex, at, describe: (code) => 'CODE ' + code });
}

test('words for numbers change at their limits', () => {
  assert.deepEqual([2.9, 3, 7.9, 10.9, 11, 200].map((uv) => model.uvBand(uv).label),
    ['LOW', 'MODERATE', 'HIGH', 'VERY HIGH', 'EXTREME', 'EXTREME']);
  assert.deepEqual([0, 45, 180, 350].map(model.windDirection), ['N', 'NE', 'S', 'N']);
  assert.deepEqual([12, 5, 2, 1, 0.4].map(model.visibilityLabel), ['CLEAR', 'GOOD', 'MODERATE', 'POOR', 'FOG']);
  assert.deepEqual([[1000, 1002], [1000, 998], [1000, 1001], [null, 1000]].map(([a, b]) => model.pressureTrend(a, b)),
    ['RISING', 'FALLING', 'STEADY', '--']);
});

test('the axis has round steps around the data', () => {
  assert.deepEqual(plain(model.axisScale([3, 11], {})), { low: 0, high: 15, ticks: [0, 5, 10, 15] });
  assert.deepEqual(plain(model.axisScale([7], { min: 0 })).low, 0);
  const flat = model.axisScale([5, 5], {});
  assert.ok(flat.high > flat.low, 'a flat line still gets a scale');
  assert.equal(model.axisScale([14], { ticks: [0, 3, 6, 8, 11] }).high, 14, 'values above the last tick fit');
});

test('home time, also with a broken time zone name', () => {
  const noon = new Date('2026-12-22T23:30:00Z');
  assert.deepEqual(plain(model.localTime(noon, 'Asia/Tokyo')), { day: '2026-12-23', hour: 8.5 });
  assert.match(model.localTime(noon, 'Nowhere/City').day, /^2026-12-2\d$/);
  assert.equal(model.dayTitle('2026-12-22'), 'TUESDAY, DECEMBER 22, 2026');
});

test('conditions: hour, whole day, rain or snow', () => {
  assert.deepEqual(plain(describe('cond', 10)), {
    value: '10°', detail: 'CODE 61', range: 'H:23°  L:0°',
    summary: 'THE ACTUAL TEMPERATURE.  ·  RAIN CHANCE 40%',
  });
  assert.equal(describe('cond', null).value, '23°');
  assert.match(describe('cond', null, 1).summary, /SNOW CHANCE 60%$/);
  assert.equal(describe('feels', 10).detail, 'ACTUAL 10°');
});

test('the other metrics describe the hour and the day', () => {
  assert.deepEqual([describe('uv', null).detail, describe('uv', 3).detail], ['HIGH (PEAK)', 'LOW']);
  assert.equal(describe('uv', 3).summary, 'PEAK 6 HIGH AT 12:00  ·  PROTECTION 12:00-12:00');
  assert.equal(describe('wind', 5).detail, 'S  GUSTS 25 km/h');
  assert.match(describe('wind', null).summary, /^MAX 23 km\/h AT 23:00 {2}· {2}GUSTS UP TO 43 km\/h/);
  assert.deepEqual([describe('prec', null).value, describe('prec', 0).detail], ['2 mm', 'CHANCE 30%']);
  assert.match(describe('prec', 0).summary, /WET HOURS 4/);
  assert.equal(describe('hum', null).summary, 'RANGE 80% TO 80%  ·  DEW POINT 0° TO 2°');
  assert.deepEqual([describe('vis', null).value, describe('vis', 11).detail], ['1 km', 'CLEAR']);
  assert.deepEqual([describe('pres', 2).detail, describe('pres', 5).detail], ['--', 'RISING']);
});

test('a missing value falls back to the day', () => {
  const forecast = sampleForecast();
  forecast.hourly.temperature_2m[10] = null;
  const series = model.series('cond', forecast.hourly);
  const hours = model.hoursByDay(forecast)[0];
  const texts = model.describeDay('cond', { forecast, series, hours, dayIndex: 0, at: 10, describe: String });
  assert.equal(texts.value, '23°');
});

test('the DETAILS button opens the view over the box, Escape closes it', async () => {
  const page = openPage();
  const hud = page.document.createElement('canvas');
  page.document.dispatch('click', { target: hud, clientX: 10, clientY: 10 });
  assert.equal(page.window.WXD, false, 'a click beside the button');
  page.document.dispatch('click', { target: hud, clientX: 210, clientY: 70 });
  assert.equal(page.window.WXD, true);
  assert.equal(page.text('wxS'), 'ACQUIRING SIGNAL...');
  await page.settle();
  assert.deepEqual([page.byId('wxD').style.left, page.byId('wxD').style.top], ['110px', '78px']);
  assert.deepEqual([page.text('wxV'), page.text('wxS')], ['10°', 'RAIN']);
  assert.match(page.text('wxT'), /NOW 10:00$/);
  page.document.dispatch('keydown', { key: 'Escape' });
  assert.deepEqual([page.window.WXD, page.byId('wxD').style.display], [false, 'none']);
});

test('the open view follows its box when a setting moves it', async () => {
  const page = openPage();
  page.window.jvWeatherDetails(true);
  await page.settle();
  const { style } = page.byId('wxD');
  const { left } = style;
  page.window.WXBOX = { x: 500, y: 50, w: 400, h: 300, u: 1 };
  page.run('JarvisSettings').set('compact', true);
  await page.advance(200);
  assert.notEqual(style.left, left);
});

test('the mouse, a day and a metric choose what is shown', async () => {
  const page = openPage();
  page.window.jvWeatherDetails(true);
  await page.settle();
  page.byId('wxC').dispatch('mousemove', { clientX: 2 });
  assert.match(page.text('wxT'), / 00:00$/);
  page.byId('wxDays').children[1].click();
  assert.match(page.text('wxT'), /ALL DAY$/);
  assert.equal(page.text('wxDL'), 'WEDNESDAY, DECEMBER 23, 2026');
  page.byId('wxMB').click();
  page.byId('wxMN').children[2].click();
  assert.equal(page.text('wxV'), '23 km/h');
  assert.equal(page.window.HUDS.wx_met, 'wind');
  assert.equal(JSON.parse(page.storage.jvHudS).wx_met, 'wind');
});

test('every metric draws a chart with its ticks', async () => {
  const page = openPage();
  const canvas = page.byId('wxC');
  for (const [metric] of model.METRICS) {
    page.window.HUDS.wx_met = metric;
    page.window.jvWeatherDetails(true);
    await page.settle();
    const labels = canvas.getContext('2d').calls.splice(0).filter(({ name }) => name === 'fillText');
    assert.ok(labels.length >= 7, metric + ' draws axis labels');
    assert.ok(!labels.some(({ args }) => /NaN|undefined/.test(args.join())), metric + ' has clean labels');
  }
});

test('a failed request is reported and retried after 30 seconds', async () => {
  const page = openPage();
  page.respond = async () => ({ status: 503, body: {} });
  page.window.jvWeatherDetails(true);
  await page.settle();
  assert.equal(page.text('wxS'), 'NO WEATHER DATA (OPEN-METEO)');
  page.respond = async () => sampleForecast();
  await page.advance(30000);
  assert.equal(page.text('wxS'), 'RAIN');
});

test('an old forecast stays on screen but says that it is old', async () => {
  const page = openPage();
  page.window.jvWeatherDetails(true);
  await page.settle();
  page.respond = async () => { throw new TypeError('offline'); };
  await page.advance(10 * 60000);
  assert.equal(page.requests.length, 1, 'still fresh');
  assert.doesNotMatch(page.text('wxSum'), /NO WEATHER DATA/);
  await page.advance(6 * 60000);
  assert.equal(page.text('wxV'), '10°');
  assert.match(page.text('wxSum'), /NO WEATHER DATA \(OPEN-METEO\), LAST UPDATE \d\d:\d\d$/);
});
