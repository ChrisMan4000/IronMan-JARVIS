// Tests for frontend/public/hud-approvals.js: the APPROVAL NEEDED box.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud } from './hud-page.mjs';

test('open actions are listed; an answer is sent for exactly that action and the box closes', async () => {
  let actions = [{ id: 'mail/1', description: 'Send <b>mail</b>' }];
  const page = openHud({ upTo: 'hud-approvals.js', respond: ({ url, method }) => {
    if (method === 'POST') actions = [];
    return url.endsWith('/pending') ? { actions } : {};
  } });
  await page.advance(3000);
  const box = page.byId('apvBox');
  assert.equal(box.style.display, 'block');
  assert.equal(box.querySelector('.apvD').textContent, 'Send <b>mail</b>  [mail/1]');
  box.querySelector('.apvN').click();
  await page.settle();
  assert.deepEqual(page.asked('/v1/approvals/').filter((request) => request.method === 'POST').map(({ url }) => url),
    ['/v1/approvals/mail%2F1/deny']);
  assert.equal(box.style.display, 'none');
});

test('an answer that did not arrive is reported and the action stays open', async () => {
  const page = openHud({ upTo: 'hud-approvals.js', respond: ({ url, method }) => {
    if (method === 'POST') throw new Error('offline');
    return url.endsWith('/pending') ? { actions: [{ id: '1', description: 'x' }] } : {};
  } });
  await page.advance(3000);
  page.byId('apvBox').querySelector('.apvY').click();
  await page.settle();
  assert.deepEqual(page.log(), ['sys: Approval not sent: offline']);
  assert.equal(page.byId('apvBox').style.display, 'block');
});

test('an answer that the server refuses is reported', async () => {
  const page = openHud({ upTo: 'hud-approvals.js', respond: ({ url, method }) => {
    if (method === 'POST') return { status: 500, body: {} };
    return url.endsWith('/pending') ? { actions: [{ id: '1', description: 'x' }] } : {};
  } });
  await page.settle();
  page.byId('apvBox').querySelector('.apvY').click();
  await page.settle();
  assert.deepEqual(page.log(), ['sys: Approval not sent: HTTP 500']);
});
