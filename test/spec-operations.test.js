import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';
import { set } from './spec-helpers.js';

const code = (expected) => (e) => e.code === expected;

test('неизвестная операция, пустая пачка, негодные и лишние поля — VALIDATION', () => {
  const b = createBook();
  assert.throws(() => b.apply({ op: 'nope' }), code('VALIDATION'));
  assert.throws(() => b.apply([]), code('VALIDATION'));
  assert.throws(() => b.apply(null), code('VALIDATION'));
  assert.throws(() => b.apply({ op: 'set', at: 'Sheet1!A1', input: '1', extra: true }), code('VALIDATION'));
  assert.throws(() => b.apply({ op: 'set', at: 'Sheet1!A1' }), code('VALIDATION'));
  assert.throws(() => b.apply({ op: 'set', at: 'Sheet1!A1', input: 5 }), code('VALIDATION'));
  assert.throws(() => b.apply({ op: 'insertRows', sheet: 'Sheet1' }), code('VALIDATION'));
  assert.throws(() => b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 0 }), code('VALIDATION'));
  assert.throws(() => b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: -1 }), code('VALIDATION'));
  assert.throws(() => b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1.5 }), code('VALIDATION'));
  assert.throws(() => b.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'AAA' }), code('VALIDATION'));
  assert.throws(() => b.apply({ op: 'addSheet' }), code('VALIDATION'));
  assert.throws(() => b.apply({ op: 'copy', from: 'Sheet1!A1' }), code('VALIDATION'));
  assert.throws(() => b.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!A2:B2' }), code('VALIDATION'));
});

test('адреса операций всегда с листом и без $', () => {
  const b = createBook();
  assert.throws(() => b.apply({ op: 'set', at: 'A1', input: '1' }), code('VALIDATION'));
  assert.throws(() => b.apply({ op: 'set', at: 'Sheet1!$A$1', input: '1' }), code('VALIDATION'));
  assert.throws(() => b.apply({ op: 'defineName', name: 'X', ref: 'A1' }), code('VALIDATION'));
  assert.throws(() => b.apply({ op: 'defineName', name: 'X', ref: 'Sheet1!$A$1' }), code('VALIDATION'));
  assert.throws(() => b.apply({ op: 'copy', from: 'Sheet1!$A$1', to: 'Sheet1!B1' }), code('VALIDATION'));
  assert.throws(() => b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 100001 }), code('VALIDATION'));
});

test('NO_SHEET для операций с несуществующим листом', () => {
  const b = createBook();
  assert.throws(() => b.apply(set('Нет', 'A1', '1')), code('NO_SHEET'));
  assert.throws(() => b.apply({ op: 'insertRows', sheet: 'Нет', at: 1 }), code('NO_SHEET'));
  assert.throws(() => b.apply({ op: 'renameSheet', sheet: 'Нет', name: 'X' }), code('NO_SHEET'));
  assert.throws(() => b.apply({ op: 'removeSheet', sheet: 'Нет' }), code('NO_SHEET'));
  assert.throws(() => b.apply({ op: 'copy', from: 'Нет!A1', to: 'Sheet1!A1' }), code('NO_SHEET'));
  assert.throws(() => b.apply({ op: 'move', from: 'Sheet1!A1', to: 'Нет!A1' }), code('NO_SHEET'));
});

test('SHEET_EXISTS, LAST_SHEET, NO_NAME', () => {
  const b = createBook();
  assert.throws(() => b.apply({ op: 'addSheet', name: 'Sheet1' }), code('SHEET_EXISTS'));
  b.apply({ op: 'addSheet', name: 'Second' });
  assert.throws(() => b.apply({ op: 'renameSheet', sheet: 'Second', name: 'Sheet1' }), code('SHEET_EXISTS'));
  assert.throws(() => b.apply({ op: 'removeName', name: 'Нет' }), code('NO_NAME'));
  b.apply({ op: 'removeSheet', sheet: 'Second' });
  assert.throws(() => b.apply({ op: 'removeSheet', sheet: 'Sheet1' }), code('LAST_SHEET'));
});

