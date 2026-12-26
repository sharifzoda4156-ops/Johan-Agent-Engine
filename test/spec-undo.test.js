import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';
import { set } from './spec-helpers.js';

test('undo отменяет пачку целиком, redo возвращает её целиком', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '1'),
    set('Sheet1', 'A2', '2'),
    set('Sheet1', 'A3', '=A1+A2'),
  ]);
  assert.equal(b.display('Sheet1!A3'), '3');
  const u = b.undo();
  assert.equal(u.rev, 2);
  assert.equal(b.get('Sheet1!A1').type, 'empty');
  assert.equal(b.get('Sheet1!A2').type, 'empty');
  assert.equal(b.get('Sheet1!A3').type, 'empty');
  const r = b.redo();
  assert.equal(r.rev, 3);
  assert.equal(b.display('Sheet1!A3'), '3');
});

test('undo до самого начала книги и redo всех шагов', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  b.apply({ op: 'addSheet', name: 'Second', index: 0 });
  b.apply(set('Second', 'A1', '2'));
  b.apply({ op: 'defineName', name: 'X', ref: 'Sheet1!A1' });
  assert.deepEqual(b.sheets(), ['Second', 'Sheet1']);
  assert.equal(b.names().length, 1);

  for (let i = 0; i < 4; i++) b.undo();
  assert.deepEqual(b.sheets(), ['Sheet1']);
  assert.deepEqual(b.names(), []);
  assert.equal(b.get('Sheet1!A1').type, 'empty');
  assert.throws(() => b.undo(), (e) => e.code === 'NOTHING_TO_UNDO');

  for (let i = 0; i < 4; i++) b.redo();
  assert.deepEqual(b.sheets(), ['Second', 'Sheet1']);
  assert.equal(b.get('Second!A1').value, '2');
  assert.deepEqual(b.names(), [{ name: 'X', ref: 'Sheet1!$A$1' }]);
  assert.throws(() => b.redo(), (e) => e.code === 'NOTHING_TO_REDO');
});

test('удалили строку и отменили: возвращается всё, и вторая отмена работает (жалоба 3)', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  b.apply([set('Sheet1', 'A2', '2'), set('Sheet1', 'A3', '=A1+A2')]);
  assert.equal(b.display('Sheet1!A3'), '3');
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 });
  assert.equal(b.display('Sheet1!A2'), '#REF!');
  b.undo();
  assert.equal(b.get('Sheet1!A1').value, '1');
  assert.equal(b.get('Sheet1!A2').value, '2');
  assert.equal(b.get('Sheet1!A3').input, '=A1+A2');
  assert.equal(b.display('Sheet1!A3'), '3');
  b.undo();
  assert.equal(b.get('Sheet1!A1').value, '1');
  assert.equal(b.get('Sheet1!A2').type, 'empty');
  assert.equal(b.get('Sheet1!A3').type, 'empty');
  b.undo();
  assert.equal(b.get('Sheet1!A1').type, 'empty');
  assert.throws(() => b.undo(), (e) => e.code === 'NOTHING_TO_UNDO');
});

test('новый apply очищает повтор', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  b.apply(set('Sheet1', 'A1', '2'));
  b.undo();
  assert.equal(b.get('Sheet1!A1').value, '1');
  b.apply(set('Sheet1', 'A1', '3'));
  assert.equal(b.get('Sheet1!A1').value, '3');
  assert.throws(() => b.redo(), (e) => e.code === 'NOTHING_TO_REDO');
});

test('undo восстанавливает порядок листов при addSheet/renameSheet/defineName', () => {
  const b = createBook();
  b.apply({ op: 'addSheet', name: 'A', index: 0 });
  b.apply({ op: 'addSheet', name: 'B', index: 2 });
  b.apply({ op: 'renameSheet', sheet: 'A', name: 'AA' });
  b.apply({ op: 'defineName', name: 'X', ref: 'Sheet1!A1' });
  assert.deepEqual(b.sheets(), ['AA', 'Sheet1', 'B']);
  b.undo();
  assert.deepEqual(b.sheets(), ['AA', 'Sheet1', 'B']);
  assert.deepEqual(b.names(), []);
  b.undo();
  assert.deepEqual(b.sheets(), ['A', 'Sheet1', 'B']);
  b.undo();
  assert.deepEqual(b.sheets(), ['A', 'Sheet1']);
  b.undo();
  assert.deepEqual(b.sheets(), ['Sheet1']);
});

