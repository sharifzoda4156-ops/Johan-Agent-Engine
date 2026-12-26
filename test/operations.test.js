import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';

const set = (at, input, sheet = 'Sheet1') => ({ op: 'set', at: `${sheet}!${at}`, input });

test('API: get, display, cells, sheets, names, rev, независимость возвращённых объектов', () => {
  const b = createBook();
  assert.equal(b.rev, 0);
  assert.deepEqual(b.sheets(), ['Sheet1']);
  assert.deepEqual(b.names(), []);
  assert.deepEqual(b.get('Sheet1!A1'), { input: '', type: 'empty', value: null });

  const r = b.apply([
    set('a1', '+005.10'),
    set('A2', 'true'),
    set('A3', "'5"),
    set('A4', '= sum( a1 : a1 ) '),
    { op: 'defineName', name: 'beta', ref: 'Sheet1!b2:a1' },
    { op: 'defineName', name: 'alpha', ref: 'Sheet1!a1' },
  ]);
  assert.equal(r.rev, 1);
  assert.equal(b.rev, 1);
  assert.deepEqual(r.ops, [
    { op: 'set', at: 'Sheet1!A1', input: '+005.10' },
    { op: 'set', at: 'Sheet1!A2', input: 'true' },
    { op: 'set', at: 'Sheet1!A3', input: "'5" },
    { op: 'set', at: 'Sheet1!A4', input: '=SUM(A1:A1)' },
    { op: 'defineName', name: 'beta', ref: 'Sheet1!A1:B2' },
    { op: 'defineName', name: 'alpha', ref: 'Sheet1!A1' },
  ]);

  assert.deepEqual(b.get('Sheet1!A1'), { input: '+005.10', type: 'number', value: '5.1' });
  assert.deepEqual(b.get('Sheet1!A2'), { input: 'true', type: 'bool', value: true });
  assert.deepEqual(b.get('Sheet1!A3'), { input: "'5", type: 'text', value: '5' });
  assert.deepEqual(b.get('Sheet1!A4'), { input: '=SUM(A1:A1)', type: 'number', value: '5.1' });
  assert.deepEqual(b.names(), [
    { name: 'alpha', ref: 'Sheet1!$A$1' },
    { name: 'beta', ref: 'Sheet1!$A$1:$B$2' },
  ]);

  // Мутация возвращённых объектов не влияет на книгу
  const g = b.get('Sheet1!A1');
  g.value = '999';
  assert.equal(b.get('Sheet1!A1').value, '5.1');
  const ns = b.names();
  ns[0].ref = 'hacked';
  assert.equal(b.names()[0].ref, 'Sheet1!$A$1');
});

test('валидация полей и коды ошибок операций', () => {
  const b = createBook();
  assert.throws(() => b.apply([]), { code: 'VALIDATION' });
  assert.throws(() => b.apply({ op: 'set', at: 'Sheet1!A1', input: '1', extra: 2 }), { code: 'VALIDATION' });
  assert.throws(() => b.apply({ op: 'set', at: 'Sheet1!$A$1', input: '1' }), { code: 'VALIDATION' });
  assert.throws(() => b.apply({ op: 'set', at: 'Sheet1!A1', input: 123 }), { code: 'VALIDATION' });
  assert.throws(() => b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 0 }), { code: 'VALIDATION' });
  assert.throws(() => b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 100000, count: 2 }), { code: 'VALIDATION' });
  assert.throws(() => b.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'AAA' }), { code: 'VALIDATION' });
  assert.throws(() => b.apply({ op: 'addSheet', name: 'Bad\nName' }), { code: 'VALIDATION' });
  assert.throws(() => b.apply({ op: 'addSheet', name: 'S2', index: -1 }), { code: 'VALIDATION' });
  assert.throws(() => b.apply({ op: 'defineName', name: 'TRUE', ref: 'Sheet1!A1' }), { code: 'VALIDATION' });
  assert.throws(() => b.apply({ op: 'defineName', name: 'A1', ref: 'Sheet1!A1' }), { code: 'VALIDATION' });

  assert.throws(() => b.apply({ op: 'removeSheet', sheet: 'Sheet1' }), { code: 'LAST_SHEET' });
  assert.throws(() => b.apply({ op: 'addSheet', name: 'Sheet1' }), { code: 'SHEET_EXISTS' });
  assert.throws(() => b.apply({ op: 'removeSheet', sheet: 'NoSuch' }), { code: 'NO_SHEET' });
  assert.throws(() => b.apply({ op: 'removeName', name: 'NOPE' }), { code: 'NO_NAME' });
  assert.throws(() => b.apply({ op: 'defineName', name: 'X', ref: 'NoSuch!A1' }), { code: 'NO_SHEET' });

  // LIMIT при вставке строк/столбцов и copy/move
  b.apply([set('ZZ1', '1'), set('A100000', '2')]);
  assert.throws(() => b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 }), { code: 'LIMIT' });
  assert.throws(() => b.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'A', count: 1 }), { code: 'LIMIT' });
  assert.throws(() => b.apply({ op: 'copy', from: 'Sheet1!A1:B2', to: 'Sheet1!ZZ1' }), { code: 'LIMIT' });
  assert.throws(() => b.apply({ op: 'move', from: 'Sheet1!A1:A2', to: 'Sheet1!A100000' }), { code: 'LIMIT' });
});

