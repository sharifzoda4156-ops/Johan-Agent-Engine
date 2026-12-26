import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';

const set = (at, input) => ({ op: 'set', at, input });

test('валидация операций и атомарность пачки', () => {
  const book = createBook();
  book.apply(set('Sheet1!A1', '1'));
  assert.throws(() => book.apply(set('Sheet1!A1', '=1+')), { code: 'BAD_FORMULA' });
  assert.throws(() => book.apply({ op: 'set', at: 'Sheet1!A1' }), { code: 'VALIDATION' });
  assert.throws(() => book.apply({ op: 'set', at: 'Sheet1!A1', input: '1', extra: 1 }), { code: 'VALIDATION' });
  assert.throws(() => book.apply([]), { code: 'VALIDATION' });
  assert.throws(() => book.apply({ op: 'nope' }), { code: 'VALIDATION' });
  assert.throws(() => book.apply(set('Sheet1!A1', '5'), { base: -1 }), { code: 'BAD_BASE' });
  assert.throws(() => book.apply(set('Sheet1!A1', '5'), { base: 2 }), { code: 'BAD_BASE' });
  assert.throws(() => book.apply(set('Sheet1!A1', '5'), { base: 0.5 }), { code: 'BAD_BASE' });
  const rev = book.rev;
  assert.throws(() => book.apply([set('Sheet1!A2', '2'), { op: 'set', at: 'Нет!A1', input: '3' }]), { code: 'NO_SHEET' });
  assert.equal(book.rev, rev);
  assert.equal(book.display('Sheet1!A1'), '1');
  assert.deepEqual(book.get('Sheet1!A2'), { input: '', type: 'empty', value: null });
  assert.throws(() => book.apply({ op: 'insertRows', sheet: 'Нет', at: 1 }), { code: 'NO_SHEET' });
  assert.throws(() => book.apply({ op: 'addSheet', name: 'Sheet1' }), { code: 'SHEET_EXISTS' });
  assert.throws(() => book.apply({ op: 'removeSheet', sheet: 'Sheet1' }), { code: 'LAST_SHEET' });
  assert.throws(() => book.apply({ op: 'removeName', name: 'X' }), { code: 'NO_NAME' });
});

test('перестройка ссылок при вставке и удалении', () => {
  const book = createBook();
  book.apply([
    set('Sheet1!A1', '1'), set('Sheet1!A2', '2'), set('Sheet1!A3', '3'),
    set('Sheet1!B1', '=SUM(A1:A2)'),
    set('Sheet1!B2', '=A2'),
    set('Sheet1!B3', '=SUM(A2:A3)'),
    set('Sheet1!C1', '=A3'),
    set('Sheet1!C2', '=SUM(A2:A3)'),
  ]);
  // вставка внутрь A1:A3
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 2, count: 1 });
  assert.equal(book.get('Sheet1!B1').input, '=SUM(A1:A3)');
  assert.equal(book.display('Sheet1!B1'), '3');
  assert.equal(book.get('Sheet1!B3').input, '=A3');
  assert.equal(book.get('Sheet1!B4').input, '=SUM(A3:A4)');
  assert.equal(book.get('Sheet1!C1').input, '=A4');
  // удаление строки внутри диапазона сжимает диапазон
  book.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 3, count: 1 });
  assert.equal(book.get('Sheet1!B1').input, '=SUM(A1:A2)');
  assert.equal(book.get('Sheet1!B3').input, '=SUM(A3:A3)');
  // удаление всей ссылки -> #REF!
  book.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 });
  assert.equal(book.get('Sheet1!B2').input, '=SUM(A2:A2)');
  assert.equal(book.get('Sheet1!B1').input, '=SUM(A1:A1)');
  book.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 });
  assert.equal(book.get('Sheet1!B1').input, '=SUM(A1:A1)');
});

