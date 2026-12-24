// Раздел 3: журнал v2 — канонический JSON, хеши, целостность, сбои записи, ключи.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/store.js';
import { canonicalJson, compareCodePoints } from '../src/canonical.js';
import { diskIo } from '../src/io.js';
import { ZERO_HASH, parseRecord, recordHash, recordLine } from '../src/journal.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'stockd-'));
const receipt = (sku = 'a', qty = 10, unitCost = 100) => ({
  warehouse: 'main', lines: [{ sku, lot: 'L1', qty, unitCost }],
});

async function storeAt(dir, clock = () => 1_700_000_000_000) {
  return openStore(dir, { clock });
}

const read = (dir) => fs.readFile(path.join(dir, 'journal.jsonl'), 'utf8');
const lines = async (dir) => (await read(dir)).split('\n').filter(Boolean);

test('канонический JSON: порядок ключей по кодовым точкам, без пробелов, не-ASCII как есть', () => {
  assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
  assert.equal(canonicalJson({ z: 0, 'я': 1, 'A': 2 }), '{"A":2,"z":0,"я":1}');
  assert.equal(canonicalJson({ a: { c: 1, b: [3, 2, 1] } }), '{"a":{"b":[3,2,1],"c":1}}');
  assert.equal(canonicalJson('строка'), '"строка"');
  assert.equal(canonicalJson('😀'), '"😀"');
  assert.equal(canonicalJson('a"b\\c'), '"a\\"b\\\\c"');
  assert.equal(canonicalJson('\b\f\n\r\t'), '"\\b\\f\\n\\r\\t"');
  assert.equal(canonicalJson('\u0000\u001f'), '"\\u0000\\u001f"');
  assert.equal(canonicalJson('\u007f'), '"\u007f"');
  assert.equal(canonicalJson({ n: -5, z: 0 }), '{"n":-5,"z":0}');
  // Суррогатная пара сравнивается как одна кодовая точка.
  assert.ok(compareCodePoints('😀', '\uffff') > 0);
  assert.ok(compareCodePoints('\u00e9', 'z') > 0);
});

test('запись журнала: v, seq, at, type, data, key, fp, prev, hash и канонический JSON', async () => {
  const dir = await tmp();
  const store = await storeAt(dir);
  await store.execute('receive', receipt());
  const [line] = await lines(dir);
  assert.equal(line, canonicalJson(JSON.parse(line)));
  const rec = JSON.parse(line);
  assert.equal(rec.v, 2);
  assert.equal(rec.seq, 1);
  assert.equal(rec.type, 'received');
  assert.equal(rec.key, null);
  assert.equal(rec.fp, null);
  assert.equal(rec.prev, ZERO_HASH);
  assert.match(rec.hash, /^[0-9a-f]{64}$/);
  assert.equal(recordHash(rec), rec.hash);
  assert.equal(recordHash({ ...rec, data: { x: 1 } }) !== rec.hash, true);
});

test('цепочка: prev ссылается на hash предыдущей, seq без пропусков', async () => {
  const dir = await tmp();
  const store = await storeAt(dir);
  await store.execute('receive', receipt());
  await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] });
  await store.execute('cancel', { orderId: 'o1' });
  const list = (await lines(dir)).map((l) => JSON.parse(l));
  assert.deepEqual(list.map((r) => r.seq), [1, 2, 3]);
  assert.equal(list[0].prev, ZERO_HASH);
  for (let i = 1; i < list.length; i += 1) assert.equal(list[i].prev, list[i - 1].hash);
  // at не убывает
  assert.ok(list[1].at >= list[0].at);
});

test('оборванный хвост отбрасывается и обрезается, журнал остаётся рабочим', async () => {
  const dir = await tmp();
  const store = await storeAt(dir);
  await store.execute('receive', receipt());
  await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] });
  const good = (await lines(dir)).join('\n') + '\n';
  await fs.writeFile(path.join(dir, 'journal.jsonl'), `${good}{"v":2,"seq":3,"at":17`);
  const again = await storeAt(dir);
  assert.equal(await read(dir), good);
  assert.equal((await again.stock({})).items[0].reserved, 1);
  // И новые команды идут дальше без дыр.
  const next = await again.execute('cancel', { orderId: 'o1' });
  assert.equal(next.seq, 3);
});

