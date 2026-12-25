// Раздел 2: правила склада — числа, время, партии, резерв, отгрузка, возврат, списание, перенос.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/store.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'stockd-'));

/** Хранилище с управляемыми часами. */
async function storeAt(start = 1_700_000_000_000) {
  const dir = await tmp();
  let now = start;
  const store = await openStore(dir, { clock: () => now });
  return { dir, store, advance: (ms) => { now += ms; }, setNow: (v) => { now = v; }, get now() { return now; } };
}

const recv = (warehouse, lines, extra = {}) => ({ warehouse, lines, ...extra });

test('числа: точные произведения и половина цента вверх', async () => {
  const { store } = await storeAt();
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 1, unitCost: 435 }]));
  assert.equal((await store.stock({})).items[0].cost, 435);

  // 1e9 за штуку × 1e6 штук = 1e15, дальше ещё больше — всё в целых.
  await store.execute('receive', recv('main', [{ sku: 'big', lot: 'L1', qty: 1_000_000, unitCost: 1_000_000_000 }]));
  assert.equal((await store.stock({ sku: 'big' })).items[0].cost, 1_000_000_000_000_000);

  // 3 единицы по 100 центов (стоимость 300): одна уходит за round(300/3) = 100.
  await store.execute('receive', recv('main', [{ sku: 'u', lot: 'L1', qty: 3, unitCost: 100 }]));
  const adj = await store.execute('adjust', { warehouse: 'main', sku: 'u', lot: 'L1', delta: -1, reason: 'бой' });
  assert.equal(adj.data.cost, 100);
  assert.equal((await store.stock({ sku: 'u' })).items[0].cost, 200);

  // 5 штук по 100 центов: уходит 2 — round(500*2/5) = 200.
  await store.execute('receive', recv('main', [{ sku: 'v', lot: 'L1', qty: 5, unitCost: 100 }]));
  assert.equal((await store.execute('adjust', { warehouse: 'main', sku: 'v', lot: 'L1', delta: -2, reason: 'бой' })).data.cost, 200);

  // Половина цента вверх: 6 штук стоимостью 5 центов, уходит 1 — round(5/6) = 1.
  await store.execute('receive', recv('main', [{ sku: 'h', lot: 'L1', qty: 6, unitCost: 0 }], { freight: 5 }));
  assert.equal((await store.execute('adjust', { warehouse: 'main', sku: 'h', lot: 'L1', delta: -1, reason: 'бой' })).data.cost, 1);
  // И последние единицы забирают весь остаток: 2 штуки из 5 за 4 цента.
  await store.execute('receive', recv('main', [{ sku: 'k', lot: 'L1', qty: 2, unitCost: 0 }], { freight: 3 }));
  assert.equal((await store.execute('adjust', { warehouse: 'main', sku: 'k', lot: 'L1', delta: -1, reason: 'бой' })).data.cost, 2);
});

test('числа: деньги не теряются при любом дроблении', async () => {
  const { store } = await storeAt();
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 7, unitCost: 333 }]));
  for (let i = 0; i < 6; i += 1) {
    await store.execute('adjust', { warehouse: 'main', sku: 'a', lot: 'L1', delta: -1, reason: 'бой' });
  }
  const audit = await store.audit({});
  assert.equal(audit.lots[0].onHand, 1);
  // Деньги не теряются: стоимость остатка плюс списанное равна всему полученному.
  assert.equal(audit.money.onHand + audit.money.shipped + audit.money.writtenOff, audit.money.received);
  assert.equal(audit.money.received, 7 * 333);
  assert.equal(audit.money.writtenOff + audit.lots[0].cost, 7 * 333);
});

test('время: часы назад не двигают время команды и отчётов', async () => {
  const { store, setNow } = await storeAt(1_700_000_000_000);
  const first = await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 1, unitCost: 100 }]));
  assert.equal(first.at, 1_700_000_000_000);
  setNow(1_600_000_000_000);
  const second = await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L2', qty: 1, unitCost: 100 }]));
  assert.equal(second.at, first.at);
  assert.equal((await store.stock({})).asOf, first.at);
});

