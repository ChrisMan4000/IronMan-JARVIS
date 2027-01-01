/* hud-weather.js - ATMOSPHERICS "DETAILS" view: weather over the day (layout like the iOS weather app), HUD colors.
   Shown only inside the ATMOSPHERICS box. Data: the forecast that hud-weather-data.js requests.
   Opened by the DETAILS button that hud-panels.js draws (window.WXBTN, window.WXBOX). While open, hud-panels.js skips the
   normal rows (window.WXD).

   JarvisWeatherModel   the texts, scales and series behind the view (no DOM, no canvas)
   window.jvWeatherDetails(on) opens or closes the view; without an argument it toggles */

/* ---------- model: everything that can be worked out from the forecast alone (uses isSnow of hud-weather-data.js and the
   colours of hud-draw.js) ---------- */
/**
 * @typedef {object} Forecast  Open-Meteo's answer
 * @property {Record<string, any[]>} hourly  a list for each field, `time` among them  @property {Record<string, any[]>} daily
 * @property {number[][]} [hoursByDay]  for every day the indexes of its hours in the hourly lists
 *
 * @typedef {object} ChartSeries  what the chart draws for a metric
 * @property {(?number)[]} values  @property {string} color  @property {(value: ?number) => string} format
 * @property {(?number)[]} [second]  dashed companion line  @property {string} [secondColor]
 * @property {(?number)[]} [chance]  0-100 % line  @property {boolean} [bars]  @property {boolean} [uvBands]
 * @property {number} [min]  @property {number[]} [ticks]  @property {(value: number) => string} [tickLabel]
 * @property {boolean} [icons]  @property {boolean} [arrows]  row above the chart
 * @property {boolean} [extremes]  marks the highest and the lowest point
 *
 * @typedef {object} DayRequest
 * @property {Forecast} forecast  @property {ChartSeries} series  @property {number[]} hours  @property {number} dayIndex
 * @property {?number} at  index of the hour under the mouse (or now), null = whole day
 * @property {(code: number) => string} describe  names a weather code
 *
 * @typedef {object} DayFacts
 * @property {Forecast['hourly']} hourly  @property {number[]} hours  @property {?number} at  @property {number[]} values
 * @property {(code: number) => string} describe  @property {(value: number) => string} timeOf
 * @property {(name: string) => any} ofDay  @property {?number} current  @property {(value: ?number) => string} format
 * @property {?number} low  @property {?number} high
 *
 * @typedef {{value: string, detail: string, range?: string, color?: string, summary: string}} DayTexts
 *
 * @typedef {object} Plot  one drawing of the chart
 * @property {CanvasRenderingContext2D} ctx  @property {number} em  @property {number} small  font size of the view and the labels
 * @property {number} left  @property {number} top  @property {number} width  @property {number} height  @property {number} footer
 * @property {number} count  @property {ChartSeries} series  @property {number[]} hours  the day's indexes in the hourly lists
 * @property {Forecast['hourly']} hourly  @property {(?number)[]} values  the values of these hours
 * @property {?number} nowHour  the current hour as a fraction, null on other days
 * @property {{low: number, high: number, ticks: number[]}} scale  @property {(hour: number) => number} xOf
 * @property {(value: number) => number} yOf
 */
