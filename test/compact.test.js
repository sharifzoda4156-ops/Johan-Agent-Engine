// Раздел 6: сжатие журнала — снимок, архив, очистка; вывоз архива.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/store.js';
import { diskIo } from '../src/io.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'stockd-'));
const T0 = 1_700_000_000_000;

async function seed(dir) {
  const store = await openStore(dir, { clock: () => T0 });
  await store.execute('receive', { warehouse: 'main', lines: [{ sku: 'a', lot: 'L1', qty: 10, unitCost: 100 }] }, { key: 'k1' });
  await store.execute('reserve', { orderId: 'o1', ttl: 3600, lines: [{ sku: 'a', qty: 4 }] }, { key: 'k2' });
  await store.execute('ship', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] });
  return store;
}

test('сжатие: снимок, архив 12 цифр, журнал очищен', async () => {
  const dir = await tmp();
  const store = await seed(dir);
  const res = await store.compact();
  assert.deepEqual(res, { seq: 3 });
  const files = await fs.readdir(dir);
  assert.ok(files.includes('snapshot.json'));
  assert.deepEqual(await fs.readdir(path.join(dir, 'archive')), ['000000000001-000000000003.jsonl']);
  assert.equal(await fs.readFile(path.join(dir, 'journal.jsonl'), 'utf8'), '');
  const archived = (await fs.readFile(path.join(dir, 'archive', '000000000001-000000000003.jsonl'), 'utf8')).split('\n').filter(Boolean);
  assert.equal(archived.length, 3);
  assert.equal(JSON.parse(archived[0]).seq, 1);
});

test('пустой журнал сжимать нечего: файлы не меняются', async () => {
  const dir = await tmp();
  const store = await openStore(dir, { clock: () => T0 });
  const before = await fs.readdir(dir);
  const res = await store.compact();
  assert.deepEqual(res, { seq: 0 });
  assert.deepEqual(await fs.readdir(dir), before);
  // И после сжатия тоже.
  await store.execute('receive', { warehouse: 'main', lines: [{ sku: 'a', lot: 'L1', qty: 1, unitCost: 1 }] });
  await store.compact();
  const snap = await fs.readFile(path.join(dir, 'snapshot.json'), 'utf8');
  const res2 = await store.compact();
  assert.deepEqual(res2, { seq: 1 });
  assert.equal(await fs.readFile(path.join(dir, 'snapshot.json'), 'utf8'), snap);
});

test('после сжатия история работает так же: отчёты за прошлое, events, ключи', async () => {
  const dir = await tmp();
  const store = await seed(dir);
  const auditBefore = await store.audit({});
  const stockPast = await store.stock({ asOf: T0 });
  const eventsBefore = await store.events({});
  await store.compact();

  const again = await openStore(dir, { clock: () => T0 + 1000 });
  assert.deepEqual(await again.audit({ asOf: T0 }), auditBefore);
  assert.deepEqual(await again.stock({ asOf: T0 }), stockPast);
  assert.deepEqual(await again.events({}), eventsBefore);
  const replay = await again.execute('receive', { warehouse: 'main', lines: [{ sku: 'a', lot: 'L1', qty: 10, unitCost: 100 }] }, { key: 'k1' });
  assert.equal(replay.replayed, true);
  assert.equal(replay.seq, 1);
  // Новые события идут после архива.
  const next = await again.execute('receive', { warehouse: 'main', lines: [{ sku: 'b', lot: 'L1', qty: 1, unitCost: 1 }] });
  assert.equal(next.seq, 4);
  assert.equal(JSON.parse(JSON.stringify((await again.events({ after: 3 })).events[0])).seq, 4);
});

test('сжатие можно повторить — второй архив продолжает нумерацию', async () => {
  const dir = await tmp();
  const store = await seed(dir);
  await store.compact();
  await store.execute('receive', { warehouse: 'main', lines: [{ sku: 'b', lot: 'L1', qty: 1, unitCost: 1 }] });
  await store.compact();
  assert.deepEqual((await fs.readdir(path.join(dir, 'archive'))).sort(), [
    '000000000001-000000000003.jsonl', '000000000004-000000000004.jsonl',
  ]);
  const again = await openStore(dir, { clock: () => T0 });
  assert.equal((await again.stock({})).items.length, 2);
  assert.deepEqual((await again.events({})).events.map((e) => e.seq), [1, 2, 3, 4]);
});