test('партия годна по день expires включительно (UTC)', async () => {
  const { store } = await storeAt();
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 5, unitCost: 100, expires: '2030-05-01' }]));
  const lastMoment = Date.UTC(2030, 4, 1, 23, 59, 59, 999);
  assert.equal((await store.stock({ asOf: lastMoment })).items[0].available, 5);
  assert.equal((await store.stock({ asOf: lastMoment + 1 })).items[0].available, 0);
  // Просроченная партия всё ещё в остатке, но не свободна.
  assert.equal((await store.stock({ asOf: lastMoment + 1 })).items[0].onHand, 5);
});

test('порядок списания: раньше истекает — раньше уходит, бессрочные последними', async () => {
  const { store } = await storeAt();
  await store.execute('receive', recv('main', [
    { sku: 'a', lot: 'none', qty: 1, unitCost: 100 },
    { sku: 'a', lot: 'later', qty: 1, unitCost: 100, expires: '2031-01-01' },
    { sku: 'a', lot: 'sooner', qty: 1, unitCost: 100, expires: '2030-01-01' },
  ]));
  const res = await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 3 }] });
  assert.deepEqual(res.data.allocations.map((a) => a.lot), ['sooner', 'later', 'none']);
});

test('порядок списания: при равном сроке — кто раньше поступил', async () => {
  const { store } = await storeAt();
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'A', qty: 1, unitCost: 100, expires: '2030-01-01' }]));
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'B', qty: 1, unitCost: 100, expires: '2030-01-01' }]));
  const res = await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 2 }] });
  assert.deepEqual(res.data.allocations.map((a) => a.lot), ['A', 'B']);

  await store.execute('receive', recv('main', [
    { sku: 'b', lot: 'X', qty: 1, unitCost: 100 },
    { sku: 'b', lot: 'Y', qty: 1, unitCost: 100 },
  ]));
  const res2 = await store.execute('reserve', { orderId: 'o2', lines: [{ sku: 'b', qty: 2 }] });
  assert.deepEqual(res2.data.allocations.map((a) => a.lot), ['X', 'Y']);
});

test('резерв истекает по expiresAt и с этого момента ничего не держит', async () => {
  const { store, advance } = await storeAt();
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 10, unitCost: 100 }]));
  const res = await store.execute('reserve', { orderId: 'o1', ttl: 60, lines: [{ sku: 'a', qty: 4 }] });
  assert.equal(res.data.expiresAt, res.at + 60_000);
  assert.equal((await store.stock({})).items[0].reserved, 4);

  advance(59_999);
  assert.equal((await store.stock({})).items[0].reserved, 4);
  assert.equal((await store.order('o1')).status, 'reserved');

  advance(1);
  assert.equal((await store.stock({})).items[0].reserved, 0);
  assert.equal((await store.stock({})).items[0].available, 10);
  assert.equal((await store.order('o1')).status, 'expired');
  await assert.rejects(store.execute('ship', { orderId: 'o1' }), { code: 'RESERVATION_EXPIRED' });
  await assert.rejects(store.execute('cancel', { orderId: 'o1' }), { code: 'RESERVATION_EXPIRED' });
});

test('резерв берёт партии, годные весь срок резерва', async () => {
  // 2023-11-15 00:00 UTC: партия L1 кончается 2023-11-16 (до 00:00 UTC 17-го).
  const { store } = await storeAt(Date.UTC(2023, 10, 15));
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 10, unitCost: 100, expires: '2023-11-16' }]));
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L2', qty: 10, unitCost: 100 }]));

  // ttl 900 с укладывается в срок партии — берём L1.
  const ok = await store.execute('reserve', { orderId: 'o1', ttl: 900, lines: [{ sku: 'a', qty: 5 }] });
  assert.equal(ok.data.allocations[0].lot, 'L1');

  // Длинный ttl переживает срок партии — берём бессрочную L2.
  await store.execute('cancel', { orderId: 'o1' });
  const long = await store.execute('reserve', { orderId: 'o2', ttl: 604_800, lines: [{ sku: 'a', qty: 5 }] });
  assert.equal(long.data.allocations[0].lot, 'L2');
});

