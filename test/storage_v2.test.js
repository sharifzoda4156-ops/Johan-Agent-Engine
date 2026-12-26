import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBook, openBook } from '../src/book.js';
import { canonicalJson } from '../src/storage.js';

const set = (at, input, sheet = 'Sheet1') => ({ op: 'set', at: `${sheet}!${at}`, input });

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gb-v2-'));
}

test('канонический JSON: сортировка ключей по кодовым точкам Unicode, компактность, UTF-8', () => {
  const s = canonicalJson({ '😀': 1, '\uFF00': 2, b: { z: 'привет', a: true } });
  // \uFF00 (0xFF00) < 😀 (0x1F600) по кодовым точкам Unicode
  assert.equal(s, '{"b":{"a":true,"z":"привет"},"\uFF00":2,"😀":1}');
});

test('версия 2: save/openBook без вычислений, те же байты, продолжение rev/undo/redo/base', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'book.json');

  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Данные', index: 0 },
    set('A1', '10', 'Данные'),
    set('A2', '=A1*3', 'Данные'),
    { op: 'defineName', name: 'X', ref: 'Данные!A1' },
  ]);
  const r1 = b.rev;
  b.apply({ op: 'insertRows', sheet: 'Данные', at: 1, count: 1 });
  b.apply(set('B1', '=X+5', 'Sheet1'));
  b.undo(); // rev=3, в redo лежит set('Sheet1!B1', '=X+5')
  b.save(file);

  // Нет лишних временных файлов рядом
  assert.deepEqual(fs.readdirSync(dir), ['book.json']);

  const bytes1 = fs.readFileSync(file, 'utf8');
  assert.ok(bytes1.endsWith('\n'));
  const parsed = JSON.parse(bytes1);
  assert.equal(parsed.v, 2);
  assert.deepEqual(Object.keys(parsed), ['history', 'names', 'rev', 'sheets', 'v']);
  assert.equal(parsed.rev, 4);

  // Открытие v2 ничего не вычисляет!
  const evals = [];
  const b2 = openBook(file, { onEvaluate: (s, a) => evals.push(`${s}!${a}`) });
  assert.deepEqual(evals, []);
  assert.equal(b2.rev, 4);
  assert.deepEqual(b2.sheets(), ['Данные', 'Sheet1']);
  assert.equal(b2.display('Данные!A3'), '30');

  // Открыть и сохранить -> те же байты!
  const file2 = path.join(dir, 'book2.json');
  b2.save(file2);
  assert.equal(fs.readFileSync(file2, 'utf8'), bytes1);

  // Работают redo, undo до начала и правки со старой ревизии base!
  b2.redo();
  assert.equal(b2.display('Sheet1!B1'), '15');

  const otRes = b2.apply(set('A1', '20', 'Данные'), { base: r1 });
  assert.deepEqual(otRes.ops, [{ op: 'set', at: 'Данные!A2', input: '20' }]);
  assert.equal(b2.display('Данные!A3'), '60');
  assert.equal(b2.display('Sheet1!B1'), '25');

  // Отменяем всё до начала
  while (true) {
    try { b2.undo(); } catch (e) {
      assert.equal(e.code, 'NOTHING_TO_UNDO');
      break;
    }
  }
  assert.deepEqual(b2.sheets(), ['Sheet1']);
  assert.deepEqual(b2.cells('Sheet1'), []);
  assert.deepEqual(b2.names(), []);
});