test('проверка целостности охватывает архив', async () => {
  const dir = await tmp();
  const store = await seed(dir);
  await store.compact();
  const file = path.join(dir, 'archive', '000000000001-000000000003.jsonl');
  const text = await fs.readFile(file, 'utf8');
  const lines = text.split('\n').filter(Boolean);
  const rec = JSON.parse(lines[1]);
  rec.data.orderId = 'o2';
  lines[1] = JSON.stringify(rec);
  await fs.writeFile(file, `${lines.join('\n')}\n`);
  const err = await openStore(dir, { clock: () => T0 + 1000 }).catch((e) => e);
  assert.equal(err.code, 'JOURNAL_CORRUPT');
  assert.deepEqual(err.details, { seq: 2 });
});

test('снимок — только ускорение: повреждённый, удалённый, чужой — восстанавливаемся из истории', async () => {
  for (const mode of ['corrupt', 'deleted', 'foreign']) {
    const dir = await tmp();
    const store = await seed(dir);
    const expected = await store.audit({});
    await store.compact();
    if (mode === 'corrupt') await fs.writeFile(path.join(dir, 'snapshot.json'), '{порча');
    if (mode === 'deleted') await fs.unlink(path.join(dir, 'snapshot.json'));
    if (mode === 'foreign') await fs.writeFile(path.join(dir, 'snapshot.json'), JSON.stringify({ format: 'другое' }));
    const again = await openStore(dir, { clock: () => T0 + 1000 });
    assert.deepEqual(await again.audit({ asOf: T0 }), expected, mode);
  }
});

test('обрыв сжатия после снимка: архив ещё не создан, данные целы', async () => {
  const dir = await tmp();
  const store = await seed(dir);
  let calls = 0;
  const io = {
    ...diskIo,
    writeAtomic: async (f, b) => {
      calls += 1;
      if (calls === 2) throw new Error('обрыв');
      return diskIo.writeAtomic(f, b);
    },
  };
  const broken = await openStore(dir, { clock: () => T0 + 1000, io });
  await assert.rejects(broken.compact(), /обрыв/);
  const again = await openStore(dir, { clock: () => T0 + 1000 });
  assert.equal((await again.stock({})).items[0].onHand, 9);
  assert.deepEqual((await again.events({})).events.map((e) => e.seq), [1, 2, 3]);
  // И сжатие можно повторить.
  await again.compact();
  assert.deepEqual(await fs.readdir(path.join(dir, 'archive')), ['000000000001-000000000003.jsonl']);
});

test('обрыв сжатия между архивом и очисткой: одинаковые записи не удваиваются', async () => {
  const dir = await tmp();
  const store = await seed(dir);
  let calls = 0;
  const io = {
    ...diskIo,
    writeAtomic: async (f, b) => {
      calls += 1;
      if (calls === 3) throw new Error('обрыв');
      return diskIo.writeAtomic(f, b);
    },
  };
  const broken = await openStore(dir, { clock: () => T0 + 1000, io });
  await assert.rejects(broken.compact(), /обрыв/);
  // Архив есть, журнал ещё полон.
  assert.equal((await fs.readFile(path.join(dir, 'journal.jsonl'), 'utf8')).split('\n').filter(Boolean).length, 3);
  assert.deepEqual(await fs.readdir(path.join(dir, 'archive')), ['000000000001-000000000003.jsonl']);

  const again = await openStore(dir, { clock: () => T0 + 1000 });
  assert.equal((await again.stock({})).items[0].onHand, 9);
  assert.equal((await again.stock({})).items[0].reserved, 3);
  assert.deepEqual((await again.events({})).events.map((e) => e.seq), [1, 2, 3]);
  const next = await again.execute('receive', { warehouse: 'main', lines: [{ sku: 'b', lot: 'L1', qty: 1, unitCost: 1 }] });
  assert.equal(next.seq, 4);
  await again.compact();
  assert.equal(await fs.readFile(path.join(dir, 'journal.jsonl'), 'utf8'), '');
  const third = await openStore(dir, { clock: () => T0 + 1000 });
  assert.equal((await third.stock({})).items.length, 2);
  assert.deepEqual((await third.events({})).events.map((e) => e.seq), [1, 2, 3, 4]);
});