test('резерв всё или ничего и нехватка с details', async () => {
  const { store } = await storeAt();
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 3, unitCost: 100 }]));
  await store.execute('receive', recv('main', [{ sku: 'b', lot: 'L1', qty: 1, unitCost: 100 }]));
  const err = await store.execute('reserve', {
    orderId: 'o1', lines: [{ sku: 'a', qty: 2 }, { sku: 'b', qty: 2 }],
  }).catch((e) => e);
  assert.equal(err.code, 'INSUFFICIENT_STOCK');
  assert.equal(err.status, 409);
  assert.deepEqual(err.details, { lines: [{ sku: 'b', requested: 2, available: 1 }] });
  // Ничего не зарезервировано.
  assert.equal((await store.stock({ sku: 'a' })).items[0].reserved, 0);
  // Ключа нет — заказ не занят.
  assert.equal((await store.order('o1').catch((e) => e)).code, 'ORDER_NOT_FOUND');
});

test('резерв: весь заказ с первого по порядку склада, который покрывает целиком', async () => {
  const { store } = await storeAt();
  await store.execute('receive', recv('b', [{ sku: 'a', lot: 'L1', qty: 5, unitCost: 100 }]));
  await store.execute('receive', recv('a', [{ sku: 'a', lot: 'L1', qty: 2, unitCost: 100 }]));
  await store.execute('receive', recv('a', [{ sku: 'b', lot: 'L1', qty: 5, unitCost: 100 }]));
  await store.execute('receive', recv('b', [{ sku: 'b', lot: 'L1', qty: 5, unitCost: 100 }]));

  // Заказ {a:2, b:5} покрывает склад a целиком.
  const res = await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 2 }, { sku: 'b', qty: 5 }] });
  assert.deepEqual(res.data.allocations.map((x) => x.warehouse), ['a', 'a']);
  // Склад «a» идёт раньше «b» по кодовым точкам и покрывает по отдельности.
  assert.deepEqual(res.data.allocations.map((x) => x.sku), ['a', 'b']);
});

test('резерв с warehouse берёт только с него', async () => {
  const { store } = await storeAt();
  await store.execute('receive', recv('a', [{ sku: 'x', lot: 'L1', qty: 5, unitCost: 100 }]));
  await store.execute('receive', recv('b', [{ sku: 'x', lot: 'L1', qty: 5, unitCost: 100 }]));
  const res = await store.execute('reserve', { orderId: 'o1', warehouse: 'b', lines: [{ sku: 'x', qty: 5 }] });
  assert.deepEqual(res.data.allocations, [{ sku: 'x', warehouse: 'b', lot: 'L1', qty: 5 }]);
  // На складе «a» всего 5 — шестая единица не помещается, хотя на «b» ещё ничего нет.
  const err = await store.execute('reserve', { orderId: 'o2', warehouse: 'a', lines: [{ sku: 'x', qty: 6 }] }).catch((e) => e);
  assert.equal(err.code, 'INSUFFICIENT_STOCK');
  assert.deepEqual(err.details.lines, [{ sku: 'x', requested: 6, available: 5 }]);
});

test('резерв: повторы sku складываются, порядок по первому появлению', async () => {
  const { store } = await storeAt();
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 10, unitCost: 100 }, { sku: 'b', lot: 'L1', qty: 10, unitCost: 100 }]));
  const res = await store.execute('reserve', {
    orderId: 'o1', lines: [{ sku: 'b', qty: 1 }, { sku: 'a', qty: 2 }, { sku: 'b', qty: 3 }],
  });
  assert.deepEqual(res.data.allocations, [
    { sku: 'b', warehouse: 'main', lot: 'L1', qty: 4 },
    { sku: 'a', warehouse: 'main', lot: 'L1', qty: 2 },
  ]);
});

