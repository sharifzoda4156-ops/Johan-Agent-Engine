import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';

const set = (at, input) => ({ op: 'set', at, input });

test('structural edits preserve literal text, shift names, and respect sheet scope', () => {
  const book = createBook();
  book.apply([
    { op: 'addSheet', name: "Мой лист'!" },
    set("'Мой лист''!'!A5", '6'),
    set('Sheet1!B3', `="A5"&'Мой лист''!'!A5&A5`),
    { op: 'defineName', name: 'α', ref: 'Sheet1!B4:A2' },
  ]);
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 3 });
  assert.equal(book.get('Sheet1!B4').input, `="A5"&'Мой лист''!'!A5&A6`);
  assert.deepEqual(book.names(), [{ name: 'α', ref: 'Sheet1!$A$2:$B$5' }]);
  book.apply({ op: 'deleteCols', sheet: 'Sheet1', at: 'A' });
  assert.equal(book.get('Sheet1!A4').input, `="A5"&'Мой лист''!'!A5&#REF!`);
  assert.deepEqual(book.names(), [{ name: 'α', ref: 'Sheet1!$A$2:$A$5' }]);
});

test('overlapping copies read the original cells and moves preserve cross-sheet targets', () => {
  const book = createBook();
  book.apply([{ op: 'addSheet', name: 'Other' }, set('Sheet1!A1', '7'),
    set('Sheet1!B1', '=A1+$A$1'), set('Sheet1!C1', '9'), set('Other!A1', '=Sheet1!B1')]);
  book.apply({ op: 'copy', from: 'Sheet1!A1:B1', to: 'Sheet1!B1' });
  assert.equal(book.get('Sheet1!C1').input, '=B1+$A$1');
  book.apply({ op: 'move', from: 'Sheet1!C1', to: 'Other!A2' });
  assert.equal(book.get('Other!A2').input, '=Sheet1!B1+Sheet1!$A$1');
  assert.equal(book.display('Other!A2'), '14');
  assert.equal(book.display('Other!A1'), '7');
});

test('batches are atomic and stop propagation when a value stabilizes', () => {
  const calls = [];
  const book = createBook({ onEvaluate: (sheet, at) => calls.push(at) });
  book.apply([set('Sheet1!A1', '3'), set('Sheet1!B1', '=A1*0'), set('Sheet1!C1', '=B1+1')]);
  calls.length = 0;
  const rev = book.rev;
  assert.throws(() => book.apply([set('Sheet1!A1', '9'), set('Sheet1!D1', '=0+')]), { code: 'BAD_FORMULA' });
  assert.equal(book.rev, rev);
  assert.deepEqual(calls, []);
  book.apply([set('Sheet1!A1', '4'), set('Sheet1!A1', '5')]);
  assert.deepEqual(calls, ['B1']);
  calls.length = 0;
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1 });
  assert.deepEqual(calls, []);
  assert.equal(book.display('Sheet1!C2'), '1');
});

test('cycles include lazy dependencies and do not mark downstream cells as participants', () => {
  const calls = [];
  const book = createBook({ onEvaluate: (sheet, at) => calls.push(at) });
  book.apply([set('Sheet1!A1', '=IF(FALSE,B1,3)'), set('Sheet1!B1', '=IFERROR(A1,4)'),
    set('Sheet1!C1', '=IFERROR(A1,88)')]);
  assert.deepEqual(calls, ['C1']);
  assert.equal(book.display('Sheet1!A1'), '#CYCLE!');
  assert.equal(book.display('Sheet1!C1'), '88');
  calls.length = 0;
  book.apply(set('Sheet1!B1', '2'));
  assert.deepEqual(calls, ['A1', 'C1']);
  assert.equal(book.display('Sheet1!C1'), '3');
});

test('deep chains and large sparse rectangles use populated addresses', () => {
  const book = createBook();
  book.apply(Array.from({ length: 50001 }, (_, i) =>
    set('Sheet1!A' + (i + 1), i === 0 ? '1' : '=A' + i + '+1')));
  assert.equal(book.display('Sheet1!A50001'), '50001');
  const sparse = createBook();
  sparse.apply([{ op: 'addSheet', name: 'Data' }, set('Data!ZZ100000', '2'),
    ...Array.from({ length: 1000 }, (_, i) => set('Sheet1!A' + (i + 1), '=SUM(Data!A1:ZZ100000)'))]);
  assert.equal(sparse.display('Sheet1!A1000'), '2');
});

test('only affected formulas recalculate when ranges resize or a missing sheet appears', () => {
  const calls = [];
  const book = createBook({ onEvaluate: (sheet, at) => calls.push(at) });
  book.apply([{ op: 'addSheet', name: 'Data' },
    { op: 'defineName', name: 'WINDOW', ref: 'Data!A1:A3' },
    set('Data!A1', '2'), set('Sheet1!B1', '=SUM(WINDOW)'), set('Sheet1!B2', '=Data!A1'),
    set('Sheet1!B3', '=NewData!A1'), set('Sheet1!B4', '=Missing!A1')]);
  calls.length = 0;
  book.apply({ op: 'insertRows', sheet: 'Data', at: 2 });
  assert.deepEqual(calls, ['B1']);
  calls.length = 0;
  book.apply({ op: 'renameSheet', sheet: 'Data', name: 'NewData' });
  assert.deepEqual(calls, ['B3']);
  assert.equal(book.display('Sheet1!B3'), '2');
  calls.length = 0;
  book.apply({ op: 'addSheet', name: 'Missing' });
  assert.deepEqual(calls, ['B4']);
  assert.equal(book.display('Sheet1!B4'), '0');
});

test('batch failures report the first failing operation and preserve the original state', () => {
  const book = createBook();
  assert.throws(() => book.apply([set('Absent!A1', '1'), set('Sheet1!A1', '=1+')]), { code: 'NO_SHEET' });
  assert.throws(() => book.apply([set('Sheet1!A1', '1'), { op: 'removeName', name: 'Absent' }]), { code: 'NO_NAME' });
  assert.equal(book.rev, 0);
  assert.deepEqual(book.cells('Sheet1'), []);
});