test('вывоз всего архива: работаем со снимка, старые отчёты — HISTORY_GONE', async () => {
  const dir = await tmp();
  const store = await seed(dir);
  await store.compact();
  await fs.rm(path.join(dir, 'archive'), { recursive: true });
  const again = await openStore(dir, { clock: () => T0 + 1000 });
  assert.deepEqual((await again.stock({})).items[0], {
    warehouse: 'main', sku: 'a', onHand: 9, reserved: 3, available: 6, cost: 900,
  });
  assert.equal((await again.order('o1')).status, 'partial');
  // Отчёт не удваивает отгрузки и не теряет резерв после работы со снимка.
  assert.deepEqual((await again.order('o1')).lines, [
    { sku: 'a', ordered: 4, reserved: 3, shipped: 1, returned: 0 },
  ]);
  assert.deepEqual((await again.order('o1')).lines, (await again.order('o1')).lines);
  // Ключи работают.
  const replay = await again.execute('receive', { warehouse: 'main', lines: [{ sku: 'a', lot: 'L1', qty: 10, unitCost: 100 }] }, { key: 'k1' });
  assert.equal(replay.replayed, true);
  assert.equal(replay.seq, 1);
  // Отчёт за время раньше последнего события снимка — HISTORY_GONE (410).
  const old = await again.stock({ asOf: T0 - 1 }).catch((e) => e);
  assert.equal(old.code, 'HISTORY_GONE');
  assert.equal(old.status, 410);
  assert.equal((await again.audit({ asOf: T0 - 1 }).catch((e) => e)).code, 'HISTORY_GONE');
  // И events, если следующее за after уже вывезено.
  assert.equal((await again.events({ after: 0 }).catch((e) => e)).code, 'HISTORY_GONE');
  // А новые команды и последние отчёты — можно.
  const next = await again.execute('receive', { warehouse: 'main', lines: [{ sku: 'b', lot: 'L1', qty: 1, unitCost: 1 }] });
  assert.equal(next.seq, 4);
  assert.equal((await again.stock({})).items.length, 2);
  assert.equal((await again.events({ after: 3 })).events[0].seq, 4);
});

test('вывоз только ранних архивов: снимок покрывает начало, поздние файлы читаются', async () => {
  const dir = await tmp();
  const store = await seed(dir);
  await store.compact();
  await store.execute('receive', { warehouse: 'main', lines: [{ sku: 'b', lot: 'L1', qty: 1, unitCost: 1 }] });
  await store.compact();
  await store.execute('receive', { warehouse: 'main', lines: [{ sku: 'c', lot: 'L1', qty: 1, unitCost: 1 }] });
  // Вывозим самый ранний архив.
  await fs.unlink(path.join(dir, 'archive', '000000000001-000000000003.jsonl'));
  const again = await openStore(dir, { clock: () => T0 + 1000 });
  assert.equal((await again.stock({})).items.length, 3);
  assert.ok((await again.events({ after: 4 })).events.some((e) => e.seq === 5));
  assert.equal((await again.stock({ asOf: T0 - 1 }).catch((e) => e)).code, 'HISTORY_GONE');
});

test('вывоз начала архива: events за вывезенную часть — HISTORY_GONE, а не молчание', async () => {
  const dir = await tmp();
  const store = await seed(dir); // seq 1..3
  await store.compact();
  await store.execute('receive', { warehouse: 'main', lines: [{ sku: 'b', lot: 'L1', qty: 1, unitCost: 1 }] }); // seq 4
  // Вывозим первый архив (1..3): в файлах остаются 4, снимок покрывает 1..3.
  await fs.unlink(path.join(dir, 'archive', '000000000001-000000000003.jsonl'));
  const again = await openStore(dir, { clock: () => T0 + 1000 });
  // next = after + 1 вывезен → ошибка, даже если более поздние события в файлах есть.
  for (const after of [0, 1, 2]) {
    const err = await again.events({ after }).catch((e) => e);
    assert.equal(err.code, 'HISTORY_GONE', `after=${after}`);
    assert.equal(err.status, 410, `after=${after}`);
  }
  assert.equal((await again.events({}).catch((e) => e)).code, 'HISTORY_GONE');
  // after = 3 → следующее (4) в файлах.
  assert.deepEqual((await again.events({ after: 3 })).events.map((e) => e.seq), [4]);

  // Часть архива ниже снимка осталась: её события тоже в файлах и отдаются.
  const dir2 = await tmp();
  const s2 = await seed(dir2); // 1..3
  await s2.compact();
  await s2.execute('receive', { warehouse: 'main', lines: [{ sku: 'b', lot: 'L1', qty: 1, unitCost: 1 }] }); // 4
  await s2.compact(); // архив 4..4, снимок 1..4
  await s2.execute('receive', { warehouse: 'main', lines: [{ sku: 'c', lot: 'L1', qty: 1, unitCost: 1 }] }); // 5
  // Вывозим только 1..3; 4 (ниже снимка) и 5 остаются в файлах.
  await fs.unlink(path.join(dir2, 'archive', '000000000001-000000000003.jsonl'));
  const s3 = await openStore(dir2, { clock: () => T0 + 1000 });
  assert.equal((await s3.events({ after: 2 }).catch((e) => e)).code, 'HISTORY_GONE');
  assert.deepEqual((await s3.events({ after: 3 })).events.map((e) => e.seq), [4, 5]);
});

