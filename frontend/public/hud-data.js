/* Live numbers of the HUD: server telemetry, hardware helper, savings. Each source has its own poll. This script knows no other
   part of the HUD: the others read the variables here, or are told about a new hardware status with onHardware. */
/* exported HOME_CFG, hwOk, savings, noGpu, metricLevel, sessionStart, latency, serverOnline, EUR_PER_USD, electricityCost, onHardware,
   noteQuestion, startData */
/* your location for the weather and the world map: set by the installer in hud-home.js (tools\set-home-city.ps1); London when that
   file is missing */
/** @typedef {{name: string, lat: number, lon: number, tz: string}} HomePlace */
/** @type {HomePlace} */
var HOME_CFG = window.HOME_CFG || { name: 'Your City', lat: 51.51, lon: -0.13, tz: 'Europe/London' };

/** @type {HelperStatus} the last answer of the helper, see hud-shared.js */
let hw = { cpu_load: 0, gpu: null };
let hwOk = false; // the helper answered the last poll
let noGpu = false; // no NVIDIA card: other panels, a slower frame rate, shorter first voice pieces
let serverOnline = false; // the Jarvis server answered that it is healthy
let latency = 0; // ms
/** @type {[string, number][]} rows of SYSTEM DIAGNOSTICS */
let metrics = [];
/** @type {Record<string, number>} highest value seen for each row */
const metricMax = {};
const sessionStart = Date.now();

/* the last 150 values for the graphs */
/** @type {Record<'cpuLoad'|'gpuLoad'|'gpuTemp'|'gpuPower'|'latency'|'netDownPercent'|'netUpPercent', number[]>} */
const chartHistory = { cpuLoad: [], gpuLoad: [], gpuTemp: [], gpuPower: [], latency: [], netDownPercent: [], netUpPercent: [] };
const CHART_LENGTH = 150;
/** @param {keyof typeof chartHistory} name  @param {number} value */
function pushChart(name, value) {
  const values = chartHistory[name];
  values.push(value);
  if (values.length > CHART_LENGTH) values.shift();
}

/* ---------- server telemetry ---------- */
/** {a: {b: 1}} -> ['A.B', 1], numbers only
 *  @param {Record<string, any>} object  @param {string} [prefix]  @param {number} [depth]  @returns {[string, number][]} */
function flattenNumbers(object, prefix = '', depth = 0) {
  if (depth > 3) return [];
  return Object.entries(object).flatMap(([key, value]) => {
    if (typeof value === 'number' && isFinite(value)) return [[(prefix + key).toUpperCase(), value]];
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    return flattenNumbers(value, prefix + key + '.', depth + 1);
  });
}

/** @typedef {Record<string, number>} ServerStats  the numbers of /v1/telemetry/stats */
/** How far the last answer was from the average of all answers before it (-1 = nothing, 0 = average, 1 = double).
 *  The server only sends totals and averages, so the last answer = the change since the last look.
 *  @param {ServerStats} stats  @param {ServerStats} previous  @returns {Record<string, number>} by the name of the row */
function deviationFromAverage(stats, previous) {
  const requests = stats.total_requests;
  const before = previous.total_requests;
  const change = (/** @type {string} */ key) => stats[key] - previous[key];
  /** @type {Record<string, number>} */
  const result = {};
  /** @param {string} name  @param {number} value  @param {number} average */
  const compare = (name, value, average) => {
    if (average > 1e-12 && isFinite(value)) result[name] = value / average - 1;
  };
  for (const key in stats) {
    if (typeof stats[key] !== 'number' || key === 'total_requests' || !(key in previous)) continue;
    if (key.startsWith('avg_')) {
      const lastValue = (stats[key] * requests - previous[key] * before) / (requests - before);
      compare(key.toUpperCase(), lastValue, previous[key]);
    } else {
      compare(key.toUpperCase(), change(key) / (requests - before), previous[key] / before);
    }
  }
  /** @type {Record<string, string>} */
  const sameAs = {
    'PER_QUERY.COST_EUR': 'TOTAL_COST',
    'PER_QUERY.ENERGY_J': 'TOTAL_ENERGY_JOULES',
    TOTAL_ENERGY_J: 'TOTAL_ENERGY_JOULES',
    'PER_QUERY.LATENCY_S': 'TOTAL_LATENCY',
    'PER_QUERY.TOKENS': 'TOTAL_TOKENS',
  };
  for (const [name, total] of Object.entries(sameAs)) if (total in result) result[name] = result[total];
  const energy = change('total_energy_joules');
  if (change('total_tokens') > 0) {
    const average = previous.total_energy_joules / previous.total_tokens;
    compare('ENERGY_PER_TOKEN_J', energy / change('total_tokens'), average);
  }
  if (change('total_latency') > 0) {
    compare('AVG_POWER_W', energy / change('total_latency'), previous.total_energy_joules / previous.total_latency);
  }
  return result;
}

const DEVIATION_KEY = 'jvDiag1'; // kept for the next start as {p: last stats, d: deviation}
/** @type {Record<string, number>} */
let deviation = {};
/** @type {?ServerStats} */
let lastStats = null;
try {
  const saved = JSON.parse(JarvisHud.readStorage(DEVIATION_KEY) || 'null');
  if (saved && saved.p && saved.d) {
    lastStats = saved.p;
    deviation = saved.d;
  }
} catch {
  /* unreadable: start new */
}

