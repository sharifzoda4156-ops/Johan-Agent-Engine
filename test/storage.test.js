// Файл версии 2, перенос версии 1, атомарная запись.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBook, openBook } from '../src/book.js';

const set = (at, input) => ({ op: 'set', at: `Sheet1!${at}`, input });
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gb-'));
const read = (file) => fs.readFileSync(file, 'utf8');

test('после открытия всё как до закрытия; пересохранение даёт те же байты', () => {
  const dir = folder();
  const file = path.join(dir, 'b.json');
  const book = createBook();
  book.apply([set('A1', '1'), set('A2', '=A1+1'), set('A3', '=A3'), set('B1', '"ё"')]);
  book.apply([{ op: 'addSheet', name: 'Я', index: 0 }]);
  book.apply({ op: 'defineName', name: '__proto__', ref: "Sheet1!A1:A2" });
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1 });
  book.apply(set('C1', '5'));
  book.undo();
  book.save(file);
  assert.deepEqual(fs.readdirSync(dir), ['b.json']);
  assert.ok(read(file).startsWith('{"history":{"done":[{'));

  let evaluated = 0;
  const again = openBook(file, { onEvaluate: () => evaluated++ });
  assert.equal(evaluated, 0);
  assert.equal(again.rev, book.rev);
  assert.deepEqual(again.sheets(), ['Я', 'Sheet1']);
  assert.deepEqual(again.names(), [{ name: '__proto__', ref: 'Sheet1!$A$2:$A$3' }]);
  const copy = path.join(dir, 'c.json');
  again.save(copy);
  assert.equal(read(copy), read(file));

  again.redo();
  assert.equal(again.display('Sheet1!C1'), '5');
  assert.equal(again.apply(set('A1', '7'), { base: 1 }).ops[0].at, 'Sheet1!A2');
  assert.equal(again.display('Sheet1!A3'), '8');
  assert.equal(again.display('Sheet1!A4'), '#CYCLE!');
  while (again.rev < 30) {
    try {
      again.undo();
    } catch (e) {
      assert.equal(e.code, 'NOTHING_TO_UNDO');
      break;
    }
  }
  assert.deepEqual([again.sheets(), again.cells('Sheet1'), again.names()], [['Sheet1'], [], []]);
});

test('сбой записи не портит прежний файл', (t) => {
  const dir = folder();
  const file = path.join(dir, 'b.json');
  const book = createBook();
  book.save(file);
  const before = read(file);
  book.apply(set('A1', '1'));
  for (const method of ['writeFileSync', 'fsyncSync', 'renameSync']) {
    const mock = t.mock.method(fs, method, () => {
      throw new Error('сбой');
    });
    assert.throws(() => book.save(file), /сбой/);
    mock.mock.restore();
    assert.equal(read(file), before);
    assert.deepEqual(fs.readdirSync(dir), ['b.json']);
  }
});

test('версия 1 открывается с сохранением типов и пишется версией 2', () => {
  const file = path.join(folder(), 'old.json');
  const old = JSON.stringify({
    version: 1,
    sheets: [{
      name: 'Sheet1',
      cells: {
        A1: '5', A2: 5, A3: true, A4: 'true', A5: "'x", A6: '', A7: 1e-7, A8: 0.1 + 0.2,
        A9: '= sum( a2 )', A10: '=Мой лист!A1', A11: '=ROUND()', B1: '=gone', B2: '=ok*2',
      },
    }],
    names: { gone: 'Нет!A1', ok: 'Sheet1!A2' },
  });
  fs.writeFileSync(file, old);
  const book = openBook(file);
  assert.equal(book.rev, 0);
  assert.equal(read(file), old);
  assert.throws(() => book.undo(), { code: 'NOTHING_TO_UNDO' });
  const values = book.cells('Sheet1').map((c) => [c.at, c.type, c.value]);
  assert.deepEqual(values, [
    ['A1', 'text', '5'], ['B1', 'error', '#REF!'], ['A2', 'number', '5'], ['B2', 'number', '10'], ['A3', 'bool', true],
    ['A4', 'text', 'true'], ['A5', 'text', "'x"], ['A6', 'text', ''], ['A7', 'number', '0.0000001'], ['A8', 'number', '0.3'],
    ['A9', 'number', '5'], ['A10', 'text', '=Мой лист!A1'], ['A11', 'text', '=ROUND()'],
  ]);
  assert.equal(book.get('Sheet1!A9').input, '=SUM(A2)');
  assert.deepEqual(book.names(), [{ name: 'gone', ref: '#REF!' }, { name: 'ok', ref: 'Sheet1!$A$2' }]);
  book.save(file);
  assert.equal(JSON.parse(read(file)).v, 2);
  assert.deepEqual(openBook(file).cells('Sheet1'), book.cells('Sheet1'));
});

test('пример из репозитория открывается', () => {
  const book = openBook(path.join(import.meta.dirname, '../examples/budget.json'));
  assert.equal(book.display('Sheet1!C9'), '2522.8');
  assert.equal(book.display('Sheet1!B10'), '007');
});

test('негодные файлы', () => {
  const file = path.join(folder(), 'x.json');
  const sheet = (cells) => [{ name: 'S', cells }];
  const v2 = (cells) => ({ v: 2, rev: 0, names: {}, history: { done: [], undone: [], log: [] }, sheets: sheet(cells) });
  const bad = [
    '{', 'null', '[]', '{"v":3}', '{"version":2}',
    JSON.stringify({ version: 1, sheets: sheet({ A1: 1e18 }) }),
    JSON.stringify({ version: 1, sheets: sheet({ A1: null }) }),
    JSON.stringify(v2({ A1: { input: '1', type: 'number', value: 1 } })),
    JSON.stringify(v2({ A1: { input: '1', type: 'number', value: '1000000000000000000' } })),
    JSON.stringify(v2({ A1: { input: '=1+', type: 'number', value: '1' } })),
  ];
  for (const text of bad) {
    fs.writeFileSync(file, text);
    assert.throws(() => openBook(file), { code: 'BAD_FILE' }, text);
  }
});
