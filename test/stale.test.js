import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';

const set = (at, input) => ({ op: 'set', at, input });

test('base: проверки BAD_BASE, STALE_BASE и пустой пачки', () => {
  const b = createBook();
  assert.throws(() => b.apply(set('Sheet1!A1', '1'), { base: 1 }), { code: 'BAD_BASE' });
  assert.throws(() => b.apply(set('Sheet1!A1', '1'), { base: -1 }), { code: 'BAD_BASE' });
  assert.throws(() => b.apply(set('Sheet1!A1', '1'), { base: 0.5 }), { code: 'BAD_BASE' });
  assert.throws(() => b.apply(set('Sheet1!A1', '1'), { base: '0' }), { code: 'BAD_BASE' });
  assert.throws(() => b.apply(set('Sheet1!A1', '1'), { base: null }), { code: 'BAD_BASE' });
  assert.throws(() => b.apply(set('Sheet1!A1', '1'), { base: undefined }), { code: 'BAD_BASE' });
  b.apply(set('Sheet1!A1', '1'));
  assert.equal(b.rev, 1);
  assert.throws(() => b.apply([], { base: 0 }), { code: 'VALIDATION' });
  assert.throws(() => b.apply([set('Sheet1!A2', '2'), { op: 'insertRows', sheet: 'Sheet1', at: 1 }], { base: 0 }), { code: 'STALE_BASE' });
  assert.throws(() => b.apply([set('Sheet1!A2', '2'), { op: 'deleteRows', sheet: 'Sheet1', at: 1 }], { base: 0 }), { code: 'STALE_BASE' });
  assert.throws(() => b.apply([set('Sheet1!A2', '2'), { op: 'insertCols', sheet: 'Sheet1', at: 'A' }], { base: 0 }), { code: 'STALE_BASE' });
  assert.throws(() => b.apply([set('Sheet1!A2', '2'), { op: 'deleteCols', sheet: 'Sheet1', at: 'A' }], { base: 0 }), { code: 'STALE_BASE' });
  assert.throws(() => b.apply([set('Sheet1!A2', '2'), { op: 'move', from: 'Sheet1!A1', to: 'Sheet1!B1' }], { base: 0 }), { code: 'STALE_BASE' });
  assert.throws(() => b.apply([set('Sheet1!A2', '2'), { op: 'addSheet', name: 'X' }], { base: 0 }), { code: 'STALE_BASE' });
  assert.throws(() => b.apply([set('Sheet1!A2', '2'), { op: 'renameSheet', sheet: 'Sheet1', name: 'X' }], { base: 0 }), { code: 'STALE_BASE' });
  assert.throws(() => b.apply([set('Sheet1!A2', '2'), { op: 'removeSheet', sheet: 'Sheet1' }], { base: 0 }), { code: 'STALE_BASE' });
  // copy не структурная: пачка с copy и set с устаревшей ревизии допустима
  const r = b.apply([{ op: 'copy', from: 'Sheet1!A1', to: 'Sheet1!B1' }, set('Sheet1!C1', '3')], { base: 0 });
  assert.equal(r.rev, 2);
  assert.equal(b.display('Sheet1!B1'), '1');
  assert.equal(b.display('Sheet1!C1'), '3');
  // одиночная структурная операция с устаревшей ревизии допустима
  const r2 = b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1 }, { base: 0 });
  assert.equal(r2.rev, 3);
  assert.equal(b.display('Sheet1!A2'), '1');
});

test('устаревший set: адрес и формула переписываются через вставку и удаление', () => {
  const b = createBook();
  b.apply([set('Sheet1!A1', '1'), set('Sheet1!A2', '2')]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 2 });
  // старый A1 уехал в A3, старый A2 в A4
  const r = b.apply(set('Sheet1!A1', '10'), { base: 1 });
  assert.equal(r.rev, 3);
  assert.equal(r.ops[0].at, 'Sheet1!A3');
  assert.equal(b.display('Sheet1!A3'), '10');
  assert.equal(b.get('Sheet1!A1').type, 'empty');
  const r2 = b.apply(set('Sheet1!A2', '=A1+1'), { base: 1 });
  assert.equal(r2.ops[0].at, 'Sheet1!A4');
  assert.equal(b.get('Sheet1!A4').input, '=A3+1');
  assert.equal(b.display('Sheet1!A4'), '11');

  const c = createBook();
  c.apply([set('Sheet1!A1', '1'), set('Sheet1!A2', '2'), { op: 'defineName', name: 'N', ref: 'Sheet1!A2' }]);
  c.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 });
  assert.throws(() => c.apply(set('Sheet1!A2', '5'), { base: 1 }), { code: 'CONFLICT' });
  // формула со ссылкой на удалённую ячейку — не конфликт, а #REF!
  const r3 = c.apply(set('Sheet1!B1', '=A2+1'), { base: 1 });
  assert.equal(r3.ops[0].at, 'Sheet1!B1');
  assert.equal(c.get('Sheet1!B1').input, '=#REF!+1');
  assert.equal(c.display('Sheet1!B1'), '#REF!');
  assert.throws(() => c.apply({ op: 'defineName', name: 'M', ref: 'Sheet1!A2' }, { base: 1 }), { code: 'CONFLICT' });
});