test('заказ занимается один раз, даже если истёк или отменён', async () => {
  const { store, advance } = await storeAt();
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 10, unitCost: 100 }]));
  await store.execute('reserve', { orderId: 'o1', ttl: 10, lines: [{ sku: 'a', qty: 1 }] });
  advance(20_000);
  const err = await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] }).catch((e) => e);
  assert.equal(err.code, 'ORDER_EXISTS');
});

test('ship: частичная отгрузка, остаток в резерве, проверки по порядку', async () => {
  const { store } = await storeAt();
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 10, unitCost: 100 }]));
  await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 4 }] });
  const part = await store.execute('ship', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] });
  assert.deepEqual(part.data.items, [{ sku: 'a', warehouse: 'main', lot: 'L1', qty: 1, cost: 100 }]);
  assert.equal((await store.order('o1')).status, 'partial');
  assert.equal((await store.stock({})).items[0].reserved, 3);
  assert.equal((await store.stock({})).items[0].onHand, 9);

  const err = await store.execute('ship', { orderId: 'o1', lines: [{ sku: 'a', qty: 4 }] }).catch((e) => e);
  assert.equal(err.code, 'SHIP_EXCEEDS_RESERVED');

  await store.execute('ship', { orderId: 'o1' });
  assert.equal((await store.order('o1')).status, 'shipped');
  assert.equal((await store.execute('ship', { orderId: 'o1' }).catch((e) => e)).code, 'ORDER_CLOSED');
  assert.equal((await store.execute('ship', { orderId: 'nope' }).catch((e) => e)).code, 'ORDER_NOT_FOUND');
});

test('ship: партии уходят в порядке allocations', async () => {
  const { store } = await storeAt();
  await store.execute('receive', recv('main', [
    { sku: 'a', lot: 'first', qty: 2, unitCost: 100 },
    { sku: 'a', lot: 'second', qty: 2, unitCost: 100 },
  ]));
  await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 3 }] });
  const shipped = await store.execute('ship', { orderId: 'o1' });
  assert.deepEqual(shipped.data.items.map((i) => [i.lot, i.qty]), [['first', 2], ['second', 1]]);
});

test('return: возврат в те же партии с конца, стоимость по отгрузке', async () => {
  const { store } = await storeAt();
  await store.execute('receive', recv('main', [
    { sku: 'a', lot: 'first', qty: 2, unitCost: 100 },
    { sku: 'a', lot: 'second', qty: 2, unitCost: 300 },
  ]));
  await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 4 }] });
  await store.execute('ship', { orderId: 'o1' });

  const back = await store.execute('return', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] });
  assert.deepEqual(back.data.items, [{ sku: 'a', warehouse: 'main', lot: 'second', qty: 1, cost: 300 }]);
  assert.equal((await store.order('o1')).lines[0].returned, 1);
  assert.equal((await store.order('o1')).lines[0].shipped, 4);
  assert.equal((await store.stock({})).items[0].onHand, 1);
});

test('return: больше отгруженного нельзя, закрытый заказ не пополняется', async () => {
  const { store } = await storeAt();
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 10, unitCost: 100 }]));
  await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 2 }] });
  await store.execute('cancel', { orderId: 'o1' });
  const err = await store.execute('return', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] }).catch((e) => e);
  assert.equal(err.code, 'RETURN_EXCEEDS_SHIPPED');

  await store.execute('reserve', { orderId: 'o2', lines: [{ sku: 'a', qty: 2 }] });
  await store.execute('ship', { orderId: 'o2' });
  const tooMuch = await store.execute('return', { orderId: 'o2', lines: [{ sku: 'a', qty: 3 }] }).catch((e) => e);
  assert.equal(tooMuch.code, 'RETURN_EXCEEDS_SHIPPED');
  // Допустим при любом статусе: заказ уже отгружен целиком.
  await store.execute('return', { orderId: 'o2', lines: [{ sku: 'a', qty: 2 }] });
  assert.equal((await store.stock({})).items[0].onHand, 10);
});

