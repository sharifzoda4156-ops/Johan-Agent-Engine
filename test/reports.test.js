// Раздел 5: отчёты stock, order, audit, events — в том числе за прошлое.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/store.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'stockd-'));
const T0 = 1_700_000_000_000;

async function timeline() {
  const dir = await tmp();
  let now = T0;
  const store = await openStore(dir, { clock: () => now });
  const step = async (ms, fn) => { now += ms; return fn(now); };
  const r1 = await store.execute('receive', { warehouse: 'main', lines: [{ sku: 'a', lot: 'L1', qty: 10, unitCost: 100 }] }); // seq 1 @T0
  const r2 = await step(1000, () => store.execute('receive', { warehouse: 'other', lines: [{ sku: 'a', lot: 'L2', qty: 5, unitCost: 200 }] })); // seq 2 @T0+1000
  const r3 = await step(1000, () => store.execute('reserve', { orderId: 'o1', ttl: 5000, lines: [{ sku: 'a', qty: 4 }] })); // seq 3 @T0+2000
  const r4 = await step(1000, () => store.execute('ship', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] })); // seq 4 @T0+3000
  return { dir, store, r1, r2, r3, r4, t: [T0, T0 + 1000, T0 + 2000, T0 + 3000] };
}

test('stock: сортировка по складу и sku, нулевые пропускаются, доступно только в годных партиях', async () => {
  const dir = await tmp();
  const store = await openStore(dir, { clock: () => T0 });
  await store.execute('receive', { warehouse: 'b', lines: [{ sku: 'x', lot: 'L1', qty: 2, unitCost: 100 }] });
  await store.execute('receive', { warehouse: 'a', lines: [{ sku: 'y', lot: 'L1', qty: 1, unitCost: 50, expires: '2020-01-01' }] });
  await store.execute('receive', { warehouse: 'a', lines: [{ sku: 'x', lot: 'L1', qty: 3, unitCost: 10 }] });
  const report = await store.stock({});
  assert.deepEqual(report.items, [
    { warehouse: 'a', sku: 'x', onHand: 3, reserved: 0, available: 3, cost: 30 },
    { warehouse: 'a', sku: 'y', onHand: 1, reserved: 0, available: 0, cost: 50 },
    { warehouse: 'b', sku: 'x', onHand: 2, reserved: 0, available: 2, cost: 200 },
  ]);
  // Фильтры.
  assert.deepEqual((await store.stock({ warehouse: 'b' })).items.map((i) => i.sku), ['x']);
  assert.deepEqual((await store.stock({ sku: 'y' })).items.length, 1);
});

test('order: статусы cancelled, shipped, expired, partial, reserved и поля строк', async () => {
  const { store } = await timeline();
  const order = await store.order('o1');
  assert.equal(order.status, 'partial');
  // ttl в секундах: 5000 с = 5 000 000 мс.
  assert.equal(order.expiresAt, T0 + 2000 + 5_000_000);
  assert.deepEqual(order.lines, [{ sku: 'a', ordered: 4, reserved: 3, shipped: 1, returned: 0 }]);

  await store.execute('reserve', { orderId: 'o2', lines: [{ sku: 'a', qty: 1 }] });
  await store.execute('cancel', { orderId: 'o2' });
  assert.equal((await store.order('o2')).status, 'cancelled');
  // Отменённый резерв ничего не держит.
  assert.equal((await store.order('o2')).lines[0].reserved, 0);

  await store.execute('reserve', { orderId: 'o3', ttl: 1, lines: [{ sku: 'a', qty: 1 }] });
  const future = T0 + 10_000_000;
  assert.equal((await store.order('o3', { asOf: future })).status, 'expired');
  // Истёкший резерв ничего не держит на момент asOf.
  assert.equal((await store.order('o3', { asOf: future })).lines[0].reserved, 0);
  assert.equal((await store.order('o3')).status, 'reserved');
  assert.equal((await store.order('o3')).lines[0].reserved, 1);

  assert.equal((await store.order('nope').catch((e) => e)).code, 'ORDER_NOT_FOUND');
  assert.equal((await store.order('o1', { asOf: T0 }).catch((e) => e)).code, 'ORDER_NOT_FOUND');

  // Отчёты за прошлое: сразу после резерва — ещё reserved.
  assert.equal((await store.order('o1', { asOf: T0 + 2000 })).status, 'reserved');
  assert.equal((await store.order('o1', { asOf: T0 + 2000 })).lines[0].shipped, 0);
});

test('order: возврат и повторная отгрузка — shipped без вычета возвратов', async () => {
  const { store } = await timeline();
  await store.execute('return', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] });
  const order = await store.order('o1');
  assert.equal(order.lines[0].shipped, 1);
  assert.equal(order.lines[0].returned, 1);
  assert.equal(order.lines[0].reserved, 3);
});