test('устаревший set: вставка и удаление столбцов', () => {
  const b = createBook();
  b.apply([set('Sheet1!A1', '1'), set('Sheet1!C1', '3')]);
  b.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'B', count: 2 });
  // старый C1 стал E1
  const r = b.apply(set('Sheet1!C1', '=A1'), { base: 1 });
  assert.equal(r.ops[0].at, 'Sheet1!E1');
  assert.equal(b.get('Sheet1!E1').input, '=A1');
  const r2 = b.apply(set('Sheet1!B1', '=C1'), { base: 1 });
  // старый B1 пустой, но адрес уехал в D1; ссылка на старый C1 стала E1
  assert.equal(r2.ops[0].at, 'Sheet1!D1');
  assert.equal(b.get('Sheet1!D1').input, '=E1');
  b.apply({ op: 'deleteCols', sheet: 'Sheet1', at: 'A', count: 1 });
  assert.throws(() => b.apply(set('Sheet1!A1', '7'), { base: 1 }), { code: 'CONFLICT' });
});

test('устаревший set: move — адрес, ссылки, лист владельца и #REF!', () => {
  const b = createBook();
  b.apply([set('Sheet1!A1', '1'), set('Sheet1!B1', '2'), set('Sheet1!C1', '3')]);
  b.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!D1' });
  assert.equal(b.display('Sheet1!D1'), '1');
  // адрес в поле at следует за перенесённой ячейкой
  const r = b.apply(set('Sheet1!A1', '9'), { base: 1 });
  assert.equal(r.ops[0].at, 'Sheet1!D1');
  assert.equal(b.display('Sheet1!D1'), '9');
  // формула, ссылающаяся на перенесённую ячейку, следует за ней
  b.apply(set('Sheet1!F1', '=A1'), { base: 1 });
  assert.equal(b.get('Sheet1!F1').input, '=D1');
  // ссылка в затёртую ячейку назначения -> #REF!, адрес в ней -> CONFLICT
  const ow = createBook();
  ow.apply([set('Sheet1!A1', '1'), set('Sheet1!B1', '2'), set('Sheet1!C1', '3')]);
  ow.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!C1' });
  ow.apply(set('Sheet1!B1', '=C1'), { base: 1 });
  assert.equal(ow.get('Sheet1!B1').input, '=#REF!');
  assert.throws(() => ow.apply(set('Sheet1!C1', '8'), { base: 1 }), { code: 'CONFLICT' });

  // владелец формулы сам перенесён в другой лист
  const c = createBook();
  c.apply([set('Sheet1!A1', '1'), set('Sheet1!B1', '2'), { op: 'addSheet', name: 'Data' }]);
  c.apply({ op: 'move', from: 'Sheet1!A1', to: 'Data!C1' });
  const r2 = c.apply(set('Sheet1!A1', '=Sheet1!B1+B1'), { base: 1 });
  assert.equal(r2.ops[0].at, 'Data!C1');
  assert.equal(c.get('Data!C1').input, '=Sheet1!B1+Sheet1!B1');
  assert.equal(c.display('Data!C1'), '4');
  // перенесённая ячейка сохраняет формулу, ссылающуюся на прежние места
  const d = createBook();
  d.apply([set('Sheet1!A1', '1'), set('Sheet1!B1', '2')]);
  d.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!D1' });
  const r3 = d.apply(set('Sheet1!A1', '=B1'), { base: 1 });
  assert.equal(r3.ops[0].at, 'Sheet1!D1');
  assert.equal(d.get('Sheet1!D1').input, '=B1');
  assert.equal(d.display('Sheet1!D1'), '2');
});

