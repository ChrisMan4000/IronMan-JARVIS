// Tests for frontend/public/hud-models.js: the model list, its switches and the tool lamps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud } from './hud-page.mjs';

const MODELS = [
  { id: 'b/two', state: 'not-loaded', max: 8192, context: 4096 },
  { id: 'a/one', state: 'loaded', max: 1048576, context: 8192, loaded_ctx: 8192, size_gb: 15, reasoning: 1, caps: { reasoning: true } },
];
async function modelsPage(models = MODELS, helper = {}) {
  const page = openHud({ upTo: 'hud-models.js', respond: ({ url }) => {
    const path = url.replace('http://127.0.0.1:8765', '').split('?')[0];
    if (path === '/m/list') return { models };
    if (helper[path] instanceof Error) throw helper[path];
    return helper[path] || {};
  } });
  await page.settle();
  return page;
}

test('the loaded model with its switches; a switch the model does not have is off limits', async () => {
  const page = await modelsPage();
  assert.equal(page.byId('mname').textContent, 'A/ONE \u25BE');
  assert.deepEqual([page.byId('bR').textContent, page.byId('bR').disabled], ['REASONING ON', false]);
  assert.deepEqual([page.byId('bT').textContent, page.byId('bT').disabled], ['THINKING N/A', true]);
  assert.equal(page.byId('mstat').textContent, 'CONTEXT LOADED: 8192  /  MODEL MAX: 1M');
  page.byId('bR').click();
  await page.settle();
  assert.equal(page.asked('/m/set')[0].url, 'http://127.0.0.1:8765/m/set?model=a%2Fone&reasoning=0');
});

test('the list shows the loaded model first; a click loads another one', async () => {
  const page = await modelsPage();
  page.byId('mname').click();
  const rows = page.byId('mlist').children;
  assert.deepEqual(rows.map((row) => [row.className, row.textContent.trim().split(' ')[0]]), [['cur', '\u25CF'], ['', 'b/two']]);
  rows[1].click();
  await page.settle();
  assert.equal(page.byId('mlist').style.display, 'none');
  assert.equal(page.asked('/m/load')[0].url, 'http://127.0.0.1:8765/m/load?model=b%2Ftwo');
  assert.equal(page.byId('mname').textContent, 'LOADING B/TWO \u25BE');
});

test('the context stays between 1024 and the maximum of the model', async () => {
  const page = await modelsPage([{ ...MODELS[1], max: 16384 }]);
  page.byId('mctx').value = '99999';
  page.byId('mctx').onchange();
  await page.settle();
  assert.match(page.asked('/m/set')[0].url, /context=16384$/);
});

test('APPLY with an offline helper shows the error and does not load the model again', async () => {
  const page = await modelsPage(MODELS, { '/m/set': new Error('helper offline') });
  page.byId('bA').click();
  await page.settle();
  assert.equal(page.byId('mstat').textContent, 'ERROR: helper offline');
  assert.equal(page.asked('/m/load').length, 0);
});

test('a lamp is on when its tool ran after the last question', async () => {
  const page = await modelsPage();
  const lamps = () => ['lampW', 'lampD'].map((id) => page.byId(id).className);
  const update = (tools) => page.run('hardwareListeners').forEach((listener) => listener({ tools }));
  update({ web: 100, doc: 50 }); // before this page was opened
  assert.deepEqual(lamps(), ['', '']);
  update({ web: 100, doc: 120 });
  assert.deepEqual(lamps(), ['', 'on']);
});

test('a setting the helper refuses shows the reason and does not load the model again', async () => {
  for (const refusal of [{ error: 'unknown model' }, { status: 403, body: { error: 'unknown model' } }]) {
    const page = await modelsPage(MODELS, { '/m/set': refusal });
    page.byId('bA').click();
    await page.settle();
    assert.equal(page.byId('mstat').textContent, 'ERROR: unknown model');
    assert.equal(page.asked('/m/load').length, 0);
  }
});

test('the reason of a refusal stays until the next click, although the list is asked every three seconds', async () => {
  const page = await modelsPage(MODELS, { '/m/set': { error: 'unknown model' } });
  page.byId('bR').click();
  await page.advance(10000);
  assert.ok(page.asked('/m/list').length > 3);
  assert.equal(page.byId('mstat').textContent, 'ERROR: unknown model');
  page.byId('mname').click();
  page.byId('mlist').children[1].click();
  await page.settle();
  assert.match(page.byId('mstat').textContent, /^Loading/);
});