test('порча: не JSON, неверный hash, разрыв prev, разрыв seq — JOURNAL_CORRUPT с seq', async () => {
  const dir = await tmp();
  const store = await storeAt(dir);
  await store.execute('receive', receipt());
  await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] });
  const records = (await lines(dir)).map((l) => JSON.parse(l));

  const cases = [
    ['не JSON', `${recordLine(records[0])}не json\n`, 2],
    ['неверный hash', `${recordLine(records[0])}${JSON.stringify({ ...records[1], hash: 'a'.repeat(64) })}\n`, 2],
    ['разрыв prev', `${recordLine(records[0])}${recordLine({ ...records[1], prev: 'b'.repeat(64) })}\n`, 2],
    ['разрыв seq', `${recordLine(records[0])}${recordLine({ ...records[1], seq: 5 })}\n`, 2],
    ['v не 2', `${JSON.stringify({ ...records[0], v: 1 })}\n`, 1],
    ['лишняя пустая', `${recordLine(records[0])}\n\n${recordLine(records[1])}\n`, 2],
  ];
  for (const [what, body, seq] of cases) {
    const bad = await tmp();
    await fs.writeFile(path.join(bad, 'journal.jsonl'), body);
    const err = await storeAt(bad).catch((e) => e);
    assert.equal(err.code, 'JOURNAL_CORRUPT', what);
    assert.equal(err.status, 500, what);
    assert.deepEqual(err.details, { seq }, what);
    assert.equal(await read(bad), body, `${what}: файлы не тронуты`);
  }
});

test('порча последней полной строки тоже JOURNAL_CORRUPT', async () => {
  const dir = await tmp();
  const store = await storeAt(dir);
  await store.execute('receive', receipt());
  const [line] = await lines(dir);
  const rec = JSON.parse(line);
  rec.data.lines[0].qty = 99;
  await fs.writeFile(path.join(dir, 'journal.jsonl'), `${JSON.stringify(rec)}\n`);
  const err = await storeAt(dir).catch((e) => e);
  assert.equal(err.code, 'JOURNAL_CORRUPT');
  assert.deepEqual(err.details, { seq: 1 });
});

test('сбой записи: WRITE_FAILED, состояние не меняется, следующая команда работает', async () => {
  const dir = await tmp();
  let fail = true;
  const io = {
    ...diskIo,
    appendDurable: async (file, buf) => {
      if (fail) throw new Error('диск полон');
      return diskIo.appendDurable(file, buf);
    },
  };
  const store = await openStore(dir, { clock: () => 1_700_000_000_000, io });
  const err = await store.execute('receive', receipt()).catch((e) => e);
  assert.equal(err.code, 'WRITE_FAILED');
  assert.equal(err.status, 500);
  assert.deepEqual((await store.stock({})).items, []);
  assert.equal(await read(dir).catch(() => ''), '');
  fail = false;
  const ok = await store.execute('receive', receipt());
  assert.equal(ok.seq, 1);
  const again = await storeAt(dir);
  assert.equal((await again.stock({})).items[0].onHand, 10);
});

test('сбой записи после частичной строки на диске не ломает журнал', async () => {
  const dir = await tmp();
  let mode = 'half';
  const io = {
    ...diskIo,
    appendDurable: async (file, buf) => {
      if (mode === 'half') {
        const h = await fs.open(file, 'a');
        await h.writeFile(buf.subarray(0, Math.floor(buf.length / 2)));
        await h.close();
        throw new Error('питание пропало');
      }
      if (mode === 'full') {
        // вся строка успела лечь, но подтверждения нет
        await diskIo.appendDurable(file, buf);
        throw new Error('нет подтверждения fsync');
      }
      return diskIo.appendDurable(file, buf);
    },
  };
  const store = await openStore(dir, { clock: () => 1_700_000_000_000, io });
  assert.equal((await store.execute('receive', receipt()).catch((e) => e)).code, 'WRITE_FAILED');
  mode = 'full';
  assert.equal((await store.execute('receive', receipt('b')).catch((e) => e)).code, 'WRITE_FAILED');
  mode = 'ok';
  const third = await store.execute('receive', receipt('c'));
  assert.equal(third.seq, 1);
  assert.equal((await lines(dir)).length, 1);
  const again = await storeAt(dir);
  assert.equal((await again.stock({})).items.length, 1);
  assert.equal((await again.stock({})).items[0].sku, 'c');
});

test('чтение во время записи не показывает неподтверждённое', async () => {
  const dir = await tmp();
  let release;
  const gate = new Promise((r) => { release = r; });
  let started;
  const ready = new Promise((r) => { started = r; });
  const io = {
    ...diskIo,
    appendDurable: async (file, buf) => {
      started();
      await gate;
      return diskIo.appendDurable(file, buf);
    },
  };
  const store = await openStore(dir, { clock: () => 1_700_000_000_000, io });
  const pending = store.execute('receive', receipt());
  await ready;
  assert.deepEqual((await store.stock({})).items, []);
  release();
  await pending;
  assert.equal((await store.stock({})).items[0].onHand, 10);
});

test('ключ идемпотентности: повтор возвращает событие, другое тело — IDEMPOTENCY_MISMATCH', async () => {
  const dir = await tmp();
  const store = await storeAt(dir);
  const first = await store.execute('receive', receipt(), { key: 'k1' });
  assert.equal(first.replayed, false);
  const again = await store.execute('receive', receipt(), { key: 'k1' });
  assert.equal(again.replayed, true);
  assert.deepEqual({ ...again, replayed: false }, first);
  assert.equal((await lines(dir)).length, 1);

  // Порядок ключей JSON не важен.
  const reordered = await store.execute('receive', {
    lines: [{ unitCost: 100, qty: 10, lot: 'L1', sku: 'a' }], warehouse: 'main',
  }, { key: 'k1' });
  assert.equal(reordered.replayed, true);

  const mismatch = await store.execute('receive', receipt('b'), { key: 'k1' }).catch((e) => e);
  assert.equal(mismatch.code, 'IDEMPOTENCY_MISMATCH');
  assert.equal(mismatch.status, 409);
  assert.equal((await lines(dir)).length, 1);
});