test('границы листа: обрезка диапазона и #REF!, LIMIT при вставке', () => {
  const book = createBook();
  book.apply([
    set('Sheet1!A99999', '1'),
    set('Sheet1!B1', '=SUM(A99999:A100000)'),
    set('Sheet1!B2', '=A100000'),
  ]);
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(book.get('Sheet1!B2').input, '=SUM(A100000:A100000)');
  assert.equal(book.get('Sheet1!B3').input, '=#REF!');
  assert.equal(book.display('Sheet1!B2'), '1');
  assert.throws(() => book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 }), { code: 'LIMIT' });
  // столбцы
  const b2 = createBook();
  b2.apply([set('Sheet1!ZY1', '5'), set('Sheet1!A1', '=ZZ1'), set('Sheet1!A2', '=SUM(ZY1:ZZ2)')]);
  b2.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'ZZ', count: 1 });
  assert.equal(b2.get('Sheet1!A1').input, '=#REF!');
  assert.equal(b2.get('Sheet1!A2').input, '=SUM(ZY1:ZZ2)');
  const b3col = createBook();
  b3col.apply(set('Sheet1!ZZ1', '5'));
  assert.throws(() => b3col.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'ZZ', count: 1 }), { code: 'LIMIT' });
});

test('имена следуют за вставкой, удалением, переименованием и удалением листа', () => {
  const book = createBook();
  book.apply([
    set('Sheet1!A1', '1'), set('Sheet1!A2', '2'), set('Sheet1!A3', '3'),
    { op: 'defineName', name: 'R', ref: 'Sheet1!A1:A3' },
    { op: 'defineName', name: 'ONE', ref: 'Sheet1!A1' },
    set('Sheet1!C1', '=SUM(R)'),
    set('Sheet1!C2', '=ONE'),
  ]);
  assert.deepEqual(book.names(), [
    { name: 'ONE', ref: 'Sheet1!$A$1' },
    { name: 'R', ref: 'Sheet1!$A$1:$A$3' },
  ]);
  assert.equal(book.display('Sheet1!C1'), '6');
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 2, count: 1 });
  assert.deepEqual(book.names(), [
    { name: 'ONE', ref: 'Sheet1!$A$1' },
    { name: 'R', ref: 'Sheet1!$A$1:$A$4' },
  ]);
  assert.equal(book.display('Sheet1!C1'), '6');
  book.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 2 });
  assert.deepEqual(book.names(), [
    { name: 'ONE', ref: '#REF!' },
    { name: 'R', ref: 'Sheet1!$A$1:$A$2' },
  ]);
  assert.equal(book.display('Sheet1!C1'), '#REF!');
  book.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'Данные' });
  assert.deepEqual(book.names(), [
    { name: 'ONE', ref: '#REF!' },
    { name: 'R', ref: 'Данные!$A$1:$A$2' },
  ]);
  book.apply([{ op: 'addSheet', name: 'Другой' }, set('Другой!A1', '=SUM(R)')]);
  assert.equal(book.display('Другой!A1'), '5');
  book.apply({ op: 'removeSheet', sheet: 'Данные' });
  assert.deepEqual(book.names(), [
    { name: 'ONE', ref: '#REF!' },
    { name: 'R', ref: '#REF!' },
  ]);
  assert.equal(book.get('Другой!A1').input, '=SUM(R)');
  assert.equal(book.display('Другой!A1'), '#REF!');
});

test('copy: сдвиг относительных ссылок, очистка пустых, за край', () => {
  const book = createBook();
  book.apply([
    set('Sheet1!A1', '1'), set('Sheet1!B1', '2'), set('Sheet1!C1', '3'), set('Sheet1!A2', '4'),
    set('Sheet1!B2', '=A1+$A1+A$1+$A$1+SUM(A1:B1)'),
    set('Sheet1!D1', '=B2'),
    set('Sheet1!E1', 'old'),
  ]);
  book.apply({ op: 'copy', from: 'Sheet1!A1:B2', to: 'Sheet1!D4' });
  // D4 получает A1=1, E4 получает B1=2; D5 получает A2=4, E5 получает формулу B2
  assert.equal(book.display('Sheet1!D4'), '1');
  assert.equal(book.display('Sheet1!E4'), '2');
  assert.equal(book.display('Sheet1!D5'), '4');
  assert.equal(book.get('Sheet1!E5').input, '=D4+$A4+D$1+$A$1+SUM(D4:E4)');
  assert.equal(book.get('Sheet1!D1').input, '=B2');
  // пустая ячейка источника очищает цель
  book.apply(set('Sheet1!G1', 'xxx'));
  book.apply({ op: 'copy', from: 'Sheet1!A1', to: 'Sheet1!G1' });
  assert.equal(book.display('Sheet1!G1'), '1');
  book.apply(set('Sheet1!H1', '=A2'));
  book.apply(set('Sheet1!H2', 'zzz'));
  book.apply({ op: 'copy', from: 'Sheet1!C5', to: 'Sheet1!H2' });
  assert.equal(book.get('Sheet1!H2').type, 'empty');
  // ссылка за край
  const bOut = createBook();
  bOut.apply(set('Sheet1!A1', '=B1'));
  bOut.apply({ op: 'copy', from: 'Sheet1!A1', to: 'Sheet1!ZZ1' });
  assert.equal(bOut.get('Sheet1!ZZ1').input, '=#REF!');
  assert.throws(() => bOut.apply({ op: 'copy', from: 'Sheet1!A1:A2', to: 'Sheet1!ZZ100000' }), { code: 'LIMIT' });
});