test('addSheet: index с 0, без него или больше числа листов — в конец', () => {
  const b = createBook();
  b.apply({ op: 'addSheet', name: 'A', index: 1 });
  assert.deepEqual(b.sheets(), ['Sheet1', 'A']);
  b.apply({ op: 'addSheet', name: 'B', index: 0 });
  assert.deepEqual(b.sheets(), ['B', 'Sheet1', 'A']);
  b.apply({ op: 'addSheet', name: 'C', index: 2 });
  assert.deepEqual(b.sheets(), ['B', 'Sheet1', 'C', 'A']);
  b.apply({ op: 'addSheet', name: 'D', index: 99 });
  assert.deepEqual(b.sheets(), ['B', 'Sheet1', 'C', 'A', 'D']);
  b.apply({ op: 'addSheet', name: 'E' });
  assert.deepEqual(b.sheets(), ['B', 'Sheet1', 'C', 'A', 'D', 'E']);
  assert.throws(() => b.apply({ op: 'addSheet', name: 'F', index: -1 }), code('VALIDATION'));
  assert.throws(() => b.apply({ op: 'addSheet', name: 'F', index: 1.5 }), code('VALIDATION'));
});

test('defineName переопределяет существующее имя, removeName удаляет', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '1'),
    set('Sheet1', 'A2', '2'),
    { op: 'defineName', name: 'X', ref: 'Sheet1!A1' },
  ]);
  b.apply(set('Sheet1', 'B1', '=X'));
  assert.equal(b.display('Sheet1!B1'), '1');
  b.apply({ op: 'defineName', name: 'X', ref: 'Sheet1!A2' });
  assert.deepEqual(b.names(), [{ name: 'X', ref: 'Sheet1!$A$2' }]);
  assert.equal(b.display('Sheet1!B1'), '2');
  b.apply({ op: 'removeName', name: 'X' });
  assert.deepEqual(b.names(), []);
  assert.equal(b.display('Sheet1!B1'), '#NAME?');
});

test('count по умолчанию равен 1 для вставки и удаления', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A2', '5')]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1 });
  assert.equal(b.display('Sheet1!A3'), '5');
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2 });
  assert.equal(b.display('Sheet1!A2'), '5');

  const c = createBook();
  c.apply([set('Sheet1', 'B1', '7')]);
  c.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'B' });
  assert.equal(c.display('Sheet1!C1'), '7');
  c.apply({ op: 'deleteCols', sheet: 'Sheet1', at: 'B' });
  assert.equal(c.display('Sheet1!B1'), '7');
});

test('пачка применяется целиком или никак', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  const rev = b.rev;
  assert.throws(
    () => b.apply([
      set('Sheet1', 'A1', '9'),
      { op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 },
      { op: 'set', at: 'Sheet1!BAD', input: '1' },
    ]),
    code('VALIDATION'),
  );
  assert.equal(b.rev, rev);
  assert.equal(b.get('Sheet1!A1').value, '1');
  assert.equal(b.sheets().length, 1);
  b.undo();
  assert.equal(b.get('Sheet1!A1').type, 'empty');
});

test('неудачный apply не портит отмену и повтор', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  b.apply(set('Sheet1', 'A1', '2'));
  b.undo();
  assert.throws(() => b.apply([set('Sheet1', 'A1', '9'), { op: 'nope' }]), code('VALIDATION'));
  b.redo();
  assert.equal(b.get('Sheet1!A1').value, '2');
  b.undo();
  b.undo();
  assert.equal(b.get('Sheet1!A1').type, 'empty');
});

test('операции идут по порядку и каждая видит результат предыдущих', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Second' },
    set('Second', 'A1', '3'),
    set('Sheet1', 'A1', '=Second!A1*2'),
    { op: 'insertRows', sheet: 'Second', at: 1, count: 1 },
    set('Second', 'A2', '4'),
  ]);
  assert.equal(b.display('Sheet1!A1'), '8');
});

test('ответ apply содержит канонические адреса операций', () => {
  const b = createBook();
  const r = b.apply([
    set('Sheet1', 'B2', '= sum( a1 : a2 ) '),
    { op: 'insertRows', sheet: 'Sheet1', at: 1 },
    { op: 'defineName', name: 'N', ref: 'Sheet1!B3' },
  ]);
  assert.deepEqual(r.ops, [
    { op: 'set', at: 'Sheet1!B2', input: '=SUM(A1:A2)' },
    { op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 },
    { op: 'defineName', name: 'N', ref: 'Sheet1!B3' },
  ]);
  assert.equal(b.get('Sheet1!B3').input, '=SUM(A2:A3)');
});