test('ключ: повтор после перезапуска, отклонённая команда ключ не занимает', async () => {
  const dir = await tmp();
  const store = await storeAt(dir);
  await store.execute('receive', receipt(), { key: 'k1' });
  const failKey = await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'zzz', qty: 1 }] }, { key: 'k2' })
    .catch((e) => e);
  assert.equal(failKey.code, 'INSUFFICIENT_STOCK');

  const again = await storeAt(dir);
  const replay = await again.execute('receive', receipt(), { key: 'k1' });
  assert.equal(replay.replayed, true);
  assert.equal((await read(dir)).split('\n').filter(Boolean).length, 1);
  // Ключ k2 свободен: та же команда теперь проходит, когда товар есть.
  await again.execute('receive', receipt('zzz', 5));
  const now = await again.execute('reserve', { orderId: 'o1', lines: [{ sku: 'zzz', qty: 1 }] }, { key: 'k2' });
  assert.equal(now.replayed, false);
});

test('ключ: повтор проходит даже если сейчас команда была бы отклонена', async () => {
  const dir = await tmp();
  const store = await storeAt(dir);
  await store.execute('receive', receipt(), { key: 'k1' });
  await store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 10 }] }, { key: 'k2' });
  // Товара нет — но повтор с k1 всё равно возвращает исходное событие.
  const replay = await store.execute('receive', receipt(), { key: 'k1' });
  assert.equal(replay.replayed, true);
  assert.equal(replay.seq, 1);
});

test('одновременные команды выполняются по одной: два резерва на последний товар', async () => {
  const dir = await tmp();
  const store = await storeAt(dir);
  await store.execute('receive', receipt('a', 1, 100));
  const results = await Promise.allSettled([
    store.execute('reserve', { orderId: 'o1', lines: [{ sku: 'a', qty: 1 }] }),
    store.execute('reserve', { orderId: 'o2', lines: [{ sku: 'a', qty: 1 }] }),
    store.execute('reserve', { orderId: 'o3', lines: [{ sku: 'a', qty: 1 }] }),
  ]);
  const ok = results.filter((r) => r.status === 'fulfilled');
  const failed = results.filter((r) => r.status === 'rejected');
  assert.equal(ok.length, 1);
  assert.equal(failed.length, 2);
  assert.ok(failed.every((r) => r.reason.code === 'INSUFFICIENT_STOCK'));
  const list = (await lines(dir)).map((l) => JSON.parse(l));
  assert.deepEqual(list.map((r) => r.seq), [1, 2]);
});

test('одновременные запросы с одним ключом: одно событие, один повтор', async () => {
  const dir = await tmp();
  const store = await storeAt(dir);
  const [x, y] = await Promise.all([
    store.execute('receive', receipt(), { key: 'same' }),
    store.execute('receive', receipt(), { key: 'same' }),
  ]);
  assert.equal(x.seq, y.seq);
  assert.equal([x.replayed, y.replayed].filter(Boolean).length, 1);
  assert.equal((await lines(dir)).length, 1);
});

test('одновременные команды: seq без пропусков и цепочка цела', async () => {
  const dir = await tmp();
  const store = await storeAt(dir);
  await Promise.all(Array.from({ length: 8 }, (_, i) => store.execute('receive', {
    warehouse: 'main', lines: [{ sku: `s${i}`, lot: 'L1', qty: 1, unitCost: 10 }],
  })));
  const list = (await lines(dir)).map((l) => JSON.parse(l));
  assert.deepEqual(list.map((r) => r.seq).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
  for (let i = 1; i < list.length; i += 1) assert.equal(list[i].prev, list[i - 1].hash);
  const again = await storeAt(dir);
  assert.equal((await again.stock({})).items.length, 8);
});

test('parseRecord проверяет запись и поднимает JOURNAL_CORRUPT', async () => {
  const dir = await tmp();
  const store = await storeAt(dir);
  await store.execute('receive', receipt());
  const rec = JSON.parse((await lines(dir))[0]);
  assert.equal(parseRecord(recordLine(rec).trim(), 1, ZERO_HASH).hash, rec.hash);
  for (const bad of [{ ...rec, seq: 2 }, { ...rec, prev: 'x'.repeat(64) }, { ...rec, v: 3 }, { ...rec, at: 'x' }]) {
    let err;
    try {
      parseRecord(JSON.stringify(bad), 1, ZERO_HASH);
    } catch (e) {
      err = e;
    }
    assert.ok(err, `ожидалась ошибка для ${JSON.stringify(bad)}`);
    assert.equal(err.code, 'JOURNAL_CORRUPT');
    assert.deepEqual(err.details, { seq: 1 });
  }
});