test('устаревший set: renameSheet, removeSheet и ссылка на отсутствующий лист', () => {
  const b = createBook();
  b.apply([set('Sheet1!A1', '5'), { op: 'addSheet', name: 'Data' }, set('Data!A1', '7')]);
  b.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'Мой лист' });
  const r = b.apply(set('Sheet1!B1', '=Sheet1!A1+Data!A1'), { base: 1 });
  assert.equal(r.ops[0].at, "'Мой лист'!B1");
  assert.equal(b.get("'Мой лист'!B1").input, "='Мой лист'!A1+Data!A1");
  assert.equal(b.display("'Мой лист'!B1"), '12');

  const c = createBook();
  c.apply([{ op: 'addSheet', name: 'Data' }, set('Sheet1!A1', '1'), set('Data!A1', '2')]);
  c.apply({ op: 'removeSheet', sheet: 'Data' });
  assert.throws(() => c.apply(set('Data!A1', '3'), { base: 1 }), { code: 'CONFLICT' });
  assert.throws(() => c.apply({ op: 'renameSheet', sheet: 'Data', name: 'X' }, { base: 1 }), { code: 'CONFLICT' });
  assert.throws(() => c.apply({ op: 'removeSheet', sheet: 'Data' }, { base: 1 }), { code: 'CONFLICT' });
  const r2 = c.apply(set('Sheet1!B1', '=Data!A1'), { base: 1 });
  assert.equal(r2.ops[0].at, 'Sheet1!B1');
  assert.equal(c.get('Sheet1!B1').input, '=#REF!');
  // ссылка на отсутствующий лист сохраняется в тексте и оживает при его появлении
  const d = createBook();
  d.apply(set('Sheet1!A1', '=Будущий!A1'));
  assert.equal(d.get('Sheet1!A1').input, '=Будущий!A1');
  assert.equal(d.display('Sheet1!A1'), '#REF!');
  d.apply({ op: 'addSheet', name: 'Будущий' });
  assert.equal(d.get('Sheet1!A1').input, '=Будущий!A1');
  assert.equal(d.display('Sheet1!A1'), '0');
});

test('устаревшие copy, move, defineName: адреса from/to/ref', () => {
  const b = createBook();
  b.apply([set('Sheet1!A1', '1'), set('Sheet1!B1', '2'), set('Sheet1!C1', '3')]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1 });
  // старый A1 -> A2; copy со старой ревизии копирует A2 в B2
  const r = b.apply({ op: 'copy', from: 'Sheet1!A1', to: 'Sheet1!B1' }, { base: 1 });
  assert.deepEqual(r.ops[0], { op: 'copy', from: 'Sheet1!A2', to: 'Sheet1!B2' });
  assert.equal(b.display('Sheet1!B2'), '1');
  // move со старой ревизии
  const r2 = b.apply({ op: 'move', from: 'Sheet1!B1', to: 'Sheet1!D1' }, { base: 1 });
  assert.deepEqual(r2.ops[0], { op: 'move', from: 'Sheet1!B2', to: 'Sheet1!D2' });
  assert.equal(b.display('Sheet1!D2'), '1');

  const c = createBook();
  c.apply([set('Sheet1!A1', '1'), set('Sheet1!B1', '2')]);
  c.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1 });
  const r3 = c.apply({ op: 'defineName', name: 'N', ref: 'Sheet1!A1:B1' }, { base: 1 });
  assert.deepEqual(r3.ops[0], { op: 'defineName', name: 'N', ref: 'Sheet1!A2:B2' });
  assert.deepEqual(c.names(), [{ name: 'N', ref: 'Sheet1!$A$2:$B$2' }]);
  c.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 });
  assert.throws(() => c.apply({ op: 'defineName', name: 'M', ref: 'Sheet1!A1' }, { base: 1 }), { code: 'CONFLICT' });
});

