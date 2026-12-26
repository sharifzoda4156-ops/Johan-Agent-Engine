// Правки с устаревшей ревизии.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';

const set = (at, input) => ({ op: 'set', at: at.includes('!') ? at : `Sheet1!${at}`, input });

function setup() {
  const book = createBook();
  book.apply([set('A1', '1'), set('A2', '2'), set('A3', '3')]);
  return book;
}

test('правка попадает в ту же ячейку после вставки, формула переписывается', () => {
  const book = setup();
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 2, count: 2 });
  const { ops } = book.apply(set('A2', '=A3+SUM(A1:A2)'), { base: 1 });
  assert.deepEqual(ops, [set('A4', '=A5+SUM(A1:A4)')]);
});

test('вставка и удаление как диапазоны строк', () => {
  const book = setup();
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 3, count: 5 });
  assert.deepEqual(book.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 2 }, { base: 1 }).ops,
    [{ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 7 }]);
  assert.throws(() => book.apply(set('A2', 'x'), { base: 1 }), { code: 'CONFLICT' });
  assert.throws(() => book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 2 }, { base: 1 }), { code: 'CONFLICT' });
});

test('переименование, удаление листа, перенос', () => {
  const book = setup();
  book.apply({ op: 'addSheet', name: 'T' });
  book.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'Новый' });
  book.apply({ op: 'move', from: 'Новый!A1', to: 'T!C3' });
  assert.deepEqual(book.apply(set('A1', '=A1'), { base: 1 }).ops, [{ op: 'set', at: 'T!C3', input: '=C3' }]);
  assert.deepEqual(book.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'A' }, { base: 1 }).ops,
    [{ op: 'insertCols', sheet: 'Новый', at: 'A', count: 1 }]);
  book.apply({ op: 'removeSheet', sheet: 'T' });
  assert.throws(() => book.apply(set('A1', '1'), { base: 1 }), { code: 'CONFLICT' });
});

test('отмена и повтор тоже правки', () => {
  const book = setup();
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1 });
  book.undo(); // 3
  assert.equal(book.apply(set('A2', 'x'), { base: 2 }).ops[0].at, 'Sheet1!A1');
  book.undo();
  book.redo();
  book.undo();
  assert.equal(book.apply(set('A1', 'y'), { base: 1 }).ops[0].at, 'Sheet1!A1');
  book.apply({ op: 'addSheet', name: 'N' });
  const seen = book.rev;
  book.undo();
  assert.throws(() => book.apply(set('N!A1', '1'), { base: seen }), { code: 'CONFLICT' });
});

test('ошибки base', () => {
  const book = setup();
  for (const base of [-1, 2, 0.5, '1', null]) assert.throws(() => book.apply(set('A1', '1'), { base }), { code: 'BAD_BASE' }, String(base));
  assert.throws(() => book.apply([set('A1', '1'), { op: 'addSheet', name: 'x' }], { base: 0 }), { code: 'STALE_BASE' });
  assert.equal(book.apply([set('A1', '1'), set('A2', '1')], { base: 0 }).rev, 2);
});