test('insertCols, deleteCols, addSheet(index), renameSheet, removeSheet, removeName и ссылка на будущий лист', () => {
  const b = createBook();
  b.apply([
    set('A1', '10'),
    set('B1', '20'),
    set('C1', '=SUM(A1:B1)+Future!A1'),
    { op: 'defineName', name: 'PAIR', ref: 'Sheet1!A1:B1' },
  ]);
  assert.equal(b.display('Sheet1!C1'), '#REF!');

  // Появляется лист Future -> формула начинает работать!
  b.apply([
    { op: 'addSheet', name: 'Future', index: 0 },
    set('A1', '5', 'Future'),
  ]);
  assert.deepEqual(b.sheets(), ['Future', 'Sheet1']);
  assert.equal(b.display('Sheet1!C1'), '35');

  // Вставка столбца внутрь диапазона A1:B1 (перед B) растит диапазон до A1:C1
  b.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'B', count: 1 });
  assert.equal(b.get('Sheet1!D1').input, '=SUM(A1:C1)+Future!A1');
  assert.deepEqual(b.names(), [{ name: 'PAIR', ref: 'Sheet1!$A$1:$C$1' }]);

  // Удаление столбца B сжимает диапазон обратно до A1:B1
  b.apply({ op: 'deleteCols', sheet: 'Sheet1', at: 'b', count: 1 });
  assert.equal(b.get('Sheet1!C1').input, '=SUM(A1:B1)+Future!A1');

  // Переименование и удаление листа
  b.apply({ op: 'renameSheet', sheet: 'Future', name: 'Мой лист' });
  assert.equal(b.get('Sheet1!C1').input, "=SUM(A1:B1)+'Мой лист'!A1");
  assert.equal(b.display('Sheet1!C1'), '35');

  b.apply({ op: 'defineName', name: 'EXT', ref: "'Мой лист'!A1" });
  b.apply({ op: 'removeSheet', sheet: 'Мой лист' });
  assert.equal(b.get('Sheet1!C1').input, '=SUM(A1:B1)+#REF!');
  assert.equal(b.display('Sheet1!C1'), '#REF!');
  assert.deepEqual(b.names(), [
    { name: 'EXT', ref: '#REF!' },
    { name: 'PAIR', ref: 'Sheet1!$A$1:$B$1' },
  ]);

  b.apply({ op: 'removeName', name: 'EXT' });
  assert.deepEqual(b.names(), [{ name: 'PAIR', ref: 'Sheet1!$A$1:$B$1' }]);
});