test('версия 1: миграция examples/budget.json и краевых случаев без изменения исходника', () => {
  const budgetPath = path.resolve(import.meta.dirname, '../examples/budget.json');
  const origBytes = fs.readFileSync(budgetPath, 'utf8');
  const b = openBook(budgetPath);
  assert.equal(b.rev, 0);
  assert.throws(() => b.undo(), { code: 'NOTHING_TO_UNDO' });
  // Исходный файл не изменён
  assert.equal(fs.readFileSync(budgetPath, 'utf8'), origBytes);

  // Точность чисел и сохранение текстового "007"
  assert.equal(b.display('Sheet1!D7'), '0.1');
  assert.equal(b.display('Sheet1!B8'), '2066');
  assert.equal(b.display('Sheet1!C8'), '2120');
  assert.equal(b.display('Sheet1!D8'), '54');
  assert.equal(b.display('Sheet1!C9'), '2522.8');
  assert.equal(b.display('Sheet1!C10'), 'много');
  assert.deepEqual(b.get('Sheet1!B10'), { input: "'007", type: 'text', value: '007' });

  // Краевые случаи v1: текст "5", "true", неверная формула -> текст, имя на несуществующий лист -> #REF!, научное число
  const dir = tmpDir();
  const v1File = path.join(dir, 'v1.json');
  fs.writeFileSync(v1File, JSON.stringify({
    version: 1,
    sheets: [{
      name: 'Sheet1',
      cells: {
        A1: '5',
        A2: 'true',
        A3: "'quoted",
        A4: '',
        A5: '=SUM()', // неверная арность -> становится текстом "=SUM()"
        A6: 1e-7,
        A7: 5e-13,
        A8: '=A6+A7',
      },
    }],
    names: {
      GOOD: 'Sheet1!A6',
      LOST: 'MissingSheet!A1',
    },
  }));

  const m = openBook(v1File);
  assert.deepEqual(m.get('Sheet1!A1'), { input: "'5", type: 'text', value: '5' });
  assert.deepEqual(m.get('Sheet1!A2'), { input: "'true", type: 'text', value: 'true' });
  assert.deepEqual(m.get('Sheet1!A3'), { input: "''quoted", type: 'text', value: "'quoted" });
  assert.deepEqual(m.get('Sheet1!A4'), { input: "'", type: 'text', value: '' });
  assert.deepEqual(m.get('Sheet1!A5'), { input: "'=SUM()", type: 'text', value: '=SUM()' });
  assert.deepEqual(m.get('Sheet1!A6'), { input: '0.0000001', type: 'number', value: '0.0000001' });
  assert.deepEqual(m.get('Sheet1!A7'), { input: '0.000000000001', type: 'number', value: '0.000000000001' });
  assert.equal(m.display('Sheet1!A8'), '0.000000100001');
  assert.deepEqual(m.names(), [
    { name: 'GOOD', ref: 'Sheet1!$A$6' },
    { name: 'LOST', ref: '#REF!' },
  ]);

  // Сохранение пишет версию 2
  const outV2 = path.join(dir, 'v2.json');
  m.save(outV2);
  const saved = JSON.parse(fs.readFileSync(outV2, 'utf8'));
  assert.equal(saved.v, 2);
});

test('BAD_FILE и атомарность save при ошибке', () => {
  const dir = tmpDir();
  assert.throws(() => openBook(path.join(dir, 'missing.json')), { code: 'BAD_FILE' });

  const badCases = [
    '{not json',
    '[]',
    JSON.stringify({ v: 3, rev: 0, sheets: [], names: {}, history: {} }),
    JSON.stringify({ version: 2, sheets: [] }),
    JSON.stringify({ version: 1, sheets: [{ name: 'Sheet1', cells: { A1: 1e18 } }] }),
    JSON.stringify({ version: 1, sheets: [{ name: 'Sheet1', cells: { A1: null } }] }),
    JSON.stringify({
      v: 2,
      rev: 0,
      sheets: [{ name: 'Sheet1', cells: { A1: { input: '=1+', type: 'error', value: '#VALUE!' } } }],
      names: {},
      history: { log: [], undo: [], redo: [] },
    }),
    JSON.stringify({
      v: 2,
      rev: 0,
      sheets: [{ name: 'Sheet1', cells: { A1: { input: '1', type: 'number', value: 1 } } }], // value должен быть строкой
      names: {},
      history: { log: [], undo: [], redo: [] },
    }),
  ];

  badCases.forEach((content, i) => {
    const f = path.join(dir, `bad-${i}.json`);
    fs.writeFileSync(f, content);
    assert.throws(() => openBook(f), { code: 'BAD_FILE' }, `case ${i}`);
  });

  // Попытка сохранить поверх каталога бросает ошибку и не оставляет временных файлов
  const targetDir = path.join(dir, 'as-dir');
  fs.mkdirSync(targetDir);
  const b = createBook();
  assert.throws(() => b.save(targetDir));
  assert.equal(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')).length, 0);
});
