import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/http.js';
import { openStore } from '../src/store.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'stockd-'));
const receipt = { warehouse: 'main', lines: [{ sku: 'tea', lot: 'L1', qty: 10, unitCost: 250 }] };

test('приход, резерв, отгрузка', async () => {
  const store = await openStore(await tmp());
  await store.execute('receive', receipt);
  await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'tea', qty: 4 }] });
  let [item] = (await store.stock({})).items;
  assert.deepEqual(item, { warehouse: 'main', sku: 'tea', onHand: 10, reserved: 4, available: 6, cost: 2500 });
  assert.equal((await store.order('o1')).status, 'reserved');
  await store.execute('ship', { orderId: 'o1' });
  [item] = (await store.stock({})).items;
  assert.deepEqual(item, { warehouse: 'main', sku: 'tea', onHand: 6, reserved: 0, available: 6, cost: 1500 });
  assert.equal((await store.order('o1')).status, 'shipped');
});

test('отмена освобождает товар, закрытый заказ не меняется', async () => {
  const store = await openStore(await tmp());
  await store.execute('receive', receipt);
  await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'tea', qty: 10 }] });
  await assert.rejects(store.execute('reserve', { orderId: 'o2', lines: [{ sku: 'tea', qty: 1 }] }), { code: 'INSUFFICIENT_STOCK' });
  await store.execute('cancel', { orderId: 'o1' });
  await assert.rejects(store.execute('ship', { orderId: 'o1' }), { code: 'ORDER_CLOSED' });
  assert.equal((await store.stock({})).items[0].available, 10);
});

test('данные переживают перезапуск', async () => {
  const dir = await tmp();
  const store = await openStore(dir);
  await store.execute('receive', receipt);
  await store.close();
  const again = await openStore(dir);
  assert.equal((await again.stock({})).items[0].onHand, 10);
});

test('HTTP: команда, повтор с ключом, ошибка', async () => {
  const server = createServer(await openStore(await tmp()));
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body, headers = {}) => fetch(base + p, { method: 'POST', body: JSON.stringify(body), headers });
  try {
    assert.equal((await post('/commands/receive', receipt, { 'idempotency-key': 'k1' })).status, 201);
    const second = await post('/commands/receive', receipt, { 'idempotency-key': 'k1' });
    assert.equal(second.status, 200);
    assert.equal(second.headers.get('idempotent-replay'), 'true');
    const bad = await post('/commands/ship', { orderId: 'nope' });
    assert.equal(bad.status, 404);
    assert.equal((await bad.json()).error.code, 'ORDER_NOT_FOUND');
  } finally {
    server.close();
  }
});