test('return по частям: стоимость возврата считается от остатка отгрузки, деньги не теряются', async () => {
  const { store } = await storeAt();
  // 2 единицы, доставка 3 цента: стоимость партии 3, отгрузка забирает всё.
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 2, unitCost: 0 }], { freight: 3 }));
  assert.equal((await store.stock({})).items[0].cost, 3);
  await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 2 }] });
  const ship = await store.execute('ship', { orderId: 'o1' });
  assert.equal(ship.data.items[0].cost, 3);

  // Возврат по одной: round(3·1/2) = 2 (половина вверх), последняя единица забирает остаток 1.
  const first = await store.execute('return', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] });
  assert.equal(first.data.items[0].cost, 2);
  const second = await store.execute('return', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] });
  assert.equal(second.data.items[0].cost, 1);
  // Все деньги вернулись в партию: 1 + 2 = 3, shipped = 0.
  assert.deepEqual((await store.audit({})).money, { received: 3, onHand: 3, shipped: 0, writtenOff: 0 });
  assert.equal((await store.stock({})).items[0].cost, 3);

  // 3 единицы стоимостью 1000: возврат по одной — 333, 334, 333 (последняя берёт остаток).
  await store.execute('receive', recv('main', [{ sku: 'b', lot: 'L1', qty: 3, unitCost: 1000 }], { freight: 1000 }));
  await store.execute('reserve', { orderId: 'o2', lines: [{ sku: 'b', qty: 3 }] });
  await store.execute('ship', { orderId: 'o2' });
  const costs = [];
  for (let i = 0; i < 3; i += 1) {
    const r = await store.execute('return', { orderId: 'o2', lines: [{ sku: 'b', qty: 1 }] });
    costs.push(r.data.items[0].cost);
  }
  assert.deepEqual(costs, [1333, 1334, 1333]);
  assert.equal(costs.reduce((a, b) => a + b, 0), 4000);
});

test('return по частям: цент возвращается в ту же часть, что и ушёл при отгрузке', async () => {
  const { store } = await storeAt();
  // 3 единицы стоимостью 4000: отгрузка по одной — 1333, 1334, 1333.
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 3, unitCost: 1000 }], { freight: 1000 }));
  await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 3 }] });
  const shipCosts = [];
  for (let i = 0; i < 3; i += 1) {
    shipCosts.push((await store.execute('ship', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] })).data.items[0].cost);
  }
  assert.deepEqual(shipCosts, [1333, 1334, 1333]);
  // Возврат с последних отгруженных единиц: 1333, затем остаток 2667 на 2 единицы — 1334, последняя 1333.
  const backCosts = [];
  for (let i = 0; i < 3; i += 1) {
    backCosts.push((await store.execute('return', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] })).data.items[0].cost);
  }
  assert.deepEqual(backCosts, [1333, 1334, 1333]);
  assert.deepEqual((await store.audit({})).money, { received: 4000, onHand: 4000, shipped: 0, writtenOff: 0 });

  // Несколько отгрузок одной партии: возврат гасит последнюю отгрузку целиком, потом предыдущую.
  await store.execute('receive', recv('main', [{ sku: 'b', lot: 'L1', qty: 3, unitCost: 0 }], { freight: 10 }));
  await store.execute('reserve', { orderId: 'o2', lines: [{ sku: 'b', qty: 3 }] });
  const s1 = await store.execute('ship', { orderId: 'o2', lines: [{ sku: 'b', qty: 1 }] }); // round(10/3)=3
  const s2 = await store.execute('ship', { orderId: 'o2', lines: [{ sku: 'b', qty: 1 }] }); // round(7/2)=4
  const s3 = await store.execute('ship', { orderId: 'o2' }); // остаток 3
  assert.deepEqual([s1, s2, s3].map((s) => s.data.items[0].cost), [3, 4, 3]);
  const r1 = await store.execute('return', { orderId: 'o2', lines: [{ sku: 'b', qty: 1 }] });
  const r2 = await store.execute('return', { orderId: 'o2', lines: [{ sku: 'b', qty: 1 }] });
  const r3 = await store.execute('return', { orderId: 'o2', lines: [{ sku: 'b', qty: 1 }] });
  assert.deepEqual([r1, r2, r3].map((r) => r.data.items[0].cost), [3, 4, 3]);
  assert.equal((await store.stock({ warehouse: 'main', sku: 'b' })).items[0].cost, 10);
});

