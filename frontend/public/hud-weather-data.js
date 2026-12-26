/* The weather at home (Open-Meteo, public, no key): the words for its codes, the values of the ATMOSPHERICS panel, which are loaded
   here, and the request that hud-weather.js uses for the details of the same panel. */
/* exported wx, weatherFailed, weatherName, isSnow, requestForecast, startWeather */
/** @typedef {{sun: number, rain: number, cloud: number, snow: boolean, pmax: ?number}} DaylightMix  percent of the daylight
 *   hours; snow: the wet part is snow; pmax: highest rain chance */
/** @typedef {{temperature_2m: number, apparent_temperature: number, relative_humidity_2m: number, wind_speed_10m: number,
 *   weather_code: number, pp: ?number, mix: ?DaylightMix}} CurrentWeather  pp: rain chance of the day, percent */
/** @type {?CurrentWeather} null = not loaded yet */
let wx = null;
let weatherFailed = false;
const WEATHER_EVERY = 8000000;
const WEATHER_RETRY = 60000;

/** @param {number} code  WMO weather code, as in all of Open-Meteo  @returns {string} */
function weatherName(code) {
  if (code === 0) return 'CLEAR SKY';
  if (code === 85 || code === 86) return 'SNOW SHOWERS';
  /** @type {[number, string][]} */
  const limits = [
    [4, 'PARTLY CLOUDY'],
    [50, 'FOG'],
    [60, 'DRIZZLE'],
    [70, 'RAIN'],
    [80, 'SNOW'],
    [90, 'SHOWERS'],
  ];
  const range = limits.find(([limit]) => code < limit);
  return range ? range[1] : 'THUNDERSTORM';
}
/** @param {number} code */
const isSnow = (code) => (code >= 71 && code <= 77) || code === 85 || code === 86;

/** @typedef {Record<string, any[]>} HourlyForecast  Open-Meteo's `hourly`: a list for each field, `time` among them */
/** @typedef {{chance: ?number, wet: number, sunshine: number, snows: boolean, isWet: boolean}} DaylightHour
 *   wet: 0..1, how much of the hour counts as rain or snow */
/** @param {HourlyForecast} hourly  @param {number} i  @returns {DaylightHour} */
function daylightHour(hourly, i) {
  const chance = hourly.precipitation_probability ? hourly.precipitation_probability[i] : null;
  const amount = hourly.precipitation[i] || 0;
  const code = hourly.weather_code ? hourly.weather_code[i] : 0;
  let wet = chance == null ? 0 : chance / 100;
  if (amount >= 0.1) wet = Math.max(wet, chance == null ? 1 : 0.5);
  const snows = (hourly.snowfall[i] || 0) > 0 || isSnow(code);
  return {
    chance,
    wet,
    sunshine: Math.max(0, Math.min(1, (hourly.sunshine_duration[i] || 0) / 3600)),
    snows,
    isWet: snows || amount >= 0.1 || code >= 51,
  };
}

/** Whether at least half of the wet hours, by their wetness, are snow; null without a wet hour.
 *  @param {DaylightHour[]} hours  @returns {?boolean} */
function mostlySnow(hours) {
  const weightOf = (/** @type {DaylightHour[]} */ list) => list.reduce((sum, { wet }) => sum + Math.max(wet, 0.01), 0);
  const wetHours = hours.filter((hour) => hour.isWet);
  return wetHours.length ? weightOf(wetHours.filter((hour) => hour.snows)) >= weightOf(wetHours) / 2 : null;
}

/** Today's daylight hours split into sun / cloud / rain in percent: each hour's rain chance counts as rain, the rest of the hour
   is split by its sunshine minutes into sun and cloud. Snow or rain: the wet daylight hours decide by snowfall or snow weather
   code; with no wet daylight hour the code of the whole day decides. null when the forecast has no daylight hours.
   @param {HourlyForecast} hourly  @param {number} dayCode  @returns {?DaylightMix} */
function daylightMix(hourly, dayCode) {
  const daylight = hourly.time.flatMap((_time, i) => (hourly.is_day[i] ? [daylightHour(hourly, i)] : []));
  let sun = 0;
  let cloud = 0;
  let rain = 0;
  for (const { wet, sunshine } of daylight) {
    rain += wet;
    sun += (1 - wet) * sunshine;
    cloud += (1 - wet) * (1 - sunshine);
  }
  const total = sun + cloud + rain;
  if (!total) return null;
  const sunPercent = Math.round((100 * sun) / total);
  const rainPercent = Math.round((100 * rain) / total);
  const chances = daylight.map((hour) => hour.chance).filter((chance) => chance != null);
  return {
    sun: sunPercent,
    rain: rainPercent,
    cloud: 100 - sunPercent - rainPercent,
    snow: mostlySnow(daylight) ?? isSnow(dayCode),
    pmax: chances.length ? Math.max(...chances) : null,
  };
}

/** @param {HourlyForecast} hourly  @param {number} dayCode */
function mixOrNull(hourly, dayCode) {
  try {
    return daylightMix(hourly, dayCode);
  } catch {
    return null; // forecast without some of the hourly rows: the panel shows the rain chance only
  }
}

/** The forecast for home; throws when it cannot be loaded.
 *  @param {Record<string, any>} fields  what to ask for: current, hourly, daily, past_days, forecast_days
 *  @returns {Promise<any>} */
async function requestForecast(fields) {
  const { lat, lon, tz } = HOME_CFG;
  const query = new URLSearchParams({ latitude: String(lat), longitude: String(lon), timezone: tz || 'auto', ...fields });
  const response = await fetch('https://api.open-meteo.com/v1/forecast?' + query);
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

async function loadWeather() {
  try {
    const { current, hourly, daily = {} } = await requestForecast({
      current: 'temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code',
      daily: 'precipitation_probability_max,weather_code',
      hourly: 'precipitation_probability,precipitation,snowfall,sunshine_duration,is_day,weather_code',
      forecast_days: 1,
    });
    if (!current) throw new Error('no current weather in the answer');
    const firstDay = (/** @type {number[]} */ values) => (values ? values[0] : null);
    const pp = firstDay(daily.precipitation_probability_max);
    wx = { ...current, pp, mix: mixOrNull(hourly, firstDay(daily.weather_code)) };
    weatherFailed = false;
  } catch (error) {
    if (!weatherFailed) console.warn('weather not loaded: ' + error.message); // once, not every retry
    weatherFailed = true; // the last weather stays on the panel
  }
  setTimeout(loadWeather, weatherFailed ? WEATHER_RETRY : WEATHER_EVERY);
}

function startWeather() {
  loadWeather();
}
