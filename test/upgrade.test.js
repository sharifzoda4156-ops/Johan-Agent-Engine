// Раздел 4: перенос журнала v1 в v2.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/store.js';
import { diskIo } from '../src/io.js';
import { ZERO_HASH, recordLine } from '../src/journal.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'stockd-'));
const CLOCK = () => Date.parse('2026-01-05T12:00:00.000Z');

/** Журнал так, как его писал стартер: price в евро, at строкой ISO. */
const v1 = (events) => `${events.map((e) => JSON.stringify(e)).join('\n')}\n`;

const base = [
  { seq: 1, at: '2026-01-05T10:00:00.000Z', type: 'receive', warehouse: 'main', lines: [{ sku: 'tea', lot: 'L1', qty: 10, price: 2.5 }] },
  { seq: 2, at: '2026-01-05T10:01:00.000Z', type: 'reserve', orderId: 'o1', ttl: 900, lines: [{ sku: 'tea', qty: 4 }] },
];

async function writeV1(dir, events) {
  await fs.writeFile(path.join(dir, 'journal.jsonl'), v1(events));
}

test('v1 → v2: seq с 1, key и fp null, цена в центах, срок резерва null', async () => {
  const dir = await tmp();
  await writeV1(dir, base);
  const store = await openStore(dir, { clock: CLOCK });
  const lines = (await fs.readFile(path.join(dir, 'journal.jsonl'), 'utf8')).split('\n').filter(Boolean);
  const recs = lines.map((l) => JSON.parse(l));
  assert.deepEqual(recs.map((r) => r.seq), [1, 2]);
  assert.ok(recs.every((r) => r.v === 2 && r.key === null && r.fp === null));
  assert.equal(recs[0].prev, ZERO_HASH);
  assert.equal(recs[1].prev, recs[0].hash);
  assert.deepEqual(recs[0].data, {
    warehouse: 'main', lines: [{ sku: 'tea', lot: 'L1', qty: 10, cost: 2500, expires: null }],
  });
  // Старый сервис не ограничивал срок резерва.
  assert.equal(recs[1].data.expiresAt, null);
  assert.deepEqual(recs[1].data.allocations, [{ sku: 'tea', warehouse: 'main', lot: 'L1', qty: 4 }]);
  const order = await store.order('o1');
  assert.equal(order.status, 'reserved');
  assert.equal(order.expiresAt, null);
  assert.equal((await store.stock({})).items[0].reserved, 4);
});

test('v1 → v2: исходник байт в байт в journal.v1.bak', async () => {
  const dir = await tmp();
  await writeV1(dir, base);
  const raw = await fs.readFile(path.join(dir, 'journal.jsonl'));
  await openStore(dir, { clock: CLOCK });
  const bak = await fs.readFile(path.join(dir, 'journal.v1.bak'));
  assert.deepEqual(bak, raw);
});