test('adjust: минус только свободное, плюс с нулевой стоимостью, просрочка списывается', async () => {
  const { store } = await storeAt();
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 10, unitCost: 100, expires: '2020-01-01' }]));
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L2', qty: 5, unitCost: 100 }]));
  await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 5 }] });

  const err = await store.execute('adjust', { warehouse: 'main', sku: 'a', lot: 'L2', delta: -6, reason: 'x' }).catch((e) => e);
  assert.equal(err.code, 'INSUFFICIENT_STOCK');
  assert.deepEqual(err.details.lines, [{ sku: 'a', requested: 6, available: 0 }]);

  // Просроченную партию списывать можно.
  const gone = await store.execute('adjust', { warehouse: 'main', sku: 'a', lot: 'L1', delta: -10, reason: 'срок' });
  assert.equal(gone.data.cost, 1000);
  const plus = await store.execute('adjust', { warehouse: 'main', sku: 'a', lot: 'L2', delta: 3, reason: 'нашли' });
  assert.equal(plus.data.cost, 0);
  const audit = await store.audit({});
  assert.equal(audit.money.writtenOff, 1000);
  // Плюс добавляет единицы с нулевой стоимостью: в деньгах остаток = 500 (5×100).
  assert.equal(audit.money.onHand, 500);
  assert.equal(audit.money.received, audit.money.onHand + audit.money.shipped + audit.money.writtenOff);
  assert.equal(audit.lots[0].onHand, 8);

  const missing = await store.execute('adjust', { warehouse: 'main', sku: 'x', lot: 'L1', delta: 1, reason: 'x' }).catch((e) => e);
  assert.equal(missing.code, 'LOT_NOT_FOUND');
  assert.equal(missing.status, 404);
});

test('transfer: свободные годные партии по порядку списания, срок сохраняется', async () => {
  const { store } = await storeAt();
  await store.execute('receive', recv('from', [
    { sku: 'a', lot: 'L1', qty: 2, unitCost: 100, expires: '2030-01-01' },
    { sku: 'a', lot: 'L2', qty: 5, unitCost: 200 },
  ]));
  await store.execute('reserve', { orderId: 'o1', warehouse: 'from', lines: [{ sku: 'a', qty: 1 }] });
  const res = await store.execute('transfer', { from: 'from', to: 'to', sku: 'a', qty: 3 });
  assert.deepEqual(res.data.items, [
    { lot: 'L1', qty: 1, cost: 100 },
    { lot: 'L2', qty: 2, cost: 400 },
  ]);
  const audit = await store.audit({});
  const moved = audit.lots.find((l) => l.warehouse === 'to' && l.lot === 'L1');
  assert.equal(moved.expires, '2030-01-01');

  const err = await store.execute('transfer', { from: 'from', to: 'to', sku: 'a', qty: 10 }).catch((e) => e);
  assert.equal(err.code, 'INSUFFICIENT_STOCK');
  assert.deepEqual(err.details.lines, [{ sku: 'a', requested: 10, available: 3 }]);
});

