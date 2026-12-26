// Tests for frontend/public/hud-data.js: telemetry, hardware helper and costs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud } from './hud-page.mjs';
import { plain } from './fake-page.mjs';

const dataPage = (options) => openHud({ upTo: 'hud-data.js', starts: false, ...options });
const value = (page, name) => plain(page.run(name));

test('deviation: the last answer against the average of the answers before it', () => {
  const page = dataPage();
  const before = { total_requests: 2, total_tokens: 200, avg_latency: 1, total_energy_joules: 20, total_latency: 2 };
  const now = { total_requests: 3, total_tokens: 400, avg_latency: 2, total_energy_joules: 25, total_latency: 6 };
  const deviation = plain(page.run('deviationFromAverage')(now, before));
  assert.equal(deviation.TOTAL_TOKENS, 1); // 200 tokens, the average was 100
  assert.equal(deviation['PER_QUERY.TOKENS'], 1);
  assert.equal(deviation.AVG_LATENCY, 3); // 4 s, the average was 1 s
  assert.equal(deviation.TOTAL_ENERGY_JOULES, -0.5);
});

test('telemetry: numbers become rows with the values per question first; the server can go offline', async () => {
  let up = true;
  const page = dataPage({ respond: ({ url }) => {
    if (!up) throw new Error('offline');
    return { '/v1/telemetry/stats': { total_requests: 4, total_tokens: 400, model: { count: 2, name: 'x' } } }[url] || {};
  } });
  await page.run('pollTelemetry')();
  const rows = Object.fromEntries(value(page, 'metrics'));
  assert.equal(rows['PER_QUERY.TOKENS'], 100);
  assert.equal(rows['MODEL.COUNT'], 2);
  assert.equal(rows['MODEL.NAME'], undefined);
  assert.equal(value(page, 'serverOnline'), true);
  up = false;
  await page.run('pollTelemetry')();
  assert.equal(value(page, 'serverOnline'), false);
});

test('hardware: values go to the graphs, a PC without a graphics card counts as 0 %, and listeners get every answer', async () => {
  let status = { cpu_load: 20, gpu: null, net: { down_pct: 3, up_pct: 1 } };
  const page = dataPage({ respond: () => { if (!status) throw new Error('offline'); return status; } });
  const heard = [];
  page.run('onHardware')((answer) => heard.push(answer.cpu_load));
  await page.run('pollHardware')();
  assert.deepEqual(value(page, '[chartHistory.cpuLoad, chartHistory.gpuLoad, chartHistory.netDownPercent]'), [[20], [0], [3]]);
  status = null;
  await page.run('pollHardware')();
  assert.equal(value(page, 'hwOk'), false);
  assert.deepEqual(heard, [20]);
});

test('electricity: 1.25 Wh for 1000 tokens at 0.34 euros per kWh', () => {
  assert.ok(Math.abs(dataPage().run('electricityCost')(1e6) - 0.425) < 1e-12);
});

test('an error status is neither a healthy server nor new data', async () => {
  let status = 200;
  const page = dataPage({ respond: ({ url }) => {
    if (url === 'http://127.0.0.1:8765') return { status, body: status === 200 ? { cpu_load: 20, gpu: null } : { detail: 'x' } };
    return { status, body: url === '/v1/savings' ? { total_tokens: status } : {} };
  } });
  const poll = async () => {
    for (const name of ['pollTelemetry', 'pollHardware', 'pollSavings']) await page.run(name)();
    return value(page, '[serverOnline, hwOk, hw.cpu_load, noGpu, savings.total_tokens]');
  };
  assert.deepEqual(await poll(), [true, true, 20, true, 200]);
  status = 500;
  assert.deepEqual(await poll(), [false, false, 20, true, 200]);
});

test('an answer of the helper without a CPU load is no hardware status', async () => {
  const page = dataPage({ respond: () => ({ error: 'KeyError' }) });
  await page.run('pollHardware')();
  assert.deepEqual(value(page, '[hwOk, hw.cpu_load]'), [false, 0]);
});
