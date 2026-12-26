// Tests for frontend/public/hud-weather-data.js: the weather codes, the daylight mix and the loading of the forecast.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud } from './hud-page.mjs';
import { plain } from './fake-page.mjs';

const dataPage = (options) => openHud({ upTo: 'hud-weather-data.js', starts: false, ...options });
const value = (page, name) => plain(page.run(name));

test('daylight mix: rain chance first, the rest by sunshine; night hours do not count', () => {
  const page = dataPage();
  const hourly = {
    time: [0, 1, 2], is_day: [0, 1, 1], precipitation_probability: [100, 50, 0], precipitation: [9, 0.2, 0],
    snowfall: [0, 0, 0], sunshine_duration: [0, 0, 3600], weather_code: [61, 61, 0],
  };
  assert.deepEqual(plain(page.run('daylightMix')(hourly, 61)), { sun: 50, rain: 25, cloud: 25, snow: false, pmax: 50 });
  assert.equal(page.run('daylightMix')({ ...hourly, is_day: [0, 0, 0] }, 61), null);
});

test('weather codes have names', () => {
  const page = dataPage();
  const names = [0, 2, 45, 53, 65, 73, 82, 86, 95].map((code) => page.run('weatherName')(code));
  assert.deepEqual(names, ['CLEAR SKY', 'PARTLY CLOUDY', 'FOG', 'DRIZZLE', 'RAIN', 'SNOW', 'SHOWERS', 'SNOW SHOWERS', 'THUNDERSTORM']);
});

test('a failed forecast keeps the last weather and is tried again after a minute', async () => {
  let up = true;
  const page = dataPage({ respond: ({ url }) => {
    if (!url.includes('open-meteo') || !up) throw new Error('offline');
    return { current: { temperature_2m: 7 }, hourly: {}, daily: { precipitation_probability_max: [40] } };
  } });
  await page.run('loadWeather')();
  assert.deepEqual(value(page, '[wx.temperature_2m, wx.pp, wx.mix, weatherFailed]'), [7, 40, null, false]);
  up = false;
  await page.run('loadWeather')();
  assert.deepEqual(value(page, '[wx.temperature_2m, weatherFailed]'), [7, true]);
  up = true;
  await page.advance(61000);
  assert.equal(value(page, 'weatherFailed'), false);
});

test('a forecast without current values keeps the last weather', async () => {
  let current = { temperature_2m: 7 };
  const page = dataPage({ respond: ({ url }) => (url.includes('open-meteo') ? { current, hourly: {} } : {}) });
  await page.run('loadWeather')();
  current = undefined;
  await page.run('loadWeather')();
  assert.deepEqual(value(page, '[wx.temperature_2m, weatherFailed]'), [7, true]);
});