test('move: ссылки следуют, назначение затирает, лист добавляется по необходимости', () => {
  const book = createBook();
  book.apply([
    set('Sheet1!A1', '1'), set('Sheet1!A2', '=A1*2'), set('Sheet1!C1', '=A1+5'),
    set('Sheet1!B1', '=A2'), set('Sheet1!B2', '=C1'),
  ]);
  book.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!D1' });
  assert.equal(book.get('Sheet1!D1').value, '1');
  assert.equal(book.get('Sheet1!A2').input, '=D1*2');
  assert.equal(book.get('Sheet1!C1').input, '=D1+5');
  assert.equal(book.get('Sheet1!B1').input, '=A2');
  // перенос диапазона: ссылка внутри следует, частичная не меняется
  const b2 = createBook();
  b2.apply([
    set('Sheet1!A1', '1'), set('Sheet1!A2', '2'),
    set('Sheet1!B1', '=A1+A2'), set('Sheet1!B2', '=SUM(A1:A2)'), set('Sheet1!B3', '=SUM(A1:A1)'),
    set('Sheet1!C1', '=SUM(A1:A2)'),
  ]);
  b2.apply({ op: 'move', from: 'Sheet1!A1:A2', to: 'Sheet1!D1' });
  assert.equal(b2.get('Sheet1!B1').input, '=D1+D2');
  assert.equal(b2.get('Sheet1!B2').input, '=SUM(D1:D2)');
  assert.equal(b2.get('Sheet1!C1').input, '=SUM(D1:D2)');
  // затирание назначения -> #REF!
  const b3 = createBook();
  b3.apply([set('Sheet1!A1', '1'), set('Sheet1!D1', '2'), set('Sheet1!B1', '=D1')]);
  b3.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!D1' });
  assert.equal(b3.get('Sheet1!B1').input, '=#REF!');
  assert.equal(b3.display('Sheet1!B1'), '#REF!');
  // перенос на другой лист
  const b4 = createBook();
  b4.apply([
    { op: 'addSheet', name: 'Two' },
    set('Sheet1!A1', '5'), set('Sheet1!B1', '=A1'), set('Sheet1!B2', '=A1*2'),
  ]);
  b4.apply({ op: 'move', from: 'Sheet1!B1:B2', to: 'Two!C1' });
  assert.equal(b4.get('Two!C1').input, '=Sheet1!A1');
  assert.equal(b4.get('Two!C2').input, '=Sheet1!A1*2');
  assert.equal(b4.display('Two!C1'), '5');
});

test('отмена и повтор до самого начала', () => {
  const book = createBook();
  book.apply([set('Sheet1!A1', '1'), { op: 'addSheet', name: 'B' }, set('B!A1', '=2+2')]);
  book.apply({ op: 'defineName', name: 'X', ref: 'B!A1' });
  book.apply({ op: 'renameSheet', sheet: 'B', name: 'C' });
  book.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(book.sheets().join(','), 'Sheet1,C');
  for (let i = 0; i < 4; i++) book.undo();
  assert.equal(book.rev, 8);
  assert.deepEqual(book.sheets(), ['Sheet1']);
  assert.deepEqual(book.names(), []);
  assert.deepEqual(book.get('Sheet1!A1'), { input: '', type: 'empty', value: null });
  assert.throws(() => book.undo(), { code: 'NOTHING_TO_UNDO' });
  book.redo();
  assert.deepEqual(book.get('Sheet1!A1'), { input: '1', type: 'number', value: '1' });
  assert.deepEqual(book.sheets(), ['Sheet1', 'B']);
  book.redo();
  assert.deepEqual(book.names(), [{ name: 'X', ref: 'B!$A$1' }]);
  book.redo();
  assert.deepEqual(book.sheets(), ['Sheet1', 'C']);
  book.redo();
  assert.equal(book.sheets().length, 2);
  assert.equal(book.get('Sheet1!A1').type, 'empty');
  assert.throws(() => book.redo(), { code: 'NOTHING_TO_REDO' });
  book.undo();
  book.apply(set('Sheet1!B1', 'new'));
  assert.throws(() => book.redo(), { code: 'NOTHING_TO_REDO' });
});