test('copy и move: перекрытия, $, перестройка ссылок и добавление имени листа', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'S2' },
    set('A1', '10'),
    set('A2', '20'),
    set('B1', '=A1+$A$2'),
    // Перекрывающееся копирование: источник читается целиком до записи
    { op: 'copy', from: 'Sheet1!A1:B1', to: 'Sheet1!B1' },
  ]);
  // B1 получил 10, C1 получил формулу сдвинутую на +1 столбец: =B1+$A$2 = 10+20 = 30
  assert.equal(b.display('Sheet1!B1'), '10');
  assert.equal(b.get('Sheet1!C1').input, '=B1+$A$2');
  assert.equal(b.display('Sheet1!C1'), '30');

  // Пустые ячейки источника очищают цель
  b.apply({ op: 'copy', from: 'Sheet1!D1', to: 'Sheet1!B1' });
  assert.equal(b.get('Sheet1!B1').type, 'empty');
  assert.equal(b.display('Sheet1!C1'), '20');

  // move: ссылки следуют за перенесёнными ячейками, затёртые -> #REF!, имя листа добавляется только когда нужно
  const b2 = createBook();
  b2.apply([
    { op: 'addSheet', name: 'Other' },
    set('A1', '3'),
    set('A2', '4'),
    set('B1', '=A1+A2'),
    set('C1', '=SUM(A1:A2)'),
    set('D1', '99'),
    set('E1', '=D1+1'),
  ]);
  // Переносим A1 и B1 вместе на Other!A1:B1 (A2 остаётся на Sheet1!)
  b2.apply({ op: 'move', from: 'Sheet1!A1:B1', to: 'Other!A1' });
  // В перенесённой формуле Other!B1: A1 переехала вместе с ней (-> A1 без листа!), A2 осталась на Sheet1 (-> Sheet1!A2!)
  assert.equal(b2.get('Other!B1').input, '=A1+Sheet1!A2');
  assert.equal(b2.display('Other!B1'), '7');
  // Диапазон A1:A2 лежал в from НЕ целиком -> не изменился!
  assert.equal(b2.get('Sheet1!C1').input, '=SUM(A1:A2)');
  assert.equal(b2.display('Sheet1!C1'), '4');

  // Затирание D1 переносом A2 -> D1 превращает ссылку E1 (=D1+1) в #REF!
  b2.apply({ op: 'move', from: 'Sheet1!A2', to: 'Sheet1!D1' });
  assert.equal(b2.get('Sheet1!E1').input, '=#REF!+1');
  assert.equal(b2.display('Sheet1!E1'), '#REF!');
  // А Other!B1, которая ссылалась на Sheet1!A2, последовала за ней в Sheet1!D1!
  assert.equal(b2.get('Other!B1').input, '=A1+Sheet1!D1');
  assert.equal(b2.display('Other!B1'), '7');
});

test('атомарность пачки: при ошибке любой операции всё (включая rev и onEvaluate) остаётся прежним', () => {
  const evals = [];
  const b = createBook({ onEvaluate: (s, a) => evals.push(`${s}!${a}`) });
  b.apply([
    set('A1', '10'),
    set('A2', '=A1*2'),
    { op: 'defineName', name: 'N', ref: 'Sheet1!A1' },
  ]);
  assert.equal(b.rev, 1);
  assert.equal(b.display('Sheet1!A2'), '20');

  evals.length = 0;
  assert.throws(() => b.apply([
    set('A1', '999'),
    set('A2', '=A1*3'),
    { op: 'addSheet', name: 'Temp' },
    { op: 'defineName', name: 'N', ref: 'Temp!A1' },
    { op: 'removeSheet', sheet: 'NoSuchSheet' }, // ошибка в конце пачки!
  ]), { code: 'NO_SHEET' });

  // Ничего не изменилось и onEvaluate НЕ вызывался!
  assert.equal(b.rev, 1);
  assert.deepEqual(evals, []);
  assert.deepEqual(b.sheets(), ['Sheet1']);
  assert.deepEqual(b.get('Sheet1!A1'), { input: '10', type: 'number', value: '10' });
  assert.deepEqual(b.get('Sheet1!A2'), { input: '=A1*2', type: 'number', value: '20' });
  assert.deepEqual(b.names(), [{ name: 'N', ref: 'Sheet1!$A$1' }]);
});