test('v1 → v2: at не убывает — берётся время предыдущего', async () => {
  const dir = await tmp();
  await writeV1(dir, [
    { seq: 1, at: '2026-01-05T10:00:00.000Z', type: 'receive', lines: [{ sku: 'tea', lot: 'L1', qty: 1, price: 1 }] },
    { seq: 2, at: '2026-01-05T09:00:00.000Z', type: 'receive', lines: [{ sku: 'tea', lot: 'L2', qty: 1, price: 1 }] },
  ]);
  await openStore(dir, { clock: CLOCK });
  const recs = (await fs.readFile(path.join(dir, 'journal.jsonl'), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(recs[0].at, Date.parse('2026-01-05T10:00:00.000Z'));
  assert.equal(recs[1].at, recs[0].at);
  // Нет warehouse у прихода — склад main.
  assert.equal(recs[0].data.warehouse, 'main');
});

test('v1 → v2: старая отгрузка — свершившийся факт и стоимость по партии', async () => {
  const dir = await tmp();
  await writeV1(dir, [
    { seq: 1, at: '2026-01-05T10:00:00.000Z', type: 'receive', warehouse: 'main', lines: [{ sku: 'tea', lot: 'L1', qty: 10, price: 2.5 }] },
    { seq: 2, at: '2026-01-05T10:01:00.000Z', type: 'reserve', orderId: 'o1', ttl: 900, lines: [{ sku: 'tea', qty: 4 }] },
    { seq: 3, at: '2026-01-05T10:02:00.000Z', type: 'ship', orderId: 'o1' },
  ]);
  const store = await openStore(dir, { clock: CLOCK });
  const order = await store.order('o1');
  assert.equal(order.status, 'shipped');
  const items = (await fs.readFile(path.join(dir, 'journal.jsonl'), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l))[2].data.items;
  assert.deepEqual(items, [{ sku: 'tea', warehouse: 'main', lot: 'L1', qty: 4, cost: 1000 }]);
  assert.equal((await store.stock({})).items[0].onHand, 6);
});

test('v1 → v2: старая отгрузка — без проверки срока годности партии', async () => {
  const dir = await tmp();
  // Партия годна на момент резерва (2026-01-05), отгружена до истечения (2026-01-06),
  // а сейчас — уже после срока: отгрузка всё равно переносится.
  await writeV1(dir, [
    { seq: 1, at: '2026-01-05T10:00:00.000Z', type: 'receive', warehouse: 'main', lines: [{ sku: 'tea', lot: 'L1', qty: 10, price: 1, expires: '2026-01-06' }] },
    { seq: 2, at: '2026-01-05T10:01:00.000Z', type: 'reserve', orderId: 'o1', ttl: 900, lines: [{ sku: 'tea', qty: 4 }] },
    { seq: 3, at: '2026-01-05T10:02:00.000Z', type: 'ship', orderId: 'o1' },
  ]);
  const store = await openStore(dir, { clock: () => Date.parse('2026-01-10T00:00:00.000Z') });
  assert.equal((await store.stock({})).items[0].onHand, 6);
  assert.equal((await store.order('o1')).status, 'shipped');
});

test('v1 → v2: старая отгрузка позже срока пометки партии всё равно переносится', async () => {
  const dir = await tmp();
  // Партия кончается 2026-01-05, резерв и отгрузка — в тот же день: годна.
  await writeV1(dir, [
    { seq: 1, at: '2026-01-05T00:00:00.000Z', type: 'receive', warehouse: 'main', lines: [{ sku: 'tea', lot: 'L1', qty: 10, price: 1, expires: '2026-01-05' }] },
    { seq: 2, at: '2026-01-05T23:59:00.000Z', type: 'reserve', orderId: 'o1', lines: [{ sku: 'tea', qty: 4 }] },
    { seq: 3, at: '2026-01-06T01:00:00.000Z', type: 'ship', orderId: 'o1' },
  ]);
  const store = await openStore(dir, { clock: () => Date.parse('2026-01-10T00:00:00.000Z') });
  assert.equal((await store.order('o1')).status, 'shipped');
  assert.equal((await store.stock({})).items[0].onHand, 6);
});

test('v1 → v2: прерванный перенос доводится до конца с тем же результатом', async () => {
  const dir = await tmp();
  await writeV1(dir, base);
  // Обрыв после шага с бэкапом (первая запись writeAtomic — бэкап, вторая — журнал).
  let calls = 0;
  const io = {
    ...diskIo,
    writeAtomic: async (file, buf) => {
      calls += 1;
      if (calls === 2) throw new Error('обрыв');
      return diskIo.writeAtomic(file, buf);
    },
  };
  const failed = await openStore(dir, { clock: CLOCK, io }).catch((e) => e);
  assert.ok(failed instanceof Error);
  assert.ok((await fs.readFile(path.join(dir, 'journal.v1.bak'), 'utf8')) === v1(base));
  // Журнал ещё в v1 — открытие доводит перенос.
  const store = await openStore(dir, { clock: CLOCK });
  const recs = (await fs.readFile(path.join(dir, 'journal.jsonl'), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.deepEqual(recs.map((r) => r.seq), [1, 2]);
  assert.equal((await store.stock({})).items[0].onHand, 10);

  // И повторный открыватель видит то же самое.
  const again = await openStore(dir, { clock: CLOCK });
  assert.equal((await again.stock({})).items[0].reserved, 4);
});

test('v1 → v2: обрыв на первом шаге (бэкап не записан) — журнал ещё v1', async () => {
  const dir = await tmp();
  await writeV1(dir, base);
  let calls = 0;
  const io = {
    ...diskIo,
    writeAtomic: async (file, buf) => {
      calls += 1;
      if (calls === 1) throw new Error('обрыв');
      return diskIo.writeAtomic(file, buf);
    },
  };
  await openStore(dir, { clock: CLOCK, io }).catch(() => {});
  assert.deepEqual(await fs.readdir(dir), ['journal.jsonl']);
  assert.equal(await fs.readFile(path.join(dir, 'journal.jsonl'), 'utf8'), v1(base));
  const store = await openStore(dir, { clock: CLOCK });
  assert.equal((await store.stock({})).items[0].onHand, 10);
});

test('v1 → v2: оборванный хвост v1 отбрасывается', async () => {
  const dir = await tmp();
  await fs.writeFile(path.join(dir, 'journal.jsonl'), `${v1(base)}{"seq":3,"at":"2026`);
  const store = await openStore(dir, { clock: CLOCK });
  assert.equal((await store.stock({})).items[0].onHand, 10);
  const recs = (await fs.readFile(path.join(dir, 'journal.jsonl'), 'utf8')).split('\n').filter(Boolean);
  assert.equal(recs.length, 2);
});

test('v1 → v2: ошибка перевода — UPGRADE_FAILED с номером строки, файлы не тронуты', async () => {
  const cases = [
    ['не JSON', [JSON.stringify(base[0]), '{нет json}'], 2],
    ['неизвестный тип', [JSON.stringify({ seq: 1, at: '2026-01-05T10:00:00.000Z', type: 'переметнуть' })], 1],
    ['нет заказа', [JSON.stringify({ seq: 1, at: '2026-01-05T10:00:00.000Z', type: 'ship', orderId: 'nope' })], 1],
    ['не хватает товара', [
      JSON.stringify(base[0]),
      JSON.stringify({ seq: 2, at: '2026-01-05T10:01:00.000Z', type: 'reserve', orderId: 'o1', lines: [{ sku: 'tea', qty: 100 }] }),
    ], 2],
    ['заказ закрыт', [
      JSON.stringify(base[0]),
      JSON.stringify({ seq: 2, at: '2026-01-05T10:01:00.000Z', type: 'reserve', orderId: 'o1', lines: [{ sku: 'tea', qty: 4 }] }),
      JSON.stringify({ seq: 3, at: '2026-01-05T10:02:00.000Z', type: 'cancel', orderId: 'o1' }),
      JSON.stringify({ seq: 4, at: '2026-01-05T10:03:00.000Z', type: 'ship', orderId: 'o1' }),
    ], 4],
  ];
  for (const [what, events, line] of cases) {
    const dir = await tmp();
    const text = `${events.join('\n')}\n`;
    await fs.writeFile(path.join(dir, 'journal.jsonl'), text);
    const err = await openStore(dir, { clock: CLOCK }).catch((e) => e);
    assert.equal(err.code, 'UPGRADE_FAILED', what);
    assert.equal(err.status, 500, what);
    assert.deepEqual(err.details, { line }, what);
    assert.deepEqual(await fs.readdir(dir), ['journal.jsonl'], `${what}: файлы не созданы`);
    assert.equal(await fs.readFile(path.join(dir, 'journal.jsonl'), 'utf8'), text, `${what}: файл не тронут`);
  }
});

test('v1 → v2: после переноса работают все команды и ключи', async () => {
  const dir = await tmp();
  await writeV1(dir, base);
  const store = await openStore(dir, { clock: CLOCK });
  const res = await store.execute('ship', { orderId: 'o1' }, { key: 'k1' });
  assert.equal(res.seq, 3);
  const again = await openStore(dir, { clock: CLOCK });
  const replay = await again.execute('ship', { orderId: 'o1' }, { key: 'k1' });
  assert.equal(replay.replayed, true);
  assert.equal(replay.seq, 3);
});

test('v1 → v2: партии старых резервов разложены по заказам как у старого сервиса', async () => {
  // Старый сервис брал партии из lot.qty - lot.reserved в своём порядке: бессрочные первыми
  // ('' < любая дата), при равных условиях — порядок появления.
  const dir = await tmp();
  await writeV1(dir, [
    { seq: 1, at: '2026-01-05T10:00:00.000Z', type: 'receive', warehouse: 'main', lines: [
      { sku: 'tea', lot: 'L1', qty: 5, price: 1 },
      { sku: 'tea', lot: 'L2', qty: 5, price: 1, expires: '2027-02-01' },
    ] },
    { seq: 2, at: '2026-01-05T10:01:00.000Z', type: 'reserve', orderId: 'o1', ttl: 900, lines: [{ sku: 'tea', qty: 3 }] },
    { seq: 3, at: '2026-01-05T10:02:00.000Z', type: 'reserve', orderId: 'o2', ttl: 900, lines: [{ sku: 'tea', qty: 3 }] },
  ]);
  await openStore(dir, { clock: CLOCK });
  const recs = (await fs.readFile(path.join(dir, 'journal.jsonl'), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.deepEqual(recs[1].data.allocations, [{ sku: 'tea', warehouse: 'main', lot: 'L1', qty: 3 }]);
  assert.deepEqual(recs[2].data.allocations, [
    { sku: 'tea', warehouse: 'main', lot: 'L1', qty: 2 },
    { sku: 'tea', warehouse: 'main', lot: 'L2', qty: 1 },
  ]);
});

test('v1 → v2: старые резервы не видят чужих резервов при подборе партий', async () => {
  // Старый сервис проверял наличие по sum(qty - reserved), поэтому каждая строка заказа
  // брала партии с начала порядка, а не «весь заказ с одного склада».
  const dir = await tmp();
  await writeV1(dir, [
    { seq: 1, at: '2026-01-05T10:00:00.000Z', type: 'receive', warehouse: 'a', lines: [{ sku: 'y', lot: 'L1', qty: 5, price: 1 }] },
    { seq: 2, at: '2026-01-05T10:00:30.000Z', type: 'receive', warehouse: 'b', lines: [
      { sku: 'x', lot: 'L1', qty: 5, price: 1 },
      { sku: 'y', lot: 'L1', qty: 5, price: 1 },
    ] },
    { seq: 3, at: '2026-01-05T10:01:00.000Z', type: 'reserve', orderId: 'o1', ttl: 900, lines: [{ sku: 'x', qty: 3 }, { sku: 'y', qty: 3 }] },
  ]);
  await openStore(dir, { clock: CLOCK });
  const recs = (await fs.readFile(path.join(dir, 'journal.jsonl'), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.deepEqual(recs[2].data.allocations, [
    { sku: 'x', warehouse: 'b', lot: 'L1', qty: 3 },
    { sku: 'y', warehouse: 'a', lot: 'L1', qty: 3 },
  ]);
});

test('v1 → v2: запись с v:1 — не v1, а порча', async () => {
  const dir = await tmp();
  const rec = { v: 1, seq: 1, at: 1, type: 'receive', data: {}, key: null, fp: null, prev: ZERO_HASH, hash: 'x' };
  await fs.writeFile(path.join(dir, 'journal.jsonl'), recordLine(rec));
  const err = await openStore(dir, { clock: CLOCK }).catch((e) => e);
  assert.equal(err.code, 'JOURNAL_CORRUPT');
  assert.deepEqual(err.details, { seq: 1 });
});
