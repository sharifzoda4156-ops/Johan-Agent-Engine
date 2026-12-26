import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';
import { set, at } from './spec-helpers.js';

test('вставка строк сдвигает ячейки и ссылки на этот лист на всех листах, чужие листы не трогает', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Другой' },
    set('Sheet1', 'B2', '5'),
    set('Sheet1', 'A1', '=B2+1'),
    set('Другой', 'A1', '=Sheet1!B2'),
    set('Другой', 'A2', '=B2'),
  ]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(b.get('Sheet1!A2').input, '=B3+1');
  assert.equal(b.display('Sheet1!A2'), '6');
  assert.equal(b.get('Другой!A1').input, '=Sheet1!B3');
  assert.equal(b.display('Другой!A1'), '5');
  assert.equal(b.get('Другой!A2').input, '=B2');
  assert.equal(b.display('Другой!A2'), '0');
  assert.equal(b.display('Sheet1!B3'), '5');
});

test('вставка строк не сдвигает текст в строковых литералах (жалоба 2)', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '="A5"&A5'));
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(b.get('Sheet1!A2').input, '="A5"&A6');
});

test('вставка строк не сдвигает ссылки на другой лист, в том числе с апострофами (жалоба 2)', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Мой лист' },
    set('Мой лист', 'A5', '7'),
    set('Sheet1', 'A1', "='Мой лист'!A5"),
  ]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(b.get('Sheet1!A2').input, "='Мой лист'!A5");
  assert.equal(b.display('Sheet1!A2'), '7');
});

test('вставка перед первой строкой диапазона сдвигает его целиком', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Другой' },
    set('Sheet1', 'B2', '1'),
    set('Другой', 'A1', '=SUM(Sheet1!B2:B4)'),
  ]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 2, count: 1 });
  assert.equal(b.get('Другой!A1').input, '=SUM(Sheet1!B3:B5)');
});

test('вставка внутрь диапазона растит его', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Другой' },
    set('Другой', 'A1', '=SUM(Sheet1!B2:B4)'),
  ]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 3, count: 1 });
  assert.equal(b.get('Другой!A1').input, '=SUM(Sheet1!B2:B5)');
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 5, count: 2 });
  assert.equal(b.get('Другой!A1').input, '=SUM(Sheet1!B2:B7)');
});

test('вставка сразу после последней строки диапазона его не меняет', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Другой' },
    set('Другой', 'A1', '=SUM(Sheet1!B2:B4)'),
  ]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 5, count: 1 });
  assert.equal(b.get('Другой!A1').input, '=SUM(Sheet1!B2:B4)');
});

test('вставка строк: ссылка за край — #REF!, диапазон частично за краем обрезается', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Другой' },
    set('Другой', 'A1', '=Sheet1!A100000'),
    set('Другой', 'A2', '=SUM(Sheet1!A99999:A100000)'),
  ]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(b.get('Другой!A1').input, '=#REF!');
  assert.equal(b.get('Другой!A2').input, '=SUM(Sheet1!A100000:A100000)');
});

test('вставка строк: заполненная ячейка за краем — LIMIT, книга не меняется', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A100000', '5'));
  const rev = b.rev;
  assert.throws(
    () => b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 }),
    (e) => e.code === 'LIMIT',
  );
  assert.equal(b.rev, rev);
  assert.equal(b.display('Sheet1!A100000'), '5');
  assert.equal(b.get('Sheet1!A1').type, 'empty');
});

test('удаление строк: ссылка на удалённую ячейку — #REF!, диапазон сжимается до уцелевшей части', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Другой' },
    set('Другой', 'A1', '=Sheet1!B3'),
    set('Другой', 'A2', '=SUM(Sheet1!B2:B5)'),
    set('Другой', 'A3', '=SUM(Sheet1!B2:B5)'),
    set('Другой', 'A4', '=SUM(Sheet1!B2:B5)'),
  ]);
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 3, count: 1 });
  assert.equal(b.get('Другой!A1').input, '=#REF!');
  assert.equal(b.get('Другой!A2').input, '=SUM(Sheet1!B2:B4)');
  assert.equal(b.get('Другой!A3').input, '=SUM(Sheet1!B2:B4)');
  assert.equal(b.get('Другой!A4').input, '=SUM(Sheet1!B2:B4)');
});