test('устаревшие insertRows/deleteRows: at, count, конфликты, move не двигает', () => {
  const b = createBook();
  b.apply([set('Sheet1!A1', '1'), set('Sheet1!A2', '2'), set('Sheet1!A3', '3'),
    set('Sheet1!A4', '4'), set('Sheet1!A5', '5')]);
  // история: вставка 2 строк перед строкой 3
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 3, count: 2 });
  // старый диапазон удаления 2..4 накрывает вставку внутри -> вырос до 2..6 (count 5)
  const r = b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 3 }, { base: 1 });
  assert.deepEqual(r.ops[0], { op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 5 });
  assert.equal(b.display('Sheet1!A1'), '1');
  assert.equal(b.display('Sheet1!A2'), '5');

  const c = createBook();
  c.apply([set('Sheet1!A1', '1'), set('Sheet1!A2', '2'), set('Sheet1!A3', '3'),
    set('Sheet1!A4', '4'), set('Sheet1!A5', '5')]);
  c.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 2 });
  // диапазон 2..4 сдвинулся целиком в 4..6
  const r2 = c.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 3 }, { base: 1 });
  assert.deepEqual(r2.ops[0], { op: 'deleteRows', sheet: 'Sheet1', at: 4, count: 3 });
  assert.equal(c.display('Sheet1!A1'), '');
  assert.equal(c.display('Sheet1!A3'), '1');
  assert.equal(c.display('Sheet1!A4'), '5');

  const d = createBook();
  d.apply([set('Sheet1!A1', '1'), set('Sheet1!A2', '2'), set('Sheet1!A3', '3'),
    set('Sheet1!A4', '4'), set('Sheet1!A5', '5')]);
  d.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 3, count: 2 });
  // пересечение с уже удалённым: от диапазона 2..4 остаётся только строка 2
  const r3 = d.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 3 }, { base: 1 });
  assert.deepEqual(r3.ops[0], { op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 });
  assert.equal(d.display('Sheet1!A1'), '1');
  assert.equal(d.display('Sheet1!A2'), '5');

  const e = createBook();
  e.apply([set('Sheet1!A1', '1'), set('Sheet1!A2', '2'), set('Sheet1!A3', '3')]);
  e.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 2 });
  assert.throws(() => e.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 }, { base: 1 }), { code: 'CONFLICT' });
  assert.throws(() => e.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 2 }, { base: 1 }), { code: 'CONFLICT' });
  const e2 = createBook();
  e2.apply([set('Sheet1!A1', '1'), set('Sheet1!A2', '2'), set('Sheet1!A3', '3')]);
  e2.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 2 });
  const rp = e2.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 2 }, { base: 1 });
  assert.deepEqual(rp.ops[0], { op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(e2.cells('Sheet1').length, 0);
  // вставка перед удалённой строкой -> CONFLICT, вставка до неё сдвигается
  assert.throws(() => e.apply({ op: 'insertRows', sheet: 'Sheet1', at: 2 }, { base: 1 }), { code: 'CONFLICT' });
  const r4 = e.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 2 }, { base: 1 });
  assert.deepEqual(r4.ops[0], { op: 'insertRows', sheet: 'Sheet1', at: 1, count: 2 });

  // move не двигает целые строки
  const f = createBook();
  f.apply([set('Sheet1!A1', '1'), set('Sheet1!A2', '2'), set('Sheet1!A3', '3')]);
  f.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!C1' });
  const r5 = f.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 }, { base: 1 });
  assert.deepEqual(r5.ops[0], { op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 });
  // перенос ячейки не мешает переименованию листа в поле sheet
  f.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'Данные' });
  const r6 = f.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 1 }, { base: 1 });
  assert.deepEqual(r6.ops[0], { op: 'deleteRows', sheet: 'Данные', at: 1, count: 1 });
});

test('устаревшие insertCols/deleteCols и листы', () => {
  const b = createBook();
  b.apply([set('Sheet1!A1', '1'), set('Sheet1!B1', '2'), set('Sheet1!C1', '3')]);
  b.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'B', count: 1 });
  const r = b.apply({ op: 'deleteCols', sheet: 'Sheet1', at: 'A', count: 2 }, { base: 1 });
  // старые A..B (2 столбца), вставка B попала внутрь -> выросло до 2 столбцов-остатков? A..C=3
  assert.deepEqual(r.ops[0], { op: 'deleteCols', sheet: 'Sheet1', at: 'A', count: 3 });
  assert.equal(b.display('Sheet1!A1'), '3');
  assert.equal(b.cells('Sheet1').length, 1);

  const c = createBook();
  c.apply([set('Sheet1!A1', '1'), set('Sheet1!B1', '2')]);
  c.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'Data' });
  const r2 = c.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'A', count: 1 }, { base: 1 });
  assert.deepEqual(r2.ops[0], { op: 'insertCols', sheet: 'Data', at: 'A', count: 1 });
  // removeSheet в истории превращает лист в CONFLICT
  const d = createBook();
  d.apply([set('Sheet1!A1', '1'), { op: 'addSheet', name: 'X' }]);
  d.apply({ op: 'removeSheet', sheet: 'X' });
  assert.throws(() => d.apply({ op: 'insertCols', sheet: 'X', at: 'A' }, { base: 1 }), { code: 'CONFLICT' });
});