test('отмена удаления строки и вставки возвращает формулы и значения', () => {
  const book = createBook();
  book.apply([
    set('Sheet1!A1', '1'), set('Sheet1!A2', '2'),
    set('Sheet1!B2', '=A1+A2'),
  ]);
  book.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(book.get('Sheet1!B1').input, '=#REF!+A1');
  assert.equal(book.display('Sheet1!B1'), '#REF!');
  book.undo();
  assert.equal(book.get('Sheet1!B2').input, '=A1+A2');
  assert.equal(book.display('Sheet1!B2'), '3');
  assert.equal(book.display('Sheet1!A1'), '1');
  assert.equal(book.display('Sheet1!A2'), '2');
  book.undo();
  assert.deepEqual(book.get('Sheet1!A1'), { input: '', type: 'empty', value: null });
  assert.deepEqual(book.get('Sheet1!B2'), { input: '', type: 'empty', value: null });
});

test('устаревшие ревизии: адреса, формулы, конфликты и STALE_BASE', () => {
  const book = createBook();
  book.apply([set('Sheet1!A1', '1'), set('Sheet1!A2', '2'), set('Sheet1!A3', '3')]); // rev1
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 }); // rev2: A1..A3 -> A2..A4
  // правка из rev1 в A1 теперь попадает в A2 (строка сдвинулась вниз)
  const res = book.apply(set('Sheet1!A1', '=A2+10'), { base: 1 });
  assert.equal(res.rev, 3);
  assert.equal(book.get('Sheet1!A2').input, '=A3+10');
  assert.equal(book.get('Sheet1!A2').value, '12');
  // formula input из rev1: =A1 после вставки -> =A2
  book.apply(set('Sheet1!B1', '=A1'), { base: 1 });
  assert.equal(book.get('Sheet1!B2').input, '=A2');
  // удаление строки: правка из старой ревизии в удалённую строку -> CONFLICT
  const bc = createBook();
  bc.apply(set('Sheet1!A1', '1'));
  bc.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.throws(() => bc.apply(set('Sheet1!A1', 'x'), { base: 1 }), { code: 'CONFLICT' });
  // пачка с insert с устаревшей ревизии -> STALE_BASE
  assert.throws(() => book.apply([set('Sheet1!A1', '1'), { op: 'insertRows', sheet: 'Sheet1', at: 1 }], { base: 1 }), { code: 'STALE_BASE' });
  // имя листа следует за переименованием
  const b2 = createBook();
  b2.apply([set('Sheet1!A1', '1')]);
  b2.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'Новый' });
  b2.apply(set('Sheet1!A1', '2'), { base: 1 });
  assert.equal(b2.display('Новый!A1'), '2');
  // insertRows и deleteRows из старой ревизии через вставку/удаление
  const b3 = createBook();
  b3.apply([set('Sheet1!A1', '1'), set('Sheet1!A5', '5')]); // rev1
  b3.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 2 }); // rev2 rows 1,5 -> 3,7
  const r = b3.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 2 }, { base: 1 });
  // из rev1 удалялись строки 1..2, после вставки это 3..4, count 2
  assert.deepEqual(r.ops, [{ op: 'deleteRows', sheet: 'Sheet1', at: 3, count: 2 }]);
  assert.equal(b3.display('Sheet1!A5'), '5');
});

test('устаревшая отмена проводится через историю', () => {
  const book = createBook();
  book.apply(set('Sheet1!A1', '1')); // rev1
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 }); // rev2 A1->A2
  book.undo(); // rev3 обратно A1
  // правка из rev2 (уже отменённой) в A2: через undo строка возвращается на A1
  book.apply(set('Sheet1!A2', '9'), { base: 2 });
  assert.equal(book.display('Sheet1!A1'), '9');
  assert.equal(book.get('Sheet1!A2').type, 'empty');
});