test('receive: доставка делится методом наибольших остатков, равные остатки — ранней строке', async () => {
  const { store } = await storeAt();
  // 3 строки по 100 центов, доставка 100: по 33 + 1 цент остатка на наибольший остаток (все равны → первая).
  const res = await store.execute('receive', recv('main', [
    { sku: 'a', lot: 'L1', qty: 1, unitCost: 100 },
    { sku: 'b', lot: 'L1', qty: 1, unitCost: 100 },
    { sku: 'c', lot: 'L1', qty: 1, unitCost: 100 },
  ], { freight: 100 }));
  assert.deepEqual(res.data.lines.map((l) => l.cost), [134, 133, 133]);

  // Все цены нули — пропорционально количеству.
  const byQty = await store.execute('receive', recv('main', [
    { sku: 'd', lot: 'L1', qty: 1, unitCost: 0 },
    { sku: 'e', lot: 'L1', qty: 2, unitCost: 0 },
  ], { freight: 10 }));
  assert.deepEqual(byQty.data.lines.map((l) => l.cost), [3, 7]);
});

test('receive: другой срок годности у известной пары sku + lot — LOT_MISMATCH', async () => {
  const { store } = await storeAt();
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 1, unitCost: 100, expires: '2030-01-01' }]));
  const other = await store.execute('receive', recv('other', [{ sku: 'a', lot: 'L1', qty: 1, unitCost: 100 }])).catch((e) => e);
  assert.equal(other.code, 'LOT_MISMATCH');
  const same = await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 1, unitCost: 100, expires: '2030-01-01' }]));
  assert.equal(same.type, 'received');

  const inside = await store.execute('receive', recv('main', [
    { sku: 'z', lot: 'L1', qty: 1, unitCost: 100, expires: '2030-01-01' },
    { sku: 'z', lot: 'L1', qty: 1, unitCost: 100, expires: '2031-01-01' },
  ])).catch((e) => e);
  assert.equal(inside.code, 'LOT_MISMATCH');
});

test('receive: просроченную партию принять можно', async () => {
  const { store } = await storeAt();
  const res = await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 1, unitCost: 100, expires: '1970-01-02' }]));
  assert.equal(res.type, 'received');
  assert.equal((await store.stock({})).items[0].onHand, 1);
});

test('свободно = остаток минус действующие резервы; отчёт stock', async () => {
  const { store } = await storeAt();
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 10, unitCost: 100 }]));
  await store.execute('receive', recv('main', [{ sku: 'b', lot: 'L1', qty: 5, unitCost: 200 }]));
  await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 4 }] });
  const report = await store.stock({});
  assert.deepEqual(report.items, [
    { warehouse: 'main', sku: 'a', onHand: 10, reserved: 4, available: 6, cost: 1000 },
    { warehouse: 'main', sku: 'b', onHand: 5, reserved: 0, available: 5, cost: 1000 },
  ]);
});