test('устаревшие renameSheet/removeSheet/addSheet', () => {
  const b = createBook();
  b.apply([set('Sheet1!A1', '1'), { op: 'addSheet', name: 'Data' }]);
  b.apply({ op: 'renameSheet', sheet: 'Data', name: 'Data2' });
  const r = b.apply({ op: 'renameSheet', sheet: 'Data', name: 'Итог' }, { base: 1 });
  assert.deepEqual(r.ops[0], { op: 'renameSheet', sheet: 'Data2', name: 'Итог' });
  assert.deepEqual(b.sheets(), ['Sheet1', 'Итог']);

  // addSheet и отмена addSheet как ревизия
  const c = createBook();
  c.apply(set('Sheet1!A1', '1'));
  c.apply({ op: 'addSheet', name: 'Data' });
  c.undo();
  assert.deepEqual(c.sheets(), ['Sheet1']);
  // после отмены лист пропал: устаревший адрес на него конфликтует
  assert.throws(() => c.apply(set('Data!A1', '2'), { base: 2 }), { code: 'CONFLICT' });
  // одиночный stale addSheet снова добавляет лист (после отмены его нет)
  const r2 = c.apply({ op: 'addSheet', name: 'Data' }, { base: 1 });
  assert.equal(r2.ops[0].name, 'Data');
  assert.deepEqual(c.sheets(), ['Sheet1', 'Data']);
});

test('отмена и повтор как ревизии для устаревших правок', () => {
  const b = createBook();
  b.apply([set('Sheet1!A1', '1'), set('Sheet1!A2', '2')]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(b.display('Sheet1!A2'), '1');
  b.undo();
  assert.equal(b.display('Sheet1!A1'), '1');
  // клиент со старой ревизии 1 видит A1 после вставки и отмены снова в A1
  const r = b.apply(set('Sheet1!A1', '10'), { base: 1 });
  assert.equal(r.ops[0].at, 'Sheet1!A1');
  assert.equal(b.display('Sheet1!A1'), '10');
  assert.equal(b.display('Sheet1!A2'), '2');

  const c = createBook();
  c.apply(set('Sheet1!A1', '1'));
  c.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1 });
  c.undo();
  c.redo();
  // после insert, undo, redo старый A1 снова в A2
  const r2 = c.apply(set('Sheet1!A1', '10'), { base: 1 });
  assert.equal(r2.ops[0].at, 'Sheet1!A2');
  assert.equal(c.display('Sheet1!A2'), '10');

  const d = createBook();
  d.apply([set('Sheet1!A1', '1'), set('Sheet1!B1', '2')]);
  d.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!C1' });
  d.undo();
  // move + обратный move возвращают адрес A1
  const r3 = d.apply(set('Sheet1!A1', '7'), { base: 1 });
  assert.equal(r3.ops[0].at, 'Sheet1!A1');
  assert.equal(d.display('Sheet1!A1'), '7');

  const e = createBook();
  e.apply(set('Sheet1!A1', '1'));
  e.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'X' });
  e.undo();
  // rename + обратное переименование возвращают лист Sheet1
  const r4 = e.apply(set('Sheet1!B1', '2'), { base: 1 });
  assert.equal(r4.ops[0].at, 'Sheet1!B1');
  assert.equal(e.display('Sheet1!B1'), '2');
});