let questionAsked = false;
/* tells that from now on the server's numbers are about real answers */
function noteQuestion() {
  questionAsked = true;
}

/** @param {ServerStats} stats */
function updateDeviation(stats) {
  const requests = stats.total_requests;
  const previous = lastStats;
  if (!requests || (previous && requests === previous.total_requests)) return;
  lastStats = Object.fromEntries(Object.entries(stats).filter(([, value]) => typeof value === 'number'));
  // the HUD's own warm-up call after a start is not an answer
  const warmUp = Date.now() - sessionStart < 25000 && !questionAsked;
  const before = previous ? previous.total_requests : 0;
  if (!before || requests < before) deviation = {};
  else if (!warmUp) deviation = deviationFromAverage(stats, previous);
  JarvisHud.writeStorage(DEVIATION_KEY, JSON.stringify({ p: lastStats, d: deviation }));
}

/** @param {string} path  @returns {Promise<any>} null = endpoint offline */
async function getTelemetry(path) {
  try {
    const response = await fetch('/v1/telemetry/' + path);
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

async function pollTelemetry() {
  if (document.hidden) return;
  const started = performance.now();
  try {
    serverOnline = (await fetch('/health')).ok;
  } catch {
    serverOnline = false;
  }
  if (serverOnline) {
    latency = Math.round(performance.now() - started);
    pushChart('latency', latency);
  }
  const stats = await getTelemetry('stats');
  if (stats) updateDeviation(stats);
  const energy = await getTelemetry('energy');
  const rows = [...flattenNumbers(stats || {}), ...flattenNumbers(energy || {})];
  if (stats && stats.total_requests > 0) {
    const perQuery = (/** @type {number} */ total) => (total || 0) / stats.total_requests;
    rows.unshift(
      ['PER_QUERY.COST_EUR', perQuery(stats.total_cost)],
      ['PER_QUERY.ENERGY_J', perQuery(stats.total_energy_joules)],
      ['PER_QUERY.LATENCY_S', perQuery(stats.total_latency)],
      ['PER_QUERY.TOKENS', perQuery(stats.total_tokens)],
    );
  }
  const accuracy = hw.bench ? hw.bench.accuracy : null;
  if (accuracy != null) rows.splice(Math.min(4, rows.length), 0, ['BENCH_ACCURACY_PCT', accuracy]);
  for (const [name, value] of rows) metricMax[name] = Math.max(metricMax[name] || 1e-9, Math.abs(value));
  metricMax.BENCH_ACCURACY_PCT = 100;
  metrics = rows.slice(0, 40);
}

/** A row's value against its own maximum, 0..1; null without telemetry.  @param {number} index  @returns {?number} */
function metricLevel(index) {
  const row = metrics[index % Math.max(1, metrics.length)];
  return row ? Math.min(1, Math.abs(row[1]) / metricMax[row[0]]) : null;
}

/* ---------- hardware helper ---------- */
/** @type {((status: HelperStatus) => void)[]} */
const hardwareListeners = [];
/** listener(status) runs after every answer of the helper.  @param {(status: HelperStatus) => void} listener */
const onHardware = (listener) => hardwareListeners.push(listener);

let skippedPolls = 0;
async function pollHardware() {
  if (document.hidden && skippedPolls++ % 5) return; // in the background only every fifth time
  try {
    const status = await JarvisHud.helperJson('');
    if (typeof status.cpu_load !== 'number') throw new Error('no hardware status');
    hw = status;
    hwOk = true;
    noGpu = !hw.gpu;
  } catch {
    hwOk = false; // noGpu stays: a missed poll says nothing about the card
    return;
  }
  pushChart('cpuLoad', hw.cpu_load);
  if (hw.net) {
    pushChart('netDownPercent', hw.net.down_pct);
    pushChart('netUpPercent', hw.net.up_pct);
  }
  const { load, temp, power } = hw.gpu || { load: 0, temp: 0, power: 0 };
  pushChart('gpuLoad', load);
  pushChart('gpuTemp', temp);
  pushChart('gpuPower', power);
  hardwareListeners.forEach((listener) => listener(hw));
}

/* ---------- savings against cloud models ---------- */
/** @type {?{total_tokens: number, total_calls: number, per_provider: {label: string, total_cost: number}[]}} of /v1/savings */
let savings = null;
const EUR_PER_USD = 0.92;
const EUR_PER_KWH = 0.34;
const WH_PER_1000_TOKENS = 1.25;

/** What the electricity for these tokens costs, in euros.  @param {number} tokens */
const electricityCost = (tokens) => ((tokens / 1000) * WH_PER_1000_TOKENS * EUR_PER_KWH) / 1000;

async function pollSavings() {
  if (document.documentElement.classList.contains('phn')) return; // the phone layout has no costs panel
  try {
    const response = await fetch('/v1/savings');
    if (response.ok) savings = await response.json();
  } catch {
    /* server offline: the last numbers stay */
  }
}

function startData() {
  pollTelemetry();
  setInterval(pollTelemetry, 3000);
  pollHardware();
  setInterval(pollHardware, 800);
  pollSavings();
  setInterval(pollSavings, 5000);
  // the polls rest while the page is hidden: catch up at once when it shows again
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    pollTelemetry();
    pollHardware();
  });
}