const JarvisWeatherModel = (() => {
  'use strict';
  const METRICS = [
    ['cond', 'CONDITIONS'], ['uv', 'UV INDEX'], ['wind', 'WIND'], ['prec', 'PRECIPITATION'], ['hum', 'HUMIDITY'],
    ['vis', 'VISIBILITY'], ['pres', 'PRESSURE'],
  ];
  const UV_BANDS = [
    { from: 0, to: 3, label: 'LOW', color: COLOR.green },
    { from: 3, to: 6, label: 'MODERATE', color: '#e6d45a' },
    { from: 6, to: 8, label: 'HIGH', color: COLOR.orange },
    { from: 8, to: 11, label: 'VERY HIGH', color: '#ff5a4a' },
    { from: 11, to: 99, label: 'EXTREME', color: '#c77dff' },
  ];
  const DIRECTIONS = [
    'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW',
  ];
  const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
  const MONTHS = [
    'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER',
    'DECEMBER',
  ];
  const SEPARATOR = '  ·  ';

  /* ---------- numbers and words ---------- */
  /** @param {?number} v */
  const isNumber = (v) => v != null && isFinite(v);
  /** @param {?number} v */
  const rounded = (v) => (isNumber(v) ? Math.round(v) : '--');
  /** @param {?number} v */
  const degrees = (v) => rounded(v) + '°';
  /** @param {?number} v */
  const uvBand = (v) => UV_BANDS.find((band) => v < band.to) || UV_BANDS[UV_BANDS.length - 1];
  /** @param {number} deg */
  const windDirection = (deg) => DIRECTIONS[Math.round(deg / 22.5) % 16];
  /** @param {(?number)[]} values */
  const average = (values) => (values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null);
  /** @param {(?number)[]} values */
  const lowest = (values) => (values.length ? Math.min(...values) : null);
  /** @param {(?number)[]} values */
  const highest = (values) => (values.length ? Math.max(...values) : null);

  /** @param {number} km */
  function visibilityLabel(km) {
    if (km >= 10) return 'CLEAR';
    if (km >= 5) return 'GOOD';
    if (km >= 2) return 'MODERATE';
    return km >= 1 ? 'POOR' : 'FOG';
  }

  /** @param {number} km */
  function visibilityText(km) {
    if (km == null) return '-- km';
    return (km >= 10 ? Math.round(km) : Math.round(km * 10) / 10) + ' km';
  }

  /** @param {number} from  @param {number} to */
  function pressureTrend(from, to) {
    if (from == null || to == null) return '--';
    if (to - from > 1) return 'RISING';
    return to - from < -1 ? 'FALLING' : 'STEADY';
  }

  /* ---------- dates ('2026-12-22' and '2026-12-22T10:00', always in the forecast's own time zone) ---------- */
  /** @param {string} date */
  const dayName = (date) => DAYS[new Date(date + 'T12:00:00').getDay()];
  /** @param {string} date */
  const dayTitle = (date) => dayName(date) + ', ' + MONTHS[Number(date.slice(5, 7)) - 1] + ' ' +
    Number(date.slice(8, 10)) + ', ' + date.slice(0, 4);
  /** @param {string} time */
  const clockTime = (time) => (time || '').slice(11, 16);
  /** @param {string} time */
  const hourOf = (time) => Number(time.slice(11, 13));

  /** @param {Date} date  @param {string} timeZone */
  function localTime(date, timeZone) {
    // {day: '2026-12-22', hour: 10.5} at home, which may lie in another time zone than this browser
    /** @type {Intl.DateTimeFormatOptions} */
    const parts = {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    };
    let text;
    try {
      text = new Intl.DateTimeFormat('sv-SE', { timeZone: timeZone || undefined, ...parts }).format(date);
    } catch {   // unknown time zone name: the browser's own time is the best guess
      text = new Intl.DateTimeFormat('sv-SE', parts).format(date);
    }
    return { day: text.slice(0, 10), hour: Number(text.slice(11, 13)) + Number(text.slice(14, 16)) / 60 };
  }

  /** @param {Forecast} forecast */
  function hoursByDay(forecast) {
    // for every day the indexes of its hours in the hourly lists
    return forecast.daily.time.map((day) => {
      /** @type {number[]} */
      const hours = [];
      forecast.hourly.time.forEach((time, i) => {
        if (time.slice(0, 10) === day) hours.push(i);
      });
      return hours;
    });
  }

  /* ---------- series: what the chart draws for a metric ---------- */
  /** @param {(?number)[]} values  @param {string} color */
  function temperatureSeries(values, color) {
    return { values, color, format: degrees, tickLabel: (v) => v + '°', icons: true, extremes: true };
  }

  /** @type {Record<string, (hourly: Forecast['hourly']) => ChartSeries>} */
  const SERIES = {
    cond: (hourly) => temperatureSeries(hourly.temperature_2m, COLOR.frame),
    feels: (hourly) => temperatureSeries(hourly.apparent_temperature, COLOR.orange),
    uv: (hourly) => ({
      values: hourly.uv_index, color: COLOR.orange, format: (v) => String(rounded(v)), ticks: [0, 3, 6, 8, 11],
      uvBands: true,
    }),
    wind: (hourly) => ({
      values: hourly.wind_speed_10m, color: COLOR.green, format: (v) => rounded(v) + ' km/h', min: 0, arrows: true,
      second: hourly.wind_gusts_10m, secondColor: COLOR.orange,
    }),
    prec: (hourly) => ({
      values: hourly.precipitation, color: COLOR.blue, min: 0, bars: true, chance: hourly.precipitation_probability,
      format: (v) => (v == null ? '--' : Math.round(v * 10) / 10) + ' mm',
    }),
    hum: (hourly) => ({
      values: hourly.relative_humidity_2m, color: COLOR.blue, format: (v) => rounded(v) + '%', bars: true,
      ticks: [0, 25, 50, 75, 100], tickLabel: (v) => v + '%',
    }),
    vis: (hourly) => ({
      values: hourly.visibility.map((m) => (m == null ? null : m / 1000)), color: COLOR.frame, format: visibilityText,
      min: 0,
    }),
    pres: (hourly) => ({
      values: hourly.pressure_msl, color: COLOR.frame, format: (v) => rounded(v) + ' hPa',
    }),
  };

  /** @param {number[]} values  @param {ChartSeries} series */
  function axisScale(values, { ticks, min }) {
    // {low, high, ticks}: fixed ticks when the metric has them, else about three round steps
    if (ticks) return { low: ticks[0], high: Math.max(ticks[ticks.length - 1], ...values), ticks };
    const dataLow = Math.min(...values);
    const dataHigh = Math.max(...values);
    const rawStep = Math.max(1, dataHigh - dataLow) / 3;
    const power = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const step = [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((size) => size >= rawStep) || 10 * power;
    const low = min ?? Math.floor(dataLow / step) * step;
    let high = Math.ceil(dataHigh / step) * step;
    if (high <= low) high = low + step;
    const marks = [];
    for (let v = low; v <= high + step / 2; v += step) marks.push(Number(v.toFixed(2)));
    return { low, high, ticks: marks };
  }

  /* ---------- the texts around the chart: {value, detail, range, summary} ----------
     day: everything about the chosen day; at: index of the hour under the mouse (or now), null = whole day */
  /** @param {DayRequest} request  @returns {DayFacts} */
  function dayFacts({ forecast, series, hours, dayIndex, at, describe }) {
    const { hourly, daily } = forecast;
    const values = hours.map((i) => series.values[i]).filter((v) => v != null);
    /** @param {number} value */
    const timeOf = (value) => {
      const hour = hours.find((i) => series.values[i] === value);
      return hour == null ? '--' : clockTime(hourly.time[hour]);
    };
    return {
      hourly, hours, at, describe, values, timeOf,
      ofDay: (name) => daily[name][dayIndex],
      current: at == null ? null : series.values[at] ?? null,
      format: series.format,
      low: lowest(values),
      high: highest(values),
    };
  }

  /** @param {DayFacts} day  @param {string} name */
  const highLow = (day, name) =>
    'H:' + degrees(day.ofDay(name + '_max')) + '  L:' + degrees(day.ofDay(name + '_min'));

  /** @param {number[]} codes */
  function precipitationWord(codes) {
    const wet = codes.filter((code) => code >= 51);
    const snowy = wet.filter(isSnow).length;
    if (!snowy) return 'RAIN';
    return snowy === wet.length ? 'SNOW' : 'SNOW/RAIN';
  }

  /** @type {Record<string, (day: DayFacts, series: ChartSeries) => Omit<DayTexts, 'summary'> & {summary: string[]}>} */
  const TEXTS = {
    /** @param {DayFacts} day */
    cond(day) {
      const { current, hourly, hours, at } = day;
      const chance = precipitationWord(hours.map((i) => hourly.weather_code[i])) + ' CHANCE ' +
        rounded(day.ofDay('precipitation_probability_max')) + '%';
      return {
        value: degrees(current ?? day.ofDay('temperature_2m_max')),
        detail: day.describe(current == null ? day.ofDay('weather_code') : hourly.weather_code[at]),
        range: highLow(day, 'temperature_2m'),
        summary: ['THE ACTUAL TEMPERATURE.', chance],
      };
    },
    /** @param {DayFacts} day */
    feels(day) {
      const { current, hourly, at } = day;
      const actual = 'ACTUAL H:' + degrees(day.ofDay('temperature_2m_max')) + ' L:' +
        degrees(day.ofDay('temperature_2m_min'));
      return {
        value: degrees(current ?? day.ofDay('apparent_temperature_max')),
        detail: current == null
          ? day.describe(day.ofDay('weather_code'))
          : 'ACTUAL ' + degrees(hourly.temperature_2m[at]),
        range: highLow(day, 'apparent_temperature'),
        summary: ['HOW WARM OR COLD IT FEELS (WIND, HUMIDITY).', actual],
      };
    },
    /** @param {DayFacts} day */
    uv(day) {
      const { current, high, hours, hourly } = day;
      const shown = current ?? high;
      const strong = hours.filter((i) => hourly.uv_index[i] >= 3);
      const peak = high == null ? '--' : rounded(high) + ' ' + uvBand(high).label + ' AT ' + day.timeOf(high);
      const protection = strong.length
        ? 'PROTECTION ' + clockTime(hourly.time[strong[0]]) + '-' + clockTime(hourly.time[strong[strong.length - 1]])
        : 'NO PROTECTION NEEDED';
      return {
        value: day.format(shown),
        color: shown == null ? undefined : uvBand(shown).color,
        detail: shown == null ? '' : uvBand(shown).label + (current == null ? ' (PEAK)' : ''),
        summary: ['PEAK ' + peak, protection],
      };
    },
    /** @param {DayFacts} day */
    wind(day) {
      const { current, high, hourly, at } = day;
      const gusts = current == null ? day.ofDay('wind_gusts_10m_max') : hourly.wind_gusts_10m[at];
      const degreesFrom = current == null ? null : hourly.wind_direction_10m[at];
      return {
        value: day.format(current ?? high),
        detail: (degreesFrom == null ? '' : windDirection(degreesFrom) + '  ') + 'GUSTS ' + day.format(gusts),
        summary: [
          'MAX ' + day.format(high) + ' AT ' + day.timeOf(high),
          'GUSTS UP TO ' + day.format(day.ofDay('wind_gusts_10m_max')),
          'SOLID = WIND, ORANGE = GUSTS',
        ],
      };
    },
    /** @param {DayFacts} day */
    prec(day) {
      const { current, values, hourly, at } = day;
      const total = values.reduce((sum, v) => sum + v, 0);
      return {
        value: day.format(current ?? total),
        detail: current == null
          ? 'TOTAL FOR THE DAY'
          : 'CHANCE ' + rounded(hourly.precipitation_probability[at]) + '%',
        summary: [
          'TOTAL ' + day.format(total),
          'WET HOURS ' + values.filter((v) => v >= 0.1).length,
          'DAY CHANCE ' + rounded(day.ofDay('precipitation_probability_max')) + '%',
          'BARS = mm, LINE = CHANCE',
        ],
      };
    },
    /** @param {DayFacts} day */
    hum(day) {
      const { current, values, low, high, hours, hourly, at } = day;
      const dewPoints = hours.map((i) => hourly.dew_point_2m[i]).filter((v) => v != null);
      return {
        value: day.format(current ?? average(values)),
        detail: current == null ? 'DAY AVERAGE' : 'DEW POINT ' + degrees(hourly.dew_point_2m[at]),
        summary: [
          'RANGE ' + day.format(low) + ' TO ' + day.format(high),
          'DEW POINT ' + degrees(lowest(dewPoints)) + ' TO ' + degrees(highest(dewPoints)),
        ],
      };
    },
    /** @param {DayFacts} day */
    vis(day) {
      const { current, low, high } = day;
      const lowestLabel = low == null ? '' : 'LOWEST: ' + visibilityLabel(low);
      return {
        value: day.format(current ?? low),
        detail: current == null ? lowestLabel : visibilityLabel(current),
        summary: ['RANGE ' + day.format(low) + ' TO ' + day.format(high)],
      };
    },
    /** @param {DayFacts} day  @param {ChartSeries} series */
    pres(day, series) {
      const { current, values, hours, at } = day;
      const first = values[0];
      const last = values[values.length - 1];
      const threeHoursAgo = series.values[hours[hours.indexOf(at) - 3]];
      return {
        value: day.format(current ?? average(values)),
        detail: current == null ? 'DAY AVERAGE' : pressureTrend(threeHoursAgo, current),
        summary: values.length
          ? ['FROM ' + day.format(first) + ' TO ' + day.format(last), pressureTrend(first, last)]
          : [],
      };
    },
  };

  /** @param {string} metric  @param {DayRequest} request */
  function describeDay(metric, request) {
    const texts = TEXTS[metric](dayFacts(request), request.series);
    return { range: '', ...texts, summary: texts.summary.join(SEPARATOR) };
  }

  return {
    METRICS, SEPARATOR, UV_BANDS, uvBand, windDirection, visibilityLabel, pressureTrend, dayName,
    dayTitle, clockTime, hourOf, localTime, hoursByDay, axisScale, describeDay,
    /** @param {string} metric  @param {Forecast['hourly']} hourly */
    series: (metric, hourly) => SERIES[metric](hourly),
  };
})();

/* ---------- view ---------- */
(() => {
  'use strict';
  const model = JarvisWeatherModel;
  const { METRICS, SEPARATOR, hourOf, clockTime } = model;
  const LABEL_COLOR = 'rgba(127,220,255,.6)';
  const CLOUD_COLOR = '#8a929a';
  const SNOW_COLOR = '#cfe8ff';
  const BACKGROUND = '#02060b';
  const MAX_AGE_MS = 15 * 60000;     // a forecast older than this is loaded again
  const REFRESH_MS = 30000;
  const HOURLY_FIELDS = [
    'temperature_2m', 'apparent_temperature', 'relative_humidity_2m', 'dew_point_2m', 'precipitation_probability',
    'precipitation', 'weather_code', 'uv_index', 'wind_speed_10m', 'wind_gusts_10m', 'wind_direction_10m',
    'visibility', 'pressure_msl', 'is_day',
  ];
  const DAILY_FIELDS = [
    'weather_code', 'temperature_2m_max', 'temperature_2m_min', 'apparent_temperature_max',
    'apparent_temperature_min', 'precipitation_sum', 'precipitation_probability_max', 'uv_index_max',
    'wind_speed_10m_max', 'wind_gusts_10m_max',
  ];
  const view = {
    open: false,
    /** @type {?Forecast} */
    forecast: null, loadedAt: 0, loading: false, error: '',
    day: -1,            // index in forecast.daily, -1 = choose today
    metric: 'cond',
    feelsLike: false,   // CONDITIONS shows the felt temperature
    /** @type {?number} */
    hovered: null,      // hour of the day under the mouse
    /** @type {?{left: number, width: number, count: number}} */
    plotArea: null,     // {left, width, count} of the last chart, for the mouse
    daysKey: '',        // what the day row was last built for
  };
  window.WXD = false;

  JarvisHud.addStyleSheet(`
#wxD{position:fixed;z-index:7;display:none;flex-direction:column;box-sizing:border-box;font-family:"HUD Mono",Consolas,monospace;
  color:#7fdcff;background:rgba(2,10,16,.95);border:1px solid rgba(25,211,255,.3);padding:.45em .7em;overflow:hidden;
  user-select:none}
#wxD .days{display:flex;flex:none}
#wxD .days>div{flex:1;min-width:0;text-align:center;cursor:pointer;font-size:.8em;color:rgba(127,220,255,.85)}
#wxD .days b{display:block;font-weight:normal;margin-bottom:.15em}
#wxD .days i{display:inline-block;font-style:normal;width:2.1em;height:2.1em;line-height:2.1em;border-radius:50%;
  font-size:1.1em}
#wxD .days>div.on i{background:#19d3ff;color:#02060b}
#wxD .days>div.ps{opacity:.45}
#wxD .dl{text-align:center;font-size:.85em;padding:.25em 0 .35em;border-bottom:1px solid rgba(25,211,255,.15);
  flex:none}
#wxD .hd{display:flex;justify-content:space-between;align-items:flex-start;margin:.35em 0 .2em;flex:none}
#wxD .vv{display:flex;align-items:center;gap:.3em}
#wxD .big{font-size:2.4em;color:#19d3ff;line-height:1}
#wxD .sub{color:#ff9a3d;margin-top:.15em}
#wxD .sm{color:rgba(127,220,255,.6);font-size:.8em;margin-top:.15em}
#wxD .ctl{position:relative;display:flex;align-items:center;white-space:nowrap}
#wxD .mb{cursor:pointer;border:1px solid #19d3ff;color:#19d3ff;padding:.15em .5em;font-size:.85em;
  background:rgba(0,16,26,.9)}
#wxD .mn{position:absolute;right:0;top:120%;z-index:2;display:none;background:rgba(2,12,20,.98);
  border:1px solid #19d3ff;padding:.2em 0;min-width:13em}
#wxD .mn div{padding:.3em .8em .3em 1.7em;cursor:pointer;position:relative;font-size:.9em}
#wxD .mn div:hover{background:rgba(25,211,255,.12)}
#wxD .mn div.on::before{content:"\\2713";position:absolute;left:.55em;color:#ff9a3d}
#wxD .mn small{display:block;color:rgba(127,220,255,.5);font-size:.8em}
#wxD .x{cursor:pointer;border:1px solid #ff9a3d;color:#ff9a3d;padding:.1em .45em;font-size:.9em;margin-left:.4em}
#wxD canvas{position:static!important;inset:auto!important;transform:none!important;z-index:auto!important;
  pointer-events:auto!important;opacity:1!important}
#wxD canvas.ch{display:block;width:100%!important;height:auto!important;flex:1 1 0;min-height:0;cursor:crosshair}
#wxD .seg{display:flex;margin-top:.35em;border:1px solid rgba(25,211,255,.3);flex:none}
#wxD .seg div{flex:1;text-align:center;padding:.2em;cursor:pointer;font-size:.85em}
#wxD .seg div.on{background:rgba(25,211,255,.18);color:#19d3ff}
#wxD .sum{flex:none;font-size:.78em;color:rgba(127,220,255,.75);margin-top:.3em}`);

  const root = document.createElement('div');
  root.id = 'wxD';
  root.innerHTML = '<div class="days" id="wxDays"></div><div class="dl" id="wxDL"></div>' +
    '<div class="hd"><div>' +
    '<div class="vv"><span class="big" id="wxV">--</span><canvas id="wxI"></canvas></div>' +
    '<div class="sub" id="wxS"></div><div class="sm" id="wxT"></div></div>' +
    '<div class="ctl"><span class="mb" id="wxMB"></span><div class="mn" id="wxMN"></div>' +
    '<span class="x" id="wxX" title="Close">✕</span></div></div>' +
    '<canvas class="ch" id="wxC"></canvas>' +
    '<div class="seg" id="wxSeg"><div data-f="0">ACTUAL</div><div data-f="1">FEELS LIKE</div></div>' +
    '<div class="sum" id="wxSum"></div>';
  document.body.append(root);
  /** @param {string} id  @returns {any} an element of this view; its kind is known from the HTML above */
  const byId = (id) => root.querySelector('#' + id);
  const ui = {
    days: byId('wxDays'), title: byId('wxDL'),
    value: byId('wxV'), icon: byId('wxI'), detail: byId('wxS'), range: byId('wxT'),
    menuButton: byId('wxMB'), menu: byId('wxMN'), close: byId('wxX'),
    chart: byId('wxC'), feelsSwitch: byId('wxSeg'), summary: byId('wxSum'),
  };
  /** @type {NodeListOf<HTMLElement>} */
  const feelsButtons = root.querySelectorAll('#wxSeg div');
  const fontSize = () => parseFloat(root.style.fontSize) || 14;
  const pixelRatio = () => window.devicePixelRatio || 1;

  const { newElement } = JarvisHud;

  /* ---------- data (yesterday + 9 days, like iOS) ---------- */
  async function loadForecast() {
    if (view.loading || (view.forecast && Date.now() - view.loadedAt < MAX_AGE_MS)) return;
    view.loading = true;
    try {
      const days = { past_days: 1, forecast_days: 9 };
      const forecast = await requestForecast({ hourly: HOURLY_FIELDS.join(), daily: DAILY_FIELDS.join(), ...days });
      if (!forecast.hourly || !forecast.daily || !Array.isArray(forecast.hourly.time)) {
        throw new Error('answer without hourly or daily data');
      }
      forecast.hoursByDay = model.hoursByDay(forecast);
      view.forecast = forecast;
      view.loadedAt = Date.now();
      view.error = '';
    } catch (error) {
      console.warn('weather details: ' + error.message);
      view.error = 'NO WEATHER DATA (OPEN-METEO)';
    }
    view.loading = false;
  }

  /* ---------- small drawings: weather icons, wind arrow ---------- */
  /** @param {string} hexColor  @param {number} alpha */
  function withAlpha(hexColor, alpha) {
    /** @param {number} start */
    const part = (start) => parseInt(hexColor.slice(start, start + 2), 16);
    return 'rgba(' + part(1) + ',' + part(3) + ',' + part(5) + ',' + alpha + ')';
  }

  /** @param {CanvasRenderingContext2D} ctx  @param {number} x  @param {number} y  @param {number} radius
   *  @param {string} color */
  function fillCircle(ctx, x, y, radius, color) {
    ctx.fillStyle = color;
    dot(x, y, radius, ctx);
  }

  /** @param {CanvasRenderingContext2D} ctx  @param {number[][]} points  @param {string | CanvasGradient} color */
  function fillPolygon(ctx, points, color) {
    ctx.fillStyle = color;
    tracePath(ctx, points);
    ctx.fill();
  }

  /** @param {CanvasRenderingContext2D} ctx  @param {number} x  @param {number} y  @param {number} radius
   *  @param {number} lineWidth */
  function drawSun(ctx, x, y, radius, lineWidth) {
    fillCircle(ctx, x, y, radius, COLOR.orange);
    ctx.strokeStyle = COLOR.orange;
    ctx.lineWidth = lineWidth;
    for (let ray = 0; ray < 8; ray++) {
      const dx = Math.cos(ray * Math.PI / 4) * radius;
      const dy = Math.sin(ray * Math.PI / 4) * radius;
      line(x + dx * 1.45, y + dy * 1.45, x + dx * 1.95, y + dy * 1.95, ctx);
    }
  }

  /** @param {CanvasRenderingContext2D} ctx  @param {number} x  @param {number} y  @param {number} radius */
  function drawMoon(ctx, x, y, radius) {
    fillCircle(ctx, x, y, radius, COLOR.frame);
    ctx.globalCompositeOperation = 'destination-out';   // cuts the crescent out of the disc
    fillCircle(ctx, x + radius * 0.45, y - radius * 0.3, radius * 0.85, COLOR.frame);
    ctx.globalCompositeOperation = 'source-over';
  }

  /** @param {CanvasRenderingContext2D} ctx  @param {number} x  @param {number} y  @param {number} size */
  function drawCloud(ctx, x, y, size) {
    [[-0.17, 0.04, 0.16], [0.04, -0.07, 0.21], [0.22, 0.06, 0.14]].forEach(([dx, dy, radius]) => {
      fillCircle(ctx, x + dx * size, y + dy * size, radius * size, CLOUD_COLOR);
    });
    ctx.fillRect(x - 0.17 * size, y + 0.04 * size, 0.39 * size, 0.16 * size);
  }

  /** @param {CanvasRenderingContext2D} ctx  @param {number} x  @param {number} y  @param {number} size
   *  @param {number} lineWidth */
  function drawFog(ctx, x, y, size, lineWidth) {
    ctx.strokeStyle = CLOUD_COLOR;
    ctx.lineWidth = lineWidth * 1.2;
    [-0.15, 0, 0.15].forEach((dy, i) => {
      line(x - size * (0.32 - i * 0.06), y + dy * size, x + size * (0.32 - i * 0.03), y + dy * size, ctx);
    });
  }

  /** @param {CanvasRenderingContext2D} ctx  @param {number} x  @param {number} y  @param {number} size */
  function drawFlash(ctx, x, y, size) {
    const corners = [[0.05, 0.04], [-0.1, 0.24], [0, 0.24], [-0.07, 0.42], [0.13, 0.18], [0.03, 0.18]];
    fillPolygon(ctx, corners.map(([dx, dy]) => [x + dx * size, y + dy * size]), COLOR.orange);
  }

  /** @param {CanvasRenderingContext2D} ctx  @param {number} x  @param {number} y  @param {number} size */
  function drawSnowflakes(ctx, x, y, size) {
    [-0.16, 0, 0.16].forEach((dx, i) => {
      fillCircle(ctx, x + dx * size, y + size * (0.16 + (i % 2) * 0.13), size * 0.05, SNOW_COLOR);
    });
  }

  /** @param {CanvasRenderingContext2D} ctx  @param {number} x  @param {number} y  @param {number} size
   *  @param {number} lineWidth */
  function drawRaindrops(ctx, x, y, size, lineWidth) {
    ctx.strokeStyle = COLOR.blue;
    ctx.lineWidth = lineWidth;
    [-0.16, 0, 0.16].forEach((dx) => {
      line(x + (dx + 0.04) * size, y + size * 0.1, x + (dx - 0.04) * size, y + size * 0.32, ctx);
    });
  }

  /** @param {CanvasRenderingContext2D} ctx  @param {number} code  @param {boolean} isDay  @param {number} x
   *  @param {number} y  @param {number} size */
  function drawWeatherIcon(ctx, code, isDay, x, y, size) {
    // code: WMO weather code as used by Open-Meteo
    const lineWidth = Math.max(1, size * 0.065);
    ctx.save();
    ctx.lineCap = 'round';
    if (code <= 1) {
      if (isDay) drawSun(ctx, x, y, size * 0.2, lineWidth);
      else drawMoon(ctx, x, y, size * 0.24);
    } else if (code === 2) {
      const left = x - size * 0.12;
      const top = y - size * 0.12;
      if (isDay) drawSun(ctx, left, top, size * 0.14, lineWidth);
      else drawMoon(ctx, left, top, size * 0.17);
      drawCloud(ctx, x + size * 0.04, y + size * 0.04, size);
    } else if (code === 3) {
      drawCloud(ctx, x - size * 0.02, y - size * 0.05, size);
    } else if (code === 45 || code === 48) {
      drawFog(ctx, x, y, size, lineWidth);
    } else {
      drawCloud(ctx, x - size * 0.02, y - size * 0.16, size);
      if (code >= 95) drawFlash(ctx, x, y, size);
      else if (isSnow(code)) drawSnowflakes(ctx, x, y, size);
      else drawRaindrops(ctx, x, y, size, lineWidth);
    }
    ctx.restore();
  }

  /** @param {CanvasRenderingContext2D} ctx  @param {number} x  @param {number} y  @param {number} size
   *  @param {number} degreesFrom */
  function drawWindArrow(ctx, x, y, size, degreesFrom) {
    // the direction says where the wind comes from, the arrow shows where it goes
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate((degreesFrom + 180) * Math.PI / 180);
    ctx.strokeStyle = COLOR.green;
    ctx.lineWidth = Math.max(1, size * 0.1);
    line(0, size * 0.4, 0, -size * 0.25, ctx);
    fillPolygon(ctx, [[0, -size * 0.45], [-size * 0.18, -size * 0.15], [size * 0.18, -size * 0.15]], COLOR.green);
    ctx.restore();
  }

  /* ---------- chart ---------- */
  /** @param {HTMLCanvasElement} canvas */
  function fitCanvas(canvas) {
    const box = canvas.getBoundingClientRect();
    const ratio = pixelRatio();
    const width = Math.max(60, box.width);
    const height = Math.max(40, box.height);
    // setting a canvas size clears it and is slow, so only when it changed
    if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio);
    if (canvas.height !== Math.round(height * ratio)) canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    return { ctx, width, height };
  }

  /** @param {ReturnType<typeof fitCanvas>} size  @param {ChartSeries} series  @param {number[]} hours  @param {?number} nowHour  @returns {?Plot} */
  function layoutPlot(size, series, hours, nowHour) {
    // null when there is no room for a chart
    const em = fontSize();
    const small = Math.max(9, em * 0.72);
    const left = 2;
    const top = series.icons || series.arrows ? em * 2.6 : em * 0.7;
    const footer = small * 1.8;
    const width = size.width - left - small * 3.6;
    const height = size.height - top - footer;
    const count = hours.length;
    if (!count || height < 20 || width < 40) return null;
    return {
      ctx: size.ctx, em, small, left, top, width, height, footer, count, series, hours, nowHour,
      hourly: view.forecast.hourly,
      values: hours.map((i) => series.values[i]),
      scale: null, yOf: null, // set by drawChart when the hours have values
      xOf: (hour) => left + (hour + 0.5) * width / count,
    };
  }

  /** @param {Plot} plot */
  const currentHourIndex = (plot) => Math.min(plot.count - 1, Math.floor(plot.nowHour));

  /** @param {Plot} plot  @param {(?number)[]} values  @param {(value: number) => number} yOf */
  function drawCurve({ ctx, xOf }, values, yOf) {
    // gaps in the data interrupt the line
    let isDrawing = false;
    ctx.beginPath();
    values.forEach((value, hour) => {
      if (value == null) {
        isDrawing = false;
        return;
      }
      if (isDrawing) ctx.lineTo(xOf(hour), yOf(value));
      else ctx.moveTo(xOf(hour), yOf(value));
      isDrawing = true;
    });
    ctx.stroke();
  }

  /** @param {Plot} plot  @param {(?number)[]} values  @param {(value: number) => number} yOf */
  function drawTimedCurve(plot, values, yOf) {
    // today: the hours that are over are dashed and pale
    if (plot.nowHour == null) {
      drawCurve(plot, values, yOf);
      return;
    }
    const { ctx } = plot;
    const current = currentHourIndex(plot);
    const alpha = ctx.globalAlpha;
    ctx.globalAlpha = alpha * 0.55;
    ctx.setLineDash([6, 5]);
    drawCurve(plot, values.map((value, hour) => (hour <= current + 1 ? value : null)), yOf);
    ctx.setLineDash([]);
    ctx.globalAlpha = alpha;
    drawCurve(plot, values.map((value, hour) => (hour >= current ? value : null)), yOf);
  }

  /** @param {Plot} plot */
  function drawUvBands({ ctx, left, width, scale, yOf }) {
    ctx.globalAlpha = 0.08;
    model.UV_BANDS.forEach((band) => {
      if (band.from >= scale.high) return;
      const top = yOf(Math.min(band.to, scale.high));
      ctx.fillStyle = band.color;
      ctx.fillRect(left, top, width, yOf(band.from) - top);
    });
    ctx.globalAlpha = 1;
  }

  /** @param {Plot} plot */
  function drawAxes(plot) {
    const { ctx, left, top, width, height, footer, small, series, hours, hourly } = plot;
    const tickLabel = series.tickLabel || ((v) => String(Math.round(v * 10) / 10));
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(25,211,255,.13)';
    ctx.fillStyle = LABEL_COLOR;
    ctx.textAlign = 'left';
    plot.scale.ticks.forEach((value) => {
      const y = plot.yOf(value);
      line(left, y, left + width, y, ctx);
      ctx.fillText(tickLabel(value), left + width + small * 0.4, y);
    });
    ctx.textAlign = 'center';
    ctx.setLineDash([2, 3]);
    hours.forEach((i, hour) => {
      if (hourOf(hourly.time[i]) % 6 !== 0) return;
      const x = plot.xOf(hour);
      line(x, top, x, top + height + footer * 0.3, ctx);
      ctx.fillText(hourly.time[i].slice(11, 13), x, top + height + footer * 0.6);
    });
    ctx.setLineDash([]);
  }

  /** @param {Plot} plot */
  function drawBars({ ctx, series, values, width, count, scale, xOf, yOf }) {
    const barWidth = Math.max(1, width / count * 0.62);
    const bottom = yOf(scale.low);
    ctx.fillStyle = series.color;
    ctx.globalAlpha = 0.75;
    values.forEach((value, hour) => {
      if (value == null) return;
      const y = yOf(value);
      ctx.fillRect(xOf(hour) - barWidth / 2, y, barWidth, Math.max(value > 0 ? 1 : 0, bottom - y));
    });
    ctx.globalAlpha = 1;
  }

  /** @param {Plot} plot */
  function drawAreaBelow({ ctx, series, values, top, height, scale, xOf, yOf }) {
    const known = values.map((value, hour) => ({ value, hour })).filter(({ value }) => value != null);
    if (!known.length) return;
    const bottom = yOf(scale.low);
    const outline = known.map(({ value, hour }) => [xOf(hour), yOf(value)]);
    const gradient = ctx.createLinearGradient(0, top, 0, top + height);
    gradient.addColorStop(0, withAlpha(series.color, 0.3));
    gradient.addColorStop(1, withAlpha(series.color, 0.03));
    fillPolygon(ctx, [[outline[0][0], bottom], ...outline, [outline[outline.length - 1][0], bottom]], gradient);
  }

  /** @param {Plot} plot */
  function drawValues(plot) {
    const { ctx, series, hours, top, height } = plot;
    if (series.bars) {
      drawBars(plot);
    } else {
      drawAreaBelow(plot);
      if (series.second) {
        ctx.strokeStyle = series.secondColor;
        ctx.lineWidth = 1.3;
        ctx.globalAlpha = 0.8;
        drawTimedCurve(plot, hours.map((i) => series.second[i]), plot.yOf);
        ctx.globalAlpha = 1;
      }
      ctx.strokeStyle = series.color;
      ctx.lineWidth = 2.2;
      drawTimedCurve(plot, plot.values, plot.yOf);
    }
    if (series.chance) {
      ctx.strokeStyle = COLOR.frame;
      ctx.globalAlpha = 0.7;
      ctx.lineWidth = 1.2;
      drawTimedCurve(plot, hours.map((i) => series.chance[i]), (percent) => top + height - percent / 100 * height);
      ctx.globalAlpha = 1;
    }
  }

  /** @param {Plot} plot */
  function drawExtremes({ ctx, values, small, xOf, yOf }) {
    const known = values.filter((v) => v != null);
    if (!known.length) return;
    const extremes = [
      { value: Math.max(...known), letter: 'H', side: -1 },
      { value: Math.min(...known), letter: 'L', side: 1 },
    ];
    extremes.forEach(({ value, letter, side }) => {
      const x = xOf(values.indexOf(value));
      const y = yOf(value);
      fillCircle(ctx, x, y, 4, BACKGROUND);
      fillCircle(ctx, x, y, 2.5, COLOR.orange);
      ctx.fillText(letter, x, y + side * small * 1.1);
    });
  }

  /** @param {Plot} plot */
  function drawTopRow({ ctx, series, hours, hourly, top, em, width, count, xOf }) {
    // weather icons or wind arrows above every second hour
    const y = top * 0.45;
    hours.forEach((i, hour) => {
      if (hourOf(hourly.time[i]) % 2 !== 0) return;
      if (series.icons) {
        const size = Math.min(em * 1.8, width / count * 2.5);
        drawWeatherIcon(ctx, hourly.weather_code[i], hourly.is_day[i] === 1, xOf(hour), y, size);
      }
      if (series.arrows && hourly.wind_direction_10m[i] != null) {
        drawWindArrow(ctx, xOf(hour), y, Math.min(em * 1.2, width / count * 2.1), hourly.wind_direction_10m[i]);
      }
    });
  }

  /** @param {Plot} plot */
  function drawNowMarker(plot) {
    const { ctx, series, values, left, top, height, nowHour } = plot;
    const x = plot.xOf(nowHour);
    ctx.fillStyle = 'rgba(3,9,14,.5)';
    ctx.fillRect(left, top, Math.max(0, x - left), height);
    ctx.strokeStyle = withAlpha(COLOR.orange, 0.8);
    ctx.lineWidth = 1.2;
    line(x, top, x, top + height, ctx);
    const current = currentHourIndex(plot);
    const before = values[current];
    if (before == null || series.bars) return;
    const after = values[Math.min(plot.count - 1, current + 1)] ?? before;
    const y = plot.yOf(before + (after - before) * (nowHour - current));
    fillCircle(ctx, x, y, 4.5, BACKGROUND);
    fillCircle(ctx, x, y, 3, COLOR.orange);
  }

  /** @param {Plot} plot */
  function drawHoverMarker({ ctx, values, top, height, count, xOf, yOf }) {
    if (view.hovered == null || view.hovered >= count) return;
    const x = xOf(view.hovered);
    const value = values[view.hovered];
    ctx.strokeStyle = COLOR.frame;
    ctx.lineWidth = 1;
    line(x, top, x, top + height, ctx);
    if (value != null) fillCircle(ctx, x, yOf(value), 3.5, COLOR.frame);
  }

  /** @param {ChartSeries} series  @param {number[]} hours  @param {?number} nowHour */
  function drawChart(series, hours, nowHour) {
    const size = fitCanvas(ui.chart);
    const plot = layoutPlot(size, series, hours, nowHour);
    view.plotArea = plot && { left: plot.left, width: plot.width, count: plot.count };
    if (!plot) return;
    const { ctx, left, top, height } = plot;
    ctx.font = JarvisHud.textFont(plot.small);
    ctx.textBaseline = 'middle';
    const second = series.second ? hours.map((i) => series.second[i]) : [];
    const known = plot.values.concat(second).filter((v) => v != null && isFinite(v));
    if (!known.length) {
      ctx.fillStyle = LABEL_COLOR;
      ctx.fillText('NO DATA', left + 4, top + height / 2);
      return;
    }
    const scale = plot.scale = model.axisScale(known, series);
    plot.yOf = (value) => top + height - (value - scale.low) / (scale.high - scale.low) * height;
    if (series.uvBands) drawUvBands(plot);
    drawAxes(plot);
    drawValues(plot);
    if (series.extremes) drawExtremes(plot);
    if (series.icons || series.arrows) drawTopRow(plot);
    if (nowHour != null) drawNowMarker(plot);
    drawHoverMarker(plot);
  }

  /* ---------- the parts around the chart ---------- */
  function placeOverPanel() {
    // hud-panels.js publishes the ATMOSPHERICS box; without it (another layout) there is nothing to cover
    const box = window.WXBOX;
    root.style.display = box ? 'flex' : 'none';
    if (!box) return false;
    const u = box.u || 1;
    root.style.left = (box.x + 10 * u) + 'px';
    root.style.top = (box.y + 28 * u) + 'px';
    root.style.width = Math.max(10, box.w - 20 * u) + 'px';
    root.style.height = Math.max(10, box.h - 36 * u) + 'px';
    root.style.fontSize = Math.max(9, 13 * u) + 'px';
    return true;
  }

  function renderControls() {
    ui.menuButton.textContent = METRICS.find(([id]) => id === view.metric)[1] + ' ▾';
    ui.feelsSwitch.style.display = view.metric === 'cond' ? 'flex' : 'none';
    feelsButtons.forEach((button) => {
      button.className = (button.dataset.f === '1') === view.feelsLike ? 'on' : '';
    });
  }

  function renderNoData() {
    ui.value.textContent = '--';
    ui.detail.textContent = view.loading || !view.error ? 'ACQUIRING SIGNAL...' : view.error;
    [ui.range, ui.summary, ui.days, ui.title].forEach((element) => { element.textContent = ''; });
    view.daysKey = '';
    ui.icon.style.display = 'none';
    ui.chart.getContext('2d').clearRect(0, 0, ui.chart.width, ui.chart.height);
  }

  /** @param {string} today */
  function renderDays(today) {
    // built only when something changed: rebuilding under the mouse would swallow clicks
    const key = [view.loadedAt, view.day, today].join('|');
    if (view.daysKey === key) return;
    view.daysKey = key;
    ui.days.textContent = '';
    view.forecast.daily.time.forEach((date, i) => {
      const button = document.createElement('div');
      button.className = [i === view.day && 'on', date < today && 'ps'].filter(Boolean).join(' ');
      button.append(newElement('b', '', model.dayName(date)[0]), newElement('i', '', Number(date.slice(8, 10))));
      button.onclick = () => {
        view.day = i;
        view.hovered = null;
        render();
      };
      ui.days.append(button);
    });
  }

  /** @param {number} code  @param {boolean} isDay */
  function renderIcon(code, isDay) {
    const isShown = view.metric === 'cond';
    ui.icon.style.display = isShown ? 'block' : 'none';
    if (!isShown) return;
    const size = Math.round(fontSize() * 3);
    const ratio = pixelRatio();
    ui.icon.width = ui.icon.height = size * ratio;
    ui.icon.style.width = ui.icon.style.height = size + 'px';
    const ctx = ui.icon.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, size, size);
    drawWeatherIcon(ctx, code, isDay, size / 2, size / 2, size);
  }

  function staleNote() {
    // the last refresh failed: say so, and how old the forecast on the screen is
    if (!view.error) return '';
    const loaded = new Date(view.loadedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return SEPARATOR + view.error + ', LAST UPDATE ' + loaded;
  }

  /** @param {DayTexts} texts  @param {?number} at  @param {string} time */
  function renderTexts(texts, at, time) {
    ui.value.textContent = texts.value;
    ui.value.style.color = texts.color || COLOR.frame;
    ui.detail.textContent = texts.detail;
    ui.summary.textContent = texts.summary + staleNote();
    const moment = at == null ? 'ALL DAY' : (view.hovered == null ? 'NOW ' : '') + clockTime(time);
    ui.range.textContent = (texts.range ? texts.range + '   ' : '') + moment;
  }

  /** @param {number[]} hours  @param {?number} nowHour */
  function hourIndex(hours, nowHour) {
    // the hour under the mouse, else the current one (today only)
    if (view.hovered != null) return hours[view.hovered] ?? null;
    if (nowHour == null || !hours.length) return null;
    return hours[Math.min(hours.length - 1, Math.floor(nowHour))];
  }

  function render() {
    if (!view.open || !placeOverPanel()) return;
    renderControls();
    if (!view.forecast) {
      renderNoData();
      return;
    }
    const { hourly, daily, hoursByDay } = view.forecast;
    const now = model.localTime(new Date(), HOME_CFG.tz);
    if (view.day < 0 || view.day >= daily.time.length) view.day = Math.max(0, daily.time.indexOf(now.day));
    const dayIndex = view.day;
    const hours = hoursByDay[dayIndex];
    const nowHour = daily.time[dayIndex] === now.day ? now.hour : null;
    const metric = view.metric === 'cond' && view.feelsLike ? 'feels' : view.metric;
    const series = model.series(metric, hourly);
    const at = hourIndex(hours, nowHour);
    renderDays(now.day);
    ui.title.textContent = model.dayTitle(daily.time[dayIndex]);
    drawChart(series, hours, nowHour);
    const request = { forecast: view.forecast, series, hours, dayIndex, at, describe: weatherName };
    renderTexts(model.describeDay(metric, request), at, hourly.time[at]);
    if (at == null) renderIcon(daily.weather_code[dayIndex], true);
    else renderIcon(hourly.weather_code[at], hourly.is_day[at] === 1);
  }

  /* ---------- controls ---------- */
  function fillMenu() {
    ui.menu.textContent = '';
    METRICS.forEach(([id, name]) => {
      const item = newElement('div', id === view.metric ? 'on' : '', name);
      if (id === 'cond') item.append(newElement('small', '', 'TEMPERATURE · FEELS LIKE'));
      item.onclick = (event) => {
        event.stopPropagation();
        view.metric = id;
        view.hovered = null;
        ui.menu.style.display = 'none';
        JarvisSettings.set('wx_met', id);
        render();
      };
      ui.menu.append(item);
    });
  }

  function readSavedMetric() {
    const saved = window.HUDS.wx_met;
    if (METRICS.some(([id]) => id === saved)) view.metric = saved;
  }

  /** @param {number} hour */
  function setHovered(hour) {
    if (hour === view.hovered) return;
    view.hovered = hour;
    render();
  }

  /** @param {boolean} [on]  default: the other way round */
  function toggle(on) {
    view.open = on == null ? !view.open : Boolean(on);
    window.WXD = view.open;
    ui.menu.style.display = 'none';
    if (!view.open) {
      root.style.display = 'none';
      view.hovered = null;
      return;
    }
    readSavedMetric();
    view.day = -1;
    render();
    loadForecast().then(render);
  }
  window.jvWeatherDetails = toggle;

  ui.menuButton.onclick = (event) => {
    event.stopPropagation();
    fillMenu();
    ui.menu.style.display = ui.menu.style.display === 'block' ? 'none' : 'block';
  };
  root.addEventListener('click', () => { ui.menu.style.display = 'none'; });
  feelsButtons.forEach((button) => {
    button.onclick = () => {
      view.feelsLike = button.dataset.f === '1';
      view.hovered = null;
      render();
    };
  });
  ui.close.onclick = () => toggle(false);
  ui.chart.addEventListener('mousemove', (/** @type {MouseEvent} */ event) => {
    const area = view.plotArea;
    if (!area) return;
    const x = event.clientX - ui.chart.getBoundingClientRect().left - area.left;
    setHovered(Math.max(0, Math.min(area.count - 1, Math.round(x / (area.width / area.count) - 0.5))));
  });
  ui.chart.addEventListener('mouseleave', () => setHovered(null));

  window.startWeatherDetails = () => {
    document.addEventListener('click', (event) => {
      // the DETAILS button is only painted on the HUD canvas, so its clicks are recognised by position
      const button = window.WXBTN;
      const target = /** @type {?Element} */ (event.target);
      if (!button || !target || target.tagName !== 'CANVAS' || root.contains(target)) return;
      const { clientX: x, clientY: y } = event;
      if (x >= button.x && x <= button.x + button.w && y >= button.y && y <= button.y + button.h) toggle();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && view.open) toggle(false);
    });
    const followPanel = () => {
      if (view.open) setTimeout(render, 150);   // hud-panels.js moves its box first
    };
    addEventListener('resize', followPanel);
    JarvisSettings.onChange(followPanel);   // COMPACT moves the box too
    setInterval(() => {
      if (!view.open) return;
      render();
      loadForecast().then(render);
    }, REFRESH_MS);
  };
})();