test('audit: партии, сортировка, seq/head, деньги', async () => {
  const { store } = await timeline();
  const audit = await store.audit({});
  assert.equal(audit.at, T0 + 3000);
  assert.equal(audit.seq, 4);
  assert.match(audit.head, /^[0-9a-f]{64}$/);
  assert.deepEqual(audit.lots.map((l) => [l.warehouse, l.lot]), [['main', 'L1'], ['other', 'L2']]);
  assert.equal(audit.lots[0].onHand, 9);
  assert.equal(audit.lots[0].cost, 900);
  assert.equal(audit.money.received, 2000);
  assert.equal(audit.money.onHand, 1900);
  assert.equal(audit.money.shipped, 100);
  assert.equal(audit.money.writtenOff, 0);

  // Пустой склад: seq 0 и нулевой head.
  const dir = await tmp();
  const empty = await openStore(dir, { clock: () => T0 });
  const aud0 = await empty.audit({});
  assert.equal(aud0.seq, 0);
  assert.equal(aud0.head, '0'.repeat(64));
  assert.deepEqual(aud0.lots, []);
  assert.deepEqual(aud0.money, { received: 0, onHand: 0, shipped: 0, writtenOff: 0 });
});

test('audit за прошлое: партии, которых ещё/уже нет, и seq на момент asOf', async () => {
  const { store, t } = await timeline();
  const at0 = await store.audit({ asOf: t[0] });
  assert.equal(at0.seq, 1);
  assert.deepEqual(at0.lots.map((l) => l.warehouse), ['main']);
  const at1 = await store.audit({ asOf: t[1] });
  assert.equal(at1.seq, 2);
  assert.equal(at1.lots.length, 2);
  const at2 = await store.audit({ asOf: t[2] });
  assert.equal(at2.seq, 3);
  assert.equal(at2.lots[0].reserved, 4);
  // Отчёт в будущем: резерв истёк (ttl 5000 с), но отгрузка уже была — держит 0, свободно 9.
  const late = await store.audit({ asOf: t[2] + 6_000_000 });
  assert.equal(late.lots[0].reserved, 0);
  assert.equal(late.lots[0].available, 9);
  // Начало: события нет раньше первого.
  const before = await store.audit({ asOf: t[0] - 1 });
  assert.equal(before.seq, 0);
  assert.deepEqual(before.lots, []);
});

test('audit: head и seq — последнего учтённого события', async () => {
  const { store, t } = await timeline();
  const events = (await store.events({})).events;
  const record = JSON.parse((await fs.readFile(path.join((await eventsDir(store)), 'journal.jsonl'), 'utf8')).split('\n')[1]);
  const at1 = await store.audit({ asOf: t[1] });
  assert.equal(at1.head, record.hash);
});

async function eventsDir(store) {
  return store.dir;
}

test('events: after/limit/next, по умолчанию after 0 limit 100', async () => {
  const { store } = await timeline();
  const all = await store.events({});
  assert.deepEqual(all.events.map((e) => e.seq), [1, 2, 3, 4]);
  assert.equal(all.next, 4);
  assert.equal('replayed' in all.events[0], false);
  assert.deepEqual(Object.keys(all.events[0]).sort(), ['at', 'data', 'seq', 'type']);

  const page = await store.events({ after: 1, limit: 2 });
  assert.deepEqual(page.events.map((e) => e.seq), [2, 3]);
  assert.equal(page.next, 3);

  const tail = await store.events({ after: 3 });
  assert.deepEqual(tail.events.map((e) => e.seq), [4]);
  assert.equal(tail.next, 4);

  const none = await store.events({ after: 10 });
  assert.deepEqual(none.events, []);
  assert.equal(none.next, 10);

  for (const bad of [{ limit: 0 }, { limit: 1001 }, { after: -1 }, { after: 1.5 }, { limit: 'x' }]) {
    assert.equal((await store.events(bad).catch((e) => e)).code, 'VALIDATION', JSON.stringify(bad));
  }
});

test('результаты принадлежат вызывающему: их изменение не влияет на хранилище', async () => {
  const { store } = await timeline();
  const stock = await store.stock({});
  stock.items[0].onHand = 999;
  stock.items.push({ warehouse: 'x' });
  assert.equal((await store.stock({})).items[0].onHand, 9);

  const audit = await store.audit({});
  audit.lots[0].cost = 1;
  audit.money.received = 1;
  assert.equal((await store.audit({})).lots[0].cost, 900);

  const events = await store.events({});
  events.events[0].data.warehouse = 'hack';
  assert.equal((await store.events({})).events[0].data.warehouse, 'main');

  const order = await store.order('o1');
  order.lines[0].ordered = 999;
  assert.equal((await store.order('o1')).lines[0].ordered, 4);

  const ev = await store.execute('receive', { warehouse: 'main', lines: [{ sku: 'q', lot: 'L1', qty: 1, unitCost: 1 }] });
  ev.data.warehouse = 'hack';
  assert.equal((await store.stock({ sku: 'q' })).items[0].warehouse, 'main');
});

test('asOf: целое >= 0, по умолчанию время команды', async () => {
  const dir = await tmp();
  const store = await openStore(dir, { clock: () => T0 });
  await store.execute('receive', { warehouse: 'main', lines: [{ sku: 'a', lot: 'L1', qty: 1, unitCost: 1 }] });
  for (const bad of [-1, 1.5, 'x', NaN]) {
    assert.equal((await store.stock({ asOf: bad }).catch((e) => e)).code, 'VALIDATION');
  }
  assert.equal((await store.stock({})).asOf, T0);
  assert.equal((await store.stock({ asOf: 0 })).asOf, 0);
  assert.deepEqual((await store.stock({ asOf: 0 })).items, []);
});
