import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';

const set = (at, input) => ({ op: 'set', at, input });
const row = (op, at, count = 1) => ({ op, sheet: 'Sheet1', at, count });

test('undo and redo restore complete states and advance revisions', () => {
  const book = createBook();
  book.apply([{ op: 'addSheet', name: 'Data', index: 0 }, set('Data!A1', '3'),
    { op: 'defineName', name: 'VALUE', ref: 'Data!A1' }, set('Sheet1!A1', '=VALUE')]);
  book.apply({ op: 'removeSheet', sheet: 'Data' });
  assert.equal(book.display('Sheet1!A1'), '#REF!');
  assert.deepEqual(book.undo(), { rev: 3 });
  assert.deepEqual(book.sheets(), ['Data', 'Sheet1']);
  assert.deepEqual(book.names(), [{ name: 'VALUE', ref: 'Data!$A$1' }]);
  assert.equal(book.display('Sheet1!A1'), '3');
  assert.deepEqual(book.undo(), { rev: 4 });
  assert.deepEqual(book.sheets(), ['Sheet1']);
  assert.throws(() => book.undo(), { code: 'NOTHING_TO_UNDO' });
  assert.deepEqual(book.redo(), { rev: 5 });
  assert.equal(book.display('Sheet1!A1'), '3');
  book.apply(set('Data!A1', '4'));
  assert.throws(() => book.redo(), { code: 'NOTHING_TO_REDO' });
});

test('stale addresses and formulas follow edits, and stale delete intervals expand', () => {
  const book = createBook();
  book.apply([set('Sheet1!A1', '3'), set('Sheet1!A2', '4'), set('Sheet1!A3', '5')]);
  book.apply(row('insertRows', 2, 2));
  assert.deepEqual(book.apply(set('Sheet1!B3', '=A2+A3'), { base: 1 }), {
    rev: 3, ops: [set('Sheet1!B5', '=A4+A5')],
  });
  assert.equal(book.display('Sheet1!B5'), '9');
  assert.deepEqual(book.apply(row('deleteRows', 1, 2), { base: 1 }).ops, [row('deleteRows', 1, 4)]);
  assert.equal(book.get('Sheet1!B1').input, '=#REF!+A1');
  assert.throws(() => book.apply(set('Sheet1!A2', '0'), { base: 1 }), { code: 'CONFLICT' });
  assert.throws(() => book.apply([row('insertRows', 1), set('Sheet1!A1', '0')], { base: 1 }),
    { code: 'STALE_BASE' });
  assert.throws(() => book.apply(set('Sheet1!A1', '1'), { base: -1 }), { code: 'BAD_BASE' });
});

test('stale operations cross moves, renames and inverse actions', () => {
  const book = createBook();
  book.apply([{ op: 'addSheet', name: 'Data' }, set('Sheet1!A1', '2'), set('Sheet1!B1', '6')]);
  book.apply({ op: 'move', from: 'Sheet1!A1', to: 'Data!B2' });
  book.apply({ op: 'renameSheet', sheet: 'Data', name: 'Results' });
  assert.deepEqual(book.apply(set('Sheet1!A1', '=B1'), { base: 1 }).ops,
    [set('Results!B2', '=Sheet1!B1')]);
  book.undo();
  book.undo();
  book.undo();
  assert.deepEqual(book.apply(set('Results!B2', '9'), { base: 3 }).ops, [set('Sheet1!A1', '9')]);
});

test('redo reevaluates copied formulas whose canonical text matches the old destination', () => {
  const calls = [];
  const book = createBook({ onEvaluate: (sheet, at) => calls.push(at) });
  book.apply([set('Sheet1!A1', '=1'), set('Sheet1!B1', '=1')]);
  book.apply({ op: 'copy', from: 'Sheet1!A1', to: 'Sheet1!B1' });
  assert.deepEqual(calls, ['A1', 'B1', 'B1']);
  book.undo();
  calls.length = 0;
  book.redo();
  assert.deepEqual(calls, ['B1']);
});