test('валидация: лишние поля, даты, строки, границы', async () => {
  const { store } = await storeAt();
  const bad = async (type, body, what) => {
    const err = await store.execute(type, body).catch((e) => e);
    assert.equal(err.code, 'VALIDATION', `${what}: ${err.code}`);
    assert.equal(err.status, 400);
  };
  await bad('receive', { warehouse: 'main', lines: [{ sku: 'a', lot: 'L1', qty: 1, unitCost: 1 }], extra: 1 }, 'лишнее поле');
  await bad('receive', { warehouse: 'main', lines: [{ sku: 'a', lot: 'L1', qty: 1, unitCost: 1, extra: 1 }] }, 'лишнее поле строки');
  await bad('receive', { warehouse: 'main', lines: [{ sku: 'a', lot: 'L1', qty: 0, unitCost: 1 }] }, 'qty 0');
  await bad('receive', { warehouse: 'main', lines: [{ sku: 'a', lot: 'L1', qty: 1_000_001, unitCost: 1 }] }, 'qty много');
  await bad('receive', { warehouse: 'main', lines: [{ sku: 'a', lot: 'L1', qty: 1, unitCost: -1 }] }, 'unitCost < 0');
  await bad('receive', { warehouse: 'main', lines: [{ sku: 'a', lot: 'L1', qty: 1, unitCost: 1, expires: '2030-02-30' }] }, 'нет такой даты');
  await bad('receive', { warehouse: 'main', lines: [{ sku: 'a', lot: 'L1', qty: 1, unitCost: 1, expires: '1969-12-31' }] }, 'до 1970');
  await bad('receive', { warehouse: 'main', lines: [] }, 'пустые lines');
  await bad('reserve', { orderId: 'o1', ttl: 0, lines: [{ sku: 'a', qty: 1 }] }, 'ttl 0');
  await bad('reserve', { orderId: 'o1', ttl: 604_801, lines: [{ sku: 'a', qty: 1 }] }, 'ttl много');
  await bad('reserve', { orderId: 'x'.repeat(65), lines: [{ sku: 'a', qty: 1 }] }, 'длинный orderId');
  await bad('reserve', { orderId: 'a\u0001', lines: [{ sku: 'a', qty: 1 }] }, 'управляющий символ');
  await bad('reserve', { orderId: 'a\uD800', lines: [{ sku: 'a', qty: 1 }] }, 'одиночный суррогат');
  await bad('adjust', { warehouse: 'main', sku: 'a', lot: 'L1', delta: 0, reason: 'x' }, 'delta 0');
  await bad('adjust', { warehouse: 'main', sku: 'a', lot: 'L1', delta: 1, reason: 'r'.repeat(201) }, 'длинный reason');
  await bad('transfer', { from: 'a', to: 'a', sku: 'a', qty: 1 }, 'from == to');
  await bad('ship', { orderId: 'o1', lines: [] }, 'пустые lines у ship');
  const unknown = await store.execute('nope', { orderId: 'o1' }).catch((e) => e);
  assert.equal(unknown.code, 'NOT_FOUND');
  assert.equal(unknown.status, 404);
  // Необязательное поле null — то же, что отсутствие.
  await store.execute('receive', recv('main', [{ sku: 'a', lot: 'L1', qty: 1, unitCost: 1, expires: null }], { freight: null }));
  const res = await store.execute('reserve', { orderId: 'o1', ttl: null, warehouse: null, lines: [{ sku: 'a', qty: 1 }] });
  assert.equal(res.type, 'reserved');
});

test('валидация: длина строки — в символах Unicode, а не в UTF-16 единицах', async () => {
  const { store } = await storeAt();
  // 64 эмодзи — это 64 символа Unicode (128 UTF-16 единиц): допустимо.
  const emoji64 = '😀'.repeat(64);
  const ok = await store.execute('receive', recv(emoji64, [{ sku: 'a', lot: 'L1', qty: 1, unitCost: 1 }]));
  assert.equal(ok.type, 'received');
  assert.equal(ok.data.warehouse, emoji64);
  // 65 символов — уже ошибка.
  const tooLong = await store.execute('receive', recv('😀'.repeat(65), [{ sku: 'a', lot: 'L1', qty: 1, unitCost: 1 }])).catch((e) => e);
  assert.equal(tooLong.code, 'VALIDATION');
  // reason и ключ идемпотентности — до 200 символов.
  const adj = await store.execute('adjust', { warehouse: emoji64, sku: 'a', lot: 'L1', delta: 1, reason: '😀'.repeat(200) });
  assert.equal(adj.type, 'adjusted');
  const adjBad = await store.execute('adjust', { warehouse: emoji64, sku: 'a', lot: 'L1', delta: 1, reason: '😀'.repeat(201) }).catch((e) => e);
  assert.equal(adjBad.code, 'VALIDATION');
  const keyed = await store.execute('adjust', { warehouse: emoji64, sku: 'a', lot: 'L1', delta: 1, reason: 'r' }, { key: '😀'.repeat(200) });
  assert.equal(keyed.type, 'adjusted');
  const keyBad = await store.execute('adjust', { warehouse: emoji64, sku: 'a', lot: 'L1', delta: 1, reason: 'r' }, { key: '😀'.repeat(201) }).catch((e) => e);
  assert.equal(keyBad.code, 'VALIDATION');
});