test('отмена до начала, повтор и полный снимок книги', () => {
  const b = createBook();
  b.apply([set('Sheet1!A1', '1'), set('Sheet1!A2', '=A1+1'), { op: 'addSheet', name: 'Data', index: 0 },
    set('Data!A1', '5'), { op: 'defineName', name: 'N', ref: 'Data!A1' }]);
  b.apply({ op: 'insertRows', sheet: 'Data', at: 1 });
  b.apply({ op: 'move', from: 'Data!A2', to: 'Sheet1!C1' });
  b.apply({ op: 'removeSheet', sheet: 'Sheet1' });
  assert.deepEqual(b.sheets(), ['Data']);
  const states = [];
  let undone = 0;
  while (true) {
    states.push(JSON.stringify({ rev: b.rev, sheets: b.sheets(), names: b.names(), cells: b.cells(b.sheets()[0]) }));
    try {
      b.undo();
      undone += 1;
    } catch (e) {
      assert.equal(e.code, 'NOTHING_TO_UNDO');
      break;
    }
  }
  assert.equal(undone, 4);
  assert.equal(states.length, 5);
  assert.deepEqual(b.sheets(), ['Sheet1']);
  assert.equal(b.names().length, 0);
  assert.equal(b.cells('Sheet1').length, 0);
  b.redo();
  assert.deepEqual(b.sheets(), ['Data', 'Sheet1']);
  assert.equal(b.display('Sheet1!A2'), '2');
  assert.deepEqual(b.names(), [{ name: 'N', ref: 'Data!$A$1' }]);
  // новый apply очищает повтор
  b.apply(set('Sheet1!A1', '9'));
  assert.throws(() => b.redo(), { code: 'NOTHING_TO_REDO' });
  // undo/redo создают ревизии
  const revBefore = b.rev;
  b.undo();
  assert.equal(b.rev, revBefore + 1);
  b.redo();
  assert.equal(b.rev, revBefore + 2);
  assert.ok(states.length === 5);
});

test('onEvaluate при отмене и повторе: переименование, move, copy, цикл', () => {
  const seen = [];
  const b = createBook({ onEvaluate: (s, a) => seen.push(`${s}!${a}`) });
  b.apply([set('Sheet1!A1', '1'), set('Sheet1!B1', '=Sheet1!A1+A1')]);
  seen.length = 0;
  b.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'X' });
  assert.deepEqual(seen, []);
  seen.length = 0;
  b.undo();
  assert.deepEqual(seen, []);
  seen.length = 0;
  b.redo();
  assert.deepEqual(seen, []);

  const m = createBook({ onEvaluate: (s, a) => seen.push(`${s}!${a}`) });
  seen.length = 0;
  m.apply([set('Sheet1!A1', '1'), set('Sheet1!B1', '=A1*2'), set('Sheet1!C1', '=A1+1')]);
  seen.length = 0;
  m.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!D1' });
  assert.deepEqual(seen.sort(), ['Sheet1!B1', 'Sheet1!C1']);
  seen.length = 0;
  m.undo();
  assert.deepEqual(seen.sort(), ['Sheet1!B1', 'Sheet1!C1']);
  seen.length = 0;
  m.redo();
  assert.deepEqual(seen.sort(), ['Sheet1!B1', 'Sheet1!C1']);

  const c = createBook({ onEvaluate: (s, a) => seen.push(`${s}!${a}`) });
  seen.length = 0;
  c.apply([set('Sheet1!A1', '1'), set('Sheet1!C1', '=B1*2')]);
  seen.length = 0;
  c.apply({ op: 'copy', from: 'Sheet1!A1', to: 'Sheet1!B1' });
  assert.deepEqual(seen, ['Sheet1!C1']);
  seen.length = 0;
  c.undo();
  assert.deepEqual(seen, ['Sheet1!C1']);
  seen.length = 0;
  c.redo();
  assert.deepEqual(seen, ['Sheet1!C1']);

  const y = createBook({ onEvaluate: (s, a) => seen.push(`${s}!${a}`) });
  seen.length = 0;
  y.apply([set('Sheet1!A1', '=B1'), set('Sheet1!B1', '=A1')]);
  assert.equal(y.display('Sheet1!A1'), '#CYCLE!');
  assert.deepEqual(seen, []);
  seen.length = 0;
  y.apply(set('Sheet1!B1', '5'));
  assert.deepEqual(seen, ['Sheet1!A1']);
  seen.length = 0;
  y.undo();
  assert.equal(y.display('Sheet1!A1'), '#CYCLE!');
  assert.equal(y.display('Sheet1!B1'), '#CYCLE!');
  assert.deepEqual(seen, []);
  seen.length = 0;
  y.redo();
  assert.deepEqual(seen, ['Sheet1!A1']);
  assert.equal(y.display('Sheet1!A1'), '5');
});