test('архив вывезен, а годного снимка нет — JOURNAL_CORRUPT, а не пустой склад', async () => {
  const dir = await tmp();
  const store = await seed(dir);
  await store.compact();
  await fs.rm(path.join(dir, 'archive'), { recursive: true });
  await fs.unlink(path.join(dir, 'snapshot.json'));
  const err = await openStore(dir, { clock: () => T0 + 1000 }).catch((e) => e);
  assert.equal(err.code, 'JOURNAL_CORRUPT');
  assert.deepEqual(err.details, { seq: 1 });

  // Архив вывезен, снимок испорчен — тоже порча, а не пустой склад.
  const dir2 = await tmp();
  await seed(dir2).then((s) => s.compact());
  await fs.rm(path.join(dir2, 'archive'), { recursive: true });
  await fs.writeFile(path.join(dir2, 'snapshot.json'), '{порча');
  const err2 = await openStore(dir2, { clock: () => T0 + 1000 }).catch((e) => e);
  assert.equal(err2.code, 'JOURNAL_CORRUPT');
  // А если архив на месте, испорченный снимок не мешает: история читается из архива.
  const dir3 = await tmp();
  await seed(dir3).then((s) => s.compact());
  await fs.writeFile(path.join(dir3, 'snapshot.json'), '{порча');
  const ok = await openStore(dir3, { clock: () => T0 + 1000 });
  assert.equal((await ok.stock({})).items[0].onHand, 9);
});

test('сжатие во время записи очереди: идёт за командами по порядку', async () => {
  const dir = await tmp();
  const store = await openStore(dir, { clock: () => T0 });
  const results = await Promise.all([
    store.execute('receive', { warehouse: 'main', lines: [{ sku: 'a', lot: 'L1', qty: 1, unitCost: 1 }] }),
    store.compact(),
    store.execute('receive', { warehouse: 'main', lines: [{ sku: 'b', lot: 'L1', qty: 1, unitCost: 1 }] }),
  ]);
  assert.equal(results[0].seq, 1);
  assert.equal(results[1].seq, 1);
  assert.equal(results[2].seq, 2);
  const again = await openStore(dir, { clock: () => T0 });
  assert.equal((await again.stock({})).items.length, 2);
});

test('снимок хранит журнал заказа: стоимость частичного возврата та же после сжатия', async () => {
  const dir = await tmp();
  const store = await openStore(dir, { clock: () => T0 });
  await store.execute('receive', { warehouse: 'main', lines: [{ sku: 'a', lot: 'L1', qty: 3, unitCost: 1000 }], freight: 1000 });
  await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 3 }] });
  for (let i = 0; i < 2; i += 1) await store.execute('ship', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] }); // 1333, 1334
  await store.execute('return', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] }); // 1334
  await store.compact();
  const again = await openStore(dir, { clock: () => T0 + 1000 });
  // Возврат оставшейся единицы — 1333, а не пересчёт от полной отгрузки.
  const back = await again.execute('return', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] });
  assert.equal(back.data.items[0].cost, 1333);
  const shipped = await again.execute('ship', { orderId: 'o1' });
  assert.equal(shipped.data.items[0].cost, 1333);
  const last = await again.execute('return', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] });
  assert.equal(last.data.items[0].cost, 1333);
  assert.deepEqual((await again.audit({})).money, { received: 4000, onHand: 4000, shipped: 0, writtenOff: 0 });
});