test('удаление строк: сдвиг диапазона перед ним, обрезка хвоста, полное удаление — #REF!', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Другой' },
    set('Другой', 'A1', '=SUM(Sheet1!B2:B5)'),
    set('Другой', 'A2', '=SUM(Sheet1!B2:B5)'),
    set('Другой', 'A3', '=SUM(Sheet1!B2:B5)'),
    set('Другой', 'A4', '=SUM(Sheet1!B2:B5)'),
  ]);
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(b.get('Другой!A1').input, '=SUM(Sheet1!B1:B4)');
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 4, count: 1 });
  assert.equal(b.get('Другой!A2').input, '=SUM(Sheet1!B1:B3)');
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 });
  assert.equal(b.get('Другой!A3').input, '=SUM(Sheet1!B1:B2)');
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 100 });
  assert.equal(b.get('Другой!A4').input, '=SUM(#REF!)');
});

test('удаление строк сдвигает ячейки ниже вверх и удаляет содержимое', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '1'),
    set('Sheet1', 'A2', '2'),
    set('Sheet1', 'A3', '3'),
    set('Sheet1', 'A4', '4'),
  ]);
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 2 });
  assert.equal(b.get('Sheet1!A1').value, '1');
  assert.equal(b.get('Sheet1!A2').value, '4');
  assert.equal(b.get('Sheet1!A3').type, 'empty');
});

test('столбцы: вставка и удаление меняют ссылки и диапазоны', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Другой' },
    set('Другой', 'A1', '=SUM(Sheet1!B2:C2)'),
    set('Другой', 'A2', '=Sheet1!B2'),
    set('Другой', 'A3', '=Sheet1!C2'),
  ]);
  b.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'B', count: 1 });
  assert.equal(b.get('Другой!A1').input, '=SUM(Sheet1!C2:D2)');
  assert.equal(b.get('Другой!A2').input, '=Sheet1!C2');
  assert.equal(b.get('Другой!A3').input, '=Sheet1!D2');
  b.apply({ op: 'deleteCols', sheet: 'Sheet1', at: 'C', count: 1 });
  assert.equal(b.get('Другой!A3').input, '=Sheet1!C2');
  assert.equal(b.get('Другой!A2').input, '=#REF!');
  assert.equal(b.get('Другой!A1').input, '=SUM(Sheet1!C2:C2)');
  b.apply({ op: 'deleteCols', sheet: 'Sheet1', at: 'B', count: 1 });
  assert.equal(b.get('Другой!A2').input, '=#REF!');
  assert.equal(b.get('Другой!A1').input, '=SUM(Sheet1!B2:B2)');
});

test('столбцы: диапазон растёт при вставке внутри', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Другой' },
    set('Другой', 'A1', '=SUM(Sheet1!B2:C2)'),
  ]);
  b.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'C', count: 1 });
  assert.equal(b.get('Другой!A1').input, '=SUM(Sheet1!B2:D2)');
});

test('столбцы: вставка сразу после диапазона его не меняет', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Другой' },
    set('Другой', 'A1', '=SUM(Sheet1!B2:C2)'),
  ]);
  b.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'D', count: 1 });
  assert.equal(b.get('Другой!A1').input, '=SUM(Sheet1!B2:C2)');
});

test('столбцы: частичный уход за край обрезает диапазон, одиночная ссылка — #REF!', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Другой' },
    set('Другой', 'A1', '=SUM(Sheet1!ZY1:ZZ1)'),
    set('Другой', 'A2', '=Sheet1!ZZ1'),
  ]);
  b.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'A', count: 1 });
  assert.equal(b.get('Другой!A1').input, '=SUM(Sheet1!ZZ1:ZZ1)');
  assert.equal(b.get('Другой!A2').input, '=#REF!');
});

test('вставка столбцов: заполненная ячейка за краем — LIMIT', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'ZZ1', '5'));
  assert.throws(
    () => b.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'A', count: 1 }),
    (e) => e.code === 'LIMIT',
  );
  assert.equal(b.display('Sheet1!ZZ1'), '5');
});

test('$ не влияет на правила сдвига ссылок', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Другой' },
    set('Другой', 'A1', '=SUM(Sheet1!$B$2:$B$4)'),
  ]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(b.get('Другой!A1').input, '=SUM(Sheet1!$B$3:$B$5)');
});

