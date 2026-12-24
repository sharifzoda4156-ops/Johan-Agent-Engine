// Раздел 7: HTTP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/store.js';
import { createServer } from '../src/http.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'stockd-'));
const T0 = 1_700_000_000_000;

async function serve() {
  const dir = await tmp();
  const store = await openStore(dir, { clock: () => T0 });
  const server = createServer(store);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(`${base}${url}`, {
      method, headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
    });
    return { status: res.status, headers: res.headers, json: await res.json() };
  };
  return { dir, store, server, call, close: () => new Promise((r) => server.close(r)) };
}

const receiveBody = { warehouse: 'main', lines: [{ sku: 'a', lot: 'L1', qty: 10, unitCost: 100 }] };

test('HTTP: команда 201, повтор 200 с Idempotent-Replay, ошибки в нужных статусах', async () => {
  const s = await serve();
  try {
    const first = await s.call('POST', '/commands/receive', receiveBody, { 'Idempotency-Key': 'k1' });
    assert.equal(first.status, 201);
    assert.deepEqual(Object.keys(first.json).sort(), ['at', 'data', 'seq', 'type']);
    assert.equal(first.json.seq, 1);
    assert.equal(first.json.type, 'received');

    const again = await s.call('POST', '/commands/receive', receiveBody, { 'Idempotency-Key': 'k1' });
    assert.equal(again.status, 200);
    assert.equal(again.headers.get('idempotent-replay'), 'true');
    assert.deepEqual(again.json, first.json);

    const mismatch = await s.call('POST', '/commands/receive', { ...receiveBody, warehouse: 'x' }, { 'Idempotency-Key': 'k1' });
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.json.error.code, 'IDEMPOTENCY_MISMATCH');

    const reserve = await s.call('POST', '/commands/reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 20 }] });
    assert.equal(reserve.status, 409);
    assert.equal(reserve.json.error.code, 'INSUFFICIENT_STOCK');
    assert.deepEqual(reserve.json.error.details, { lines: [{ sku: 'a', requested: 20, available: 10 }] });

    const bad = await s.call('POST', '/commands/receive', '{не json}');
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error.code, 'BAD_JSON');

    const invalid = await s.call('POST', '/commands/receive', { warehouse: 'main', lines: [] });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.error.code, 'VALIDATION');

    const unknown = await s.call('POST', '/commands/nope', {});
    assert.equal(unknown.status, 404);
    assert.equal(unknown.json.error.code, 'NOT_FOUND');

    const noOrder = await s.call('GET', '/orders/none');
    assert.equal(noOrder.status, 404);
    assert.equal(noOrder.json.error.code, 'ORDER_NOT_FOUND');

    const big = await s.call('POST', '/commands/receive', 'x'.repeat(1_048_577));
    assert.equal(big.status, 413);
    assert.equal(big.json.error.code, 'TOO_LARGE');

    const noPath = await s.call('GET', '/nope');
    assert.equal(noPath.status, 404);
    assert.equal(noPath.json.error.code, 'NOT_FOUND');
  } finally {
    await s.close();
  }
});

test('HTTP: отчёты и events, параметры asOf/after/limit, закодированный id', async () => {
  const s = await serve();
  try {
    await s.call('POST', '/commands/receive', receiveBody);
    await s.call('POST', '/commands/reserve', { orderId: 'заказ 1/x', lines: [{ sku: 'a', qty: 2 }] });
    const stock = await s.call('GET', '/stock');
    assert.equal(stock.status, 200);
    assert.equal(stock.json.items[0].onHand, 10);
    const filtered = await s.call('GET', '/stock?sku=a&warehouse=main');
    assert.equal(filtered.json.items.length, 1);
    const otherSku = await s.call('GET', '/stock?sku=b');
    assert.deepEqual(otherSku.json.items, []);
    const past = await s.call('GET', `/stock?asOf=${T0 - 1}`);
    assert.deepEqual(past.json.items, []);

    const badAsOf = await s.call('GET', '/stock?asOf=-1');
    assert.equal(badAsOf.status, 400);

    const order = await s.call('GET', `/orders/${encodeURIComponent('заказ 1/x')}`);
    assert.equal(order.status, 200);
    assert.equal(order.json.orderId, 'заказ 1/x');
    assert.equal(order.json.status, 'reserved');

    const audit = await s.call('GET', '/audit');
    assert.equal(audit.status, 200);
    assert.equal(audit.json.seq, 2);
    assert.equal(audit.json.at, T0);

    const events = await s.call('GET', '/events?after=0&limit=1');
    assert.equal(events.status, 200);
    assert.equal(events.json.events.length, 1);
    assert.equal(events.json.next, 1);
    const more = await s.call('GET', '/events?after=1');
    assert.equal(more.json.events[0].seq, 2);

    const compact = await s.call('POST', '/admin/compact', {});
    assert.equal(compact.status, 200);
    assert.equal(compact.json.seq, 2);
  } finally {
    await s.close();
  }
});

test('HTTP: HISTORY_GONE 410, JOURNAL_CORRUPT 500, UPGRADE_FAILED 500', async () => {
  const dir = await tmp();
  const store = await openStore(dir, { clock: () => T0 });
  await store.execute('receive', receiveBody);
  await store.compact();
  await fs.rm(path.join(dir, 'archive'), { recursive: true });

  const server = createServer(await openStore(dir, { clock: () => T0 + 1000 }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const gone = await fetch(`${base}/stock?asOf=${T0 - 1}`);
    assert.equal(gone.status, 410);
    assert.equal((await gone.json()).error.code, 'HISTORY_GONE');
  } finally {
    await new Promise((r) => server.close(r));
  }

  const broken = await tmp();
  await fs.writeFile(path.join(broken, 'journal.jsonl'), 'не json\n');
  await assert.rejects(openStore(broken), { code: 'JOURNAL_CORRUPT' });

  const v1 = await tmp();
  await fs.writeFile(path.join(v1, 'journal.jsonl'), `${JSON.stringify({ seq: 1, at: '2026-01-05T10:00:00.000Z', type: 'ship', orderId: 'нет' })}\n`);
  await assert.rejects(openStore(v1), { code: 'UPGRADE_FAILED' });
});