test('undo removeSheet возвращает лист, его ячейки, порядок, имена и формулы', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Second', index: 0 },
    set('Second', 'A1', '4'),
    set('Sheet1', 'A1', '=Second!A1*2'),
    { op: 'defineName', name: 'X', ref: 'Second!A1' },
  ]);
  assert.equal(b.display('Sheet1!A1'), '8');
  b.apply({ op: 'removeSheet', sheet: 'Second' });
  assert.equal(b.display('Sheet1!A1'), '#REF!');
  assert.deepEqual(b.names(), [{ name: 'X', ref: '#REF!' }]);
  b.undo();
  assert.deepEqual(b.sheets(), ['Second', 'Sheet1']);
  assert.equal(b.get('Second!A1').value, '4');
  assert.equal(b.get('Sheet1!A1').input, '=Second!A1*2');
  assert.equal(b.display('Sheet1!A1'), '8');
  assert.deepEqual(b.names(), [{ name: 'X', ref: 'Second!$A$1' }]);
  b.redo();
  assert.deepEqual(b.sheets(), ['Sheet1']);
  assert.equal(b.display('Sheet1!A1'), '#REF!');
});

test('undo renameSheet возвращает старое имя в формулах и листах', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Old' },
    set('Old', 'A1', '5'),
    set('Sheet1', 'A1', '=Old!A1'),
  ]);
  b.apply({ op: 'renameSheet', sheet: 'Old', name: 'Мой лист' });
  assert.equal(b.get('Sheet1!A1').input, "='Мой лист'!A1");
  b.undo();
  assert.equal(b.get('Sheet1!A1').input, '=Old!A1');
  assert.deepEqual(b.sheets(), ['Sheet1', 'Old']);
  assert.equal(b.display('Sheet1!A1'), '5');
  b.redo();
  assert.equal(b.get('Sheet1!A1').input, "='Мой лист'!A1");
});

test('undo copy и undo move возвращают ячейки и формулы', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '2')]);
  b.apply({ op: 'copy', from: 'Sheet1!A1', to: 'Sheet1!B1' });
  assert.equal(b.get('Sheet1!B1').value, '1');
  b.undo();
  assert.equal(b.get('Sheet1!B1').value, '2');

  const c = createBook();
  c.apply([
    { op: 'addSheet', name: 'Second' },
    set('Sheet1', 'A1', '5'),
    set('Sheet1', 'C1', '=A1'),
  ]);
  c.apply({ op: 'move', from: 'Sheet1!A1', to: 'Second!A1' });
  assert.equal(c.get('Sheet1!C1').input, '=Second!A1');
  assert.equal(c.get('Sheet1!A1').type, 'empty');
  c.undo();
  assert.equal(c.get('Sheet1!A1').value, '5');
  assert.equal(c.get('Second!A1').type, 'empty');
  assert.equal(c.get('Sheet1!C1').input, '=A1');
  assert.equal(c.display('Sheet1!C1'), '5');
});

test('undo defineName восстанавливает переопределение и удаление имени', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '1'),
    set('Sheet1', 'A2', '2'),
    { op: 'defineName', name: 'X', ref: 'Sheet1!A1' },
    set('Sheet1', 'B1', '=X'),
  ]);
  b.apply({ op: 'defineName', name: 'X', ref: 'Sheet1!A2' });
  assert.equal(b.display('Sheet1!B1'), '2');
  b.undo();
  assert.deepEqual(b.names(), [{ name: 'X', ref: 'Sheet1!$A$1' }]);
  assert.equal(b.display('Sheet1!B1'), '1');
  b.apply({ op: 'removeName', name: 'X' });
  assert.equal(b.display('Sheet1!B1'), '#NAME?');
  b.undo();
  assert.deepEqual(b.names(), [{ name: 'X', ref: 'Sheet1!$A$1' }]);
  assert.equal(b.display('Sheet1!B1'), '1');
});

test('undo и redo возвращают прежние значения после серии правок', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  b.apply(set('Sheet1', 'A1', '2'));
  b.undo();
  assert.equal(b.get('Sheet1!A1').value, '1');
  b.undo();
  assert.equal(b.get('Sheet1!A1').type, 'empty');
  b.redo();
  assert.equal(b.get('Sheet1!A1').value, '1');
});