test('при сдвиге ссылка на лист приводится к каноническому виду', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Другой' },
    set('Другой', 'A1', "='Sheet1'!B2"),
  ]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(b.get('Другой!A1').input, '=Sheet1!B3');
});

test('имена диапазонов и ячеек перестраиваются при вставке и удалении', () => {
  const b = createBook();
  b.apply([
    { op: 'defineName', name: 'R', ref: 'Sheet1!B2:B4' },
    { op: 'defineName', name: 'CELL', ref: 'Sheet1!B2' },
  ]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 3, count: 1 });
  assert.deepEqual(b.names(), [
    { name: 'CELL', ref: 'Sheet1!$B$2' },
    { name: 'R', ref: 'Sheet1!$B$2:$B$5' },
  ]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.deepEqual(b.names(), [
    { name: 'CELL', ref: 'Sheet1!$B$3' },
    { name: 'R', ref: 'Sheet1!$B$3:$B$6' },
  ]);
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 3, count: 1 });
  assert.equal(b.names()[0].ref, '#REF!');
  assert.equal(b.names()[1].ref, 'Sheet1!$B$3:$B$5');
});

test('удаление всех строк имени даёт ref #REF! и использование даёт #REF!', () => {
  const b = createBook();
  b.apply([
    { op: 'defineName', name: 'R', ref: 'Sheet1!B2:B3' },
    set('Sheet1', 'A1', '=SUM(R)'),
  ]);
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 5 });
  assert.deepEqual(b.names(), [{ name: 'R', ref: '#REF!' }]);
  assert.equal(b.get('Sheet1!A1').input, '=SUM(R)');
  assert.equal(b.display('Sheet1!A1'), '#REF!');
});

test('renameSheet меняет имя листа в формулах и именах, не трогая строки и похожие имена', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Old' },
    { op: 'addSheet', name: 'Old2' },
    set('Old', 'A1', '5'),
    set('Old2', 'A1', '7'),
    set('Sheet1', 'B1', '=Old!A1&"Old!A1"'),
    set('Sheet1', 'B2', "='Old2'!A1&Old!A1"),
    { op: 'defineName', name: 'X', ref: 'Old!A1' },
  ]);
  b.apply({ op: 'renameSheet', sheet: 'Old', name: 'New' });
  assert.equal(b.get('Sheet1!B1').input, '=New!A1&"Old!A1"');
  assert.equal(b.display('Sheet1!B1'), '5Old!A1');
  assert.equal(b.get('Sheet1!B2').input, "='Old2'!A1&New!A1");
  assert.deepEqual(b.sheets(), ['Sheet1', 'New', 'Old2']);
  assert.deepEqual(b.names(), [{ name: 'X', ref: 'New!$A$1' }]);
});

test('renameSheet меняет апострофы в ссылках по необходимости', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Old' },
    set('Sheet1', 'A1', '=Old!A1'),
    set('Sheet1', 'A2', '=Old!A1'),
  ]);
  b.apply({ op: 'renameSheet', sheet: 'Old', name: 'Мой лист' });
  assert.equal(b.get('Sheet1!A1').input, "='Мой лист'!A1");
  b.apply({ op: 'renameSheet', sheet: 'Мой лист', name: 'Simple' });
  assert.equal(b.get('Sheet1!A2').input, '=Simple!A1');
  b.apply({ op: 'renameSheet', sheet: 'Simple', name: "O'Brien" });
  assert.equal(b.get('Sheet1!A1').input, "='O''Brien'!A1");
});

test('removeSheet превращает ссылки на лист в #REF! без имени листа, значение #REF!', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Лист' },
    set('Лист', 'A1', '1'),
    set('Sheet1', 'A1', '=SUM(Лист!A1:A3)+Лист!B1'),
    { op: 'defineName', name: 'X', ref: 'Лист!A1' },
    set('Sheet1', 'A2', '=X'),
  ]);
  b.apply({ op: 'removeSheet', sheet: 'Лист' });
  assert.equal(b.get('Sheet1!A1').input, '=SUM(#REF!)+#REF!');
  assert.equal(b.display('Sheet1!A1'), '#REF!');
  assert.deepEqual(b.names(), [{ name: 'X', ref: '#REF!' }]);
  assert.equal(b.display('Sheet1!A2'), '#REF!');
  assert.deepEqual(b.sheets(), ['Sheet1']);
});
