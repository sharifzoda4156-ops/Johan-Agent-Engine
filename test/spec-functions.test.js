import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';
import { set } from './spec-helpers.js';

test('арифметика: TRUE/FALSE и пусто как число, текст даёт #VALUE!', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '=TRUE+1'),
    set('Sheet1', 'A2', '=FALSE+5'),
    set('Sheet1', 'A3', '=D9+2'),
    set('Sheet1', 'A4', '=1+"2"'),
    set('Sheet1', 'A5', '="x"+1/0'),
  ]);
  assert.equal(b.display('Sheet1!A1'), '2');
  assert.equal(b.display('Sheet1!A2'), '5');
  assert.equal(b.display('Sheet1!A3'), '2');
  assert.equal(b.display('Sheet1!A4'), '#VALUE!');
  assert.equal(b.display('Sheet1!A5'), '#DIV/0!');
});

test('сравнения одинаковых типов и разных типов', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '=FALSE<TRUE'),
    set('Sheet1', 'A2', '="B"<"a"'),
    set('Sheet1', 'A3', '=1="1"'),
    set('Sheet1', 'A4', '=1<"a"'),
    set('Sheet1', 'A5', '="a"<TRUE'),
    set('Sheet1', 'A6', '=1<TRUE'),
  ]);
  assert.equal(b.display('Sheet1!A1'), 'TRUE');
  assert.equal(b.display('Sheet1!A2'), 'TRUE');
  assert.equal(b.display('Sheet1!A3'), 'FALSE');
  assert.equal(b.display('Sheet1!A4'), 'TRUE');
  assert.equal(b.display('Sheet1!A5'), 'TRUE');
  assert.equal(b.display('Sheet1!A6'), 'TRUE');
});

test('сравнение пустой ячейки по типу второй стороны', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '=Z1=0'),
    set('Sheet1', 'A2', '=Z1=""'),
    set('Sheet1', 'A3', '=Z1=FALSE'),
    set('Sheet1', 'A4', '=Z1=Z2'),
  ]);
  assert.equal(b.display('Sheet1!A1'), 'TRUE');
  assert.equal(b.display('Sheet1!A2'), 'TRUE');
  assert.equal(b.display('Sheet1!A3'), 'TRUE');
  assert.equal(b.display('Sheet1!A4'), 'TRUE');
});

test('ошибки распространяются: операнды и аргументы слева направо, в диапазоне построчно', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', 'x'),
    set('Sheet1', 'B1', '=#REF!'),
    set('Sheet1', 'A2', '=1/0'),
    set('Sheet1', 'B2', '1'),
    set('Sheet1', 'C1', '=SUM(A1:B2)'),
    set('Sheet1', 'C2', '=SUM(1/0,#REF!)'),
  ]);
  assert.equal(b.display('Sheet1!C1'), '#REF!');
  assert.equal(b.display('Sheet1!C2'), '#DIV/0!');
});

test('диапазон не как аргумент функции даёт #VALUE!', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '1'),
    set('Sheet1', 'A2', '2'),
    set('Sheet1', 'B1', '=A1:A2+1'),
  ]);
  assert.equal(b.display('Sheet1!B1'), '#VALUE!');
});

test('SUM: из диапазонов только числа, не-ссылки как число', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '1'),
    set('Sheet1', 'A2', 'текст'),
    set('Sheet1', 'A3', 'TRUE'),
    set('Sheet1', 'A4', ''),
    set('Sheet1', 'B1', '=SUM(A1:A4)'),
    set('Sheet1', 'B2', '=SUM(1,TRUE)'),
    set('Sheet1', 'B3', '=SUM("2")'),
  ]);
  assert.equal(b.display('Sheet1!B1'), '1');
  assert.equal(b.display('Sheet1!B2'), '2');
  assert.equal(b.display('Sheet1!B3'), '#VALUE!');
});

test('COUNT считает только числа, ошибки не распространяет', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '5'),
    set('Sheet1', 'A2', 'текст'),
    set('Sheet1', 'A3', '=1/0'),
    set('Sheet1', 'B1', '=COUNT(A1:A3)'),
    set('Sheet1', 'B2', '=COUNT(1,TRUE,"2",A3)'),
  ]);
  assert.equal(b.display('Sheet1!B1'), '1');
  assert.equal(b.display('Sheet1!B2'), '1');
});

test('AVERAGE, MIN, MAX: отбор чисел; нет чисел — 0 или #DIV/0!', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '2'),
    set('Sheet1', 'A2', '4'),
    set('Sheet1', 'A3', 'текст'),
    set('Sheet1', 'B1', '=AVERAGE(A1:A3)'),
    set('Sheet1', 'B2', '=AVERAGE(A4:A5)'),
    set('Sheet1', 'B3', '=MIN(A1:A3)'),
    set('Sheet1', 'B4', '=MAX(A1:A3)'),
    set('Sheet1', 'B5', '=MIN(A4:A5)'),
    set('Sheet1', 'B6', '=MAX(A4:A5)'),
  ]);
  assert.equal(b.display('Sheet1!B1'), '3');
  assert.equal(b.display('Sheet1!B2'), '#DIV/0!');
  assert.equal(b.display('Sheet1!B3'), '2');
  assert.equal(b.display('Sheet1!B4'), '4');
  assert.equal(b.display('Sheet1!B5'), '0');
  assert.equal(b.display('Sheet1!B6'), '0');
});

test('AND/OR вычисляют все аргументы, пропускают текст/пусто в диапазонах, пустой список — #VALUE!', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', 'TRUE'),
    set('Sheet1', 'A2', 'текст'),
    set('Sheet1', 'B1', '=AND(A1:A2)'),
    set('Sheet1', 'B2', '=OR(TRUE,1/0)'),
    set('Sheet1', 'B3', '=AND(0,TRUE)'),
    set('Sheet1', 'B4', '=OR(0,1)'),
    set('Sheet1', 'B5', '=AND(A2:A3)'),
    set('Sheet1', 'B6', '=AND("x")'),
    set('Sheet1', 'B7', '=NOT(0)'),
    set('Sheet1', 'B8', '=NOT(5)'),
  ]);
  assert.equal(b.display('Sheet1!B1'), 'TRUE');
  assert.equal(b.display('Sheet1!B2'), '#DIV/0!');
  assert.equal(b.display('Sheet1!B3'), 'FALSE');
  assert.equal(b.display('Sheet1!B4'), 'TRUE');
  assert.equal(b.display('Sheet1!B5'), '#VALUE!');
  assert.equal(b.display('Sheet1!B6'), '#VALUE!');
  assert.equal(b.display('Sheet1!B7'), 'TRUE');
  assert.equal(b.display('Sheet1!B8'), 'FALSE');
});

test('ROUND: половина от нуля, отрицательные n, границы и #NUM!', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '=ROUND(2.5)'),
    set('Sheet1', 'A2', '=ROUND(-2.5)'),
    set('Sheet1', 'A3', '=ROUND(1.005,2)'),
    set('Sheet1', 'A4', '=ROUND(-1.005,2)'),
    set('Sheet1', 'A5', '=ROUND(1234,-2)'),
    set('Sheet1', 'A6', '=ROUND(1250,-2)'),
    set('Sheet1', 'A7', '=ROUND(1.234,13)'),
    set('Sheet1', 'A8', '=ROUND(1.234,-13)'),
    set('Sheet1', 'A9', '=ROUND(1.234,1.5)'),
    set('Sheet1', 'A10', '=ROUND(1,12)'),
    set('Sheet1', 'A11', '=ROUND(1,-12)'),
  ]);
  assert.equal(b.display('Sheet1!A1'), '3');
  assert.equal(b.display('Sheet1!A2'), '-3');
  assert.equal(b.display('Sheet1!A3'), '1.01');
  assert.equal(b.display('Sheet1!A4'), '-1.01');
  assert.equal(b.display('Sheet1!A5'), '1200');
  assert.equal(b.display('Sheet1!A6'), '1300');
  assert.equal(b.display('Sheet1!A7'), '#NUM!');
  assert.equal(b.display('Sheet1!A8'), '#NUM!');
  assert.equal(b.display('Sheet1!A9'), '#NUM!');
  assert.equal(b.display('Sheet1!A10'), '1');
  assert.equal(b.display('Sheet1!A11'), '0');
});

test('ABS, LEN в символах Unicode, CONCAT построчно', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', 'a'),
    set('Sheet1', 'A2', 'b'),
    set('Sheet1', 'B1', 'c'),
    set('Sheet1', 'B2', 'd'),
    set('Sheet1', 'C1', '=ABS(-2.5)'),
    set('Sheet1', 'C2', '=LEN("😀a")'),
    set('Sheet1', 'C3', '=LEN(Z9)'),
    set('Sheet1', 'C4', '=CONCAT(A1:B2)'),
    set('Sheet1', 'C5', '=CONCAT(1,TRUE,Z9)'),
    set('Sheet1', 'C6', '=CONCAT("a",1/0)'),
  ]);
  assert.equal(b.display('Sheet1!C1'), '2.5');
  assert.equal(b.display('Sheet1!C2'), '2');
  assert.equal(b.display('Sheet1!C3'), '0');
  assert.equal(b.display('Sheet1!C4'), 'acbd');
  assert.equal(b.display('Sheet1!C5'), '1TRUE');
  assert.equal(b.display('Sheet1!C6'), '#DIV/0!');
});

test('IF: вычисляется только выбранная ветка', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '=IF(TRUE,1,1/0)'),
    set('Sheet1', 'A2', '=IF(FALSE,1/0,2)'),
    set('Sheet1', 'A3', '=IF(FALSE,1)'),
    set('Sheet1', 'A4', '=IF(0,1,2)'),
    set('Sheet1', 'A5', '=IF("x",1,2)'),
    set('Sheet1', 'A6', '=IF(1/0,1,2)'),
  ]);
  assert.equal(b.display('Sheet1!A1'), '1');
  assert.equal(b.display('Sheet1!A2'), '2');
  assert.equal(b.display('Sheet1!A3'), 'FALSE');
  assert.equal(b.display('Sheet1!A4'), '2');
  assert.equal(b.display('Sheet1!A5'), '#VALUE!');
  assert.equal(b.display('Sheet1!A6'), '#DIV/0!');
});

test('IFERROR возвращает x или иначе, ошибка в иначе распространяется', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '=IFERROR(1/0,7)'),
    set('Sheet1', 'A2', '=IFERROR(5,1/0)'),
    set('Sheet1', 'A3', '=IFERROR(1/0,1/0)'),
    set('Sheet1', 'A4', '=IFERROR(#REF!,9)'),
  ]);
  assert.equal(b.display('Sheet1!A1'), '7');
  assert.equal(b.display('Sheet1!A2'), '5');
  assert.equal(b.display('Sheet1!A3'), '#DIV/0!');
  assert.equal(b.display('Sheet1!A4'), '9');
});

test('SUMIF: сумма по умолчанию и отдельный диапазон, операторы сравнения', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '2'), set('Sheet1', 'A3', '3'),
    set('Sheet1', 'B1', '10'), set('Sheet1', 'B2', '20'), set('Sheet1', 'B3', '30'),
    set('Sheet1', 'C1', '=SUMIF(A1:A3,">1")'),
    set('Sheet1', 'C2', '=SUMIF(A1:A3,">1",B1:B3)'),
    set('Sheet1', 'C3', '=SUMIF(A1:A3,"=2",B1:B3)'),
    set('Sheet1', 'C4', '=SUMIF(A1:A3,"<>2",B1:B3)'),
    set('Sheet1', 'C5', '=SUMIF(A1:A3,"<=2",B1:B3)'),
    set('Sheet1', 'C6', '=SUMIF(A1:A3,">=2",B1:B3)'),
    set('Sheet1', 'C7', '=SUMIF(A1:A3,"<2",B1:B3)'),
  ]);
  assert.equal(b.display('Sheet1!C1'), '5');
  assert.equal(b.display('Sheet1!C2'), '50');
  assert.equal(b.display('Sheet1!C3'), '20');
  assert.equal(b.display('Sheet1!C4'), '40');
  assert.equal(b.display('Sheet1!C5'), '30');
  assert.equal(b.display('Sheet1!C6'), '50');
  assert.equal(b.display('Sheet1!C7'), '10');
});

test('SUMIF: критерий-значение и совпадение типа', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '5'),
    set('Sheet1', 'A2', "'5"),
    set('Sheet1', 'A3', "'5"),
    set('Sheet1', 'B1', '1'),
    set('Sheet1', 'B2', '2'),
    set('Sheet1', 'B3', '4'),
    set('Sheet1', 'C1', '=SUMIF(A1:A3,"5",B1:B3)'),
    set('Sheet1', 'C2', '=SUMIF(A1:A3,5,B1:B3)'),
    set('Sheet1', 'C3', '=SUMIF(A1:A3,"=5",B1:B3)'),
    set('Sheet1', 'C4', '=SUMIF(A1:A3,"яблоко",B1:B3)'),
  ]);
  assert.equal(b.display('Sheet1!C1'), '6');
  assert.equal(b.display('Sheet1!C2'), '1');
  assert.equal(b.display('Sheet1!C3'), '1');
  assert.equal(b.display('Sheet1!C4'), '0');
});

test('SUMIF: <> верно для другого типа, пустые и ошибки не подходят никогда', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '5'),
    set('Sheet1', 'A2', 'x'),
    set('Sheet1', 'A3', 'TRUE'),
    set('Sheet1', 'A4', '=1/0'),
    set('Sheet1', 'B1', '1'),
    set('Sheet1', 'B2', '2'),
    set('Sheet1', 'B3', '4'),
    set('Sheet1', 'B4', '=1/0'),
    set('Sheet1', 'B5', '16'),
    set('Sheet1', 'C1', '=SUMIF(A1:A5,"<>5",B1:B5)'),
    set('Sheet1', 'C2', '=SUMIF(A1:A5,"<10",B1:B5)'),
  ]);
  assert.equal(b.display('Sheet1!C1'), '6');
  assert.equal(b.display('Sheet1!C2'), '1');
});

test('SUMIF: пустое условие — ноль, пустой остаток — пустой текст', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '0'),
    set('Sheet1', 'A2', ''),
    set('Sheet1', 'A3', "'"),
    set('Sheet1', 'A4', '5'),
    set('Sheet1', 'B1', '1'),
    set('Sheet1', 'B2', '2'),
    set('Sheet1', 'B3', '4'),
    set('Sheet1', 'B4', '8'),
    set('Sheet1', 'C1', '=SUMIF(A1:A4,"",B1:B4)'),
  ]);
  assert.equal(b.display('Sheet1!C1'), '1');

  const c = createBook();
  c.apply([
    set('Sheet1', 'A1', "'"),
    set('Sheet1', 'A2', "'a"),
    set('Sheet1', 'A3', '5'),
    set('Sheet1', 'B1', '1'),
    set('Sheet1', 'B2', '2'),
    set('Sheet1', 'B3', '4'),
    set('Sheet1', 'C1', '=SUMIF(A1:A3,"<>",B1:B3)'),
  ]);
  assert.equal(c.display('Sheet1!C1'), '6');
});

test('SUMIF: ошибка на подошедшем месте — результат, на неподошедшем и в где — нет', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '1'),
    set('Sheet1', 'A2', '2'),
    set('Sheet1', 'B1', '10'),
    set('Sheet1', 'B2', '=1/0'),
    set('Sheet1', 'C1', '=SUMIF(A1:A2,1,B1:B2)'),
    set('Sheet1', 'C2', '=SUMIF(A1:A2,2,B1:B2)'),
  ]);
  assert.equal(b.display('Sheet1!C1'), '10');
  assert.equal(b.display('Sheet1!C2'), '#DIV/0!');

  const c = createBook();
  c.apply([
    set('Sheet1', 'A1', '=1/0'),
    set('Sheet1', 'A2', '1'),
    set('Sheet1', 'B1', '=1/0'),
    set('Sheet1', 'B2', '5'),
    set('Sheet1', 'C1', '=SUMIF(A1:A2,1,B1:B2)'),
  ]);
  assert.equal(c.display('Sheet1!C1'), '5');
});

test('SUMIF: размеры где и что совпадают, иначе #VALUE!; не-диапазон — #VALUE!', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '2'),
    set('Sheet1', 'B1', '10'), set('Sheet1', 'B2', '20'), set('Sheet1', 'B3', '30'),
    set('Sheet1', 'C1', '=SUMIF(A1:A2,1,B1:B3)'),
    set('Sheet1', 'C2', '=SUMIF(5,1)'),
    set('Sheet1', 'C3', '=SUMIF(A1:A2,1,5)'),
  ]);
  assert.equal(b.display('Sheet1!C1'), '#VALUE!');
  assert.equal(b.display('Sheet1!C2'), '#VALUE!');
  assert.equal(b.display('Sheet1!C3'), '#VALUE!');
});

test('SUMIF: только числа из что, точная сумма итога, имена диапазонов и одиночная ссылка', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '1'), set('Sheet1', 'A3', '1'),
    set('Sheet1', 'B1', '999999999999999999'), set('Sheet1', 'B2', '1'), set('Sheet1', 'B3', '-1'),
    set('Sheet1', 'C1', '=SUMIF(A1:A3,1,B1:B3)'),
    set('Sheet1', 'D1', 'x'), set('Sheet1', 'D2', 'TRUE'),
    set('Sheet1', 'E1', '=SUMIF(A1:A2,1,D1:D2)'),
    { op: 'defineName', name: 'W', ref: 'Sheet1!A1:A3' },
    { op: 'defineName', name: 'S', ref: 'Sheet1!B1:B3' },
    set('Sheet1', 'F1', '=SUMIF(W,">=1",S)'),
    set('Sheet1', 'F2', '=SUMIF(A1,1,B1)'),
  ]);
  assert.equal(b.display('Sheet1!C1'), '999999999999999999');
  assert.equal(b.display('Sheet1!E1'), '0');
  assert.equal(b.display('Sheet1!F1'), '999999999999999999');
  assert.equal(b.display('Sheet1!F2'), '999999999999999999');
});

test('SUMIF: сравнение текста и логических по остатку критерия', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', 'a'), set('Sheet1', 'A2', 'b'), set('Sheet1', 'A3', 'c'),
    set('Sheet1', 'B1', '1'), set('Sheet1', 'B2', '2'), set('Sheet1', 'B3', '4'),
    set('Sheet1', 'C1', '=SUMIF(A1:A3,">a",B1:B3)'),
    set('Sheet1', 'C2', '=SUMIF(A1:A3,"<c",B1:B3)'),
    set('Sheet1', 'C3', '=SUMIF(A1:A3,"<>b",B1:B3)'),
    set('Sheet1', 'D1', 'TRUE'), set('Sheet1', 'D2', 'FALSE'),
    set('Sheet1', 'E1', '8'), set('Sheet1', 'E2', '16'),
    set('Sheet1', 'F1', '=SUMIF(D1:D2,"=true",E1:E2)'),
    set('Sheet1', 'F2', '=SUMIF(D1:D2,"<>true",E1:E2)'),
  ]);
  assert.equal(b.display('Sheet1!C1'), '6');
  assert.equal(b.display('Sheet1!C2'), '3');
  assert.equal(b.display('Sheet1!C3'), '5');
  assert.equal(b.display('Sheet1!F1'), '8');
  assert.equal(b.display('Sheet1!F2'), '16');
});

test('MATCH: первая равная по типу и значению, пустой x — ноль', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '1'),
    set('Sheet1', 'A2', "'1"),
    set('Sheet1', 'A3', 'TRUE'),
    set('Sheet1', 'B1', '=MATCH(1,A1:A3)'),
    set('Sheet1', 'B2', '=MATCH("1",A1:A3)'),
    set('Sheet1', 'B3', '=MATCH(TRUE,A1:A3)'),
    set('Sheet1', 'C1', ''),
    set('Sheet1', 'D1', "'0"),
    set('Sheet1', 'D2', '0'),
    set('Sheet1', 'D3', '5'),
    set('Sheet1', 'B4', '=MATCH(C1,D1:D3)'),
    set('Sheet1', 'B5', '=MATCH(1,D1:D3)'),
    set('Sheet1', 'E1', '5'), set('Sheet1', 'E2', '5'),
    set('Sheet1', 'B6', '=MATCH(5,E1:E2)'),
  ]);
  assert.equal(b.display('Sheet1!B1'), '1');
  assert.equal(b.display('Sheet1!B2'), '2');
  assert.equal(b.display('Sheet1!B3'), '3');
  assert.equal(b.display('Sheet1!B4'), '2');
  assert.equal(b.display('Sheet1!B5'), '#N/A');
  assert.equal(b.display('Sheet1!B6'), '1');
});

test('MATCH: ошибки пропускаются, одна строка/столбец, не нашлось — #N/A', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '=1/0'),
    set('Sheet1', 'A2', '5'),
    set('Sheet1', 'B1', '1'),
    set('Sheet1', 'B2', '2'),
    set('Sheet1', 'C1', '=MATCH(5,A1:A2)'),
    set('Sheet1', 'C2', '=MATCH(2,A1:C1)'),
    set('Sheet1', 'C3', '=MATCH(1,A1:B2)'),
    set('Sheet1', 'C4', '=MATCH(1,5)'),
    set('Sheet1', 'C5', '=MATCH(99,A1:A2)'),
    set('Sheet1', 'C6', '=MATCH(1/0,A1:A2)'),
    { op: 'defineName', name: 'RNG', ref: 'Sheet1!A1:A2' },
    set('Sheet1', 'C7', '=MATCH(5,RNG)'),
  ]);
  assert.equal(b.display('Sheet1!C1'), '2');
  assert.equal(b.display('Sheet1!C2'), '3');
  assert.equal(b.display('Sheet1!C3'), '#VALUE!');
  assert.equal(b.display('Sheet1!C4'), '#VALUE!');
  assert.equal(b.display('Sheet1!C5'), '#N/A');
  assert.equal(b.display('Sheet1!C6'), '#DIV/0!');
  assert.equal(b.display('Sheet1!C7'), '2');
});

test('INDEX: строка/столбец с 1, столбец по умолчанию 1, значения и пустая ячейка', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '2'),
    set('Sheet1', 'A2', '3'), set('Sheet1', 'B2', '4'),
    set('Sheet1', 'A3', '5'), set('Sheet1', 'B3', '6'),
    set('Sheet1', 'C1', '=INDEX(A1:B3,2,2)'),
    set('Sheet1', 'C2', '=INDEX(A1:B3,3,1)'),
    set('Sheet1', 'C3', '=INDEX(A1:A3,2)'),
    set('Sheet1', 'C4', '=INDEX(A1:B1,1,2)'),
    set('Sheet1', 'C5', '=INDEX(A1:B1,1)'),
    set('Sheet1', 'C6', '=INDEX(E1:E1,1,1)'),
    { op: 'defineName', name: 'R', ref: 'Sheet1!A1:B3' },
    set('Sheet1', 'C7', '=INDEX(R,2,1)'),
  ]);
  assert.equal(b.display('Sheet1!C1'), '4');
  assert.equal(b.display('Sheet1!C2'), '5');
  assert.equal(b.display('Sheet1!C3'), '3');
  assert.equal(b.display('Sheet1!C4'), '2');
  assert.equal(b.display('Sheet1!C5'), '1');
  assert.deepEqual(b.get('Sheet1!C6'), { input: '=INDEX(E1:E1,1,1)', type: 'number', value: '0' });
  assert.equal(b.display('Sheet1!C7'), '3');
});

test('INDEX: не целое или вне диапазона — #REF!, не-диапазон — #VALUE!, ошибка ячейки', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '2'),
    set('Sheet1', 'A2', '=1/0'), set('Sheet1', 'B2', '4'),
    set('Sheet1', 'C1', '=INDEX(A1:B2,0,1)'),
    set('Sheet1', 'C2', '=INDEX(A1:B2,3,1)'),
    set('Sheet1', 'C3', '=INDEX(A1:B2,1,0)'),
    set('Sheet1', 'C4', '=INDEX(A1:B2,1,3)'),
    set('Sheet1', 'C5', '=INDEX(A1:B2,1.5,1)'),
    set('Sheet1', 'C6', '=INDEX(5,1)'),
    set('Sheet1', 'C7', '=INDEX(A2:A2,1,1)'),
    set('Sheet1', 'C8', '=INDEX(A1:B2,-1,1)'),
  ]);
  assert.equal(b.display('Sheet1!C1'), '#REF!');
  assert.equal(b.display('Sheet1!C2'), '#REF!');
  assert.equal(b.display('Sheet1!C3'), '#REF!');
  assert.equal(b.display('Sheet1!C4'), '#REF!');
  assert.equal(b.display('Sheet1!C5'), '#REF!');
  assert.equal(b.display('Sheet1!C6'), '#VALUE!');
  assert.equal(b.display('Sheet1!C7'), '#DIV/0!');
  assert.equal(b.display('Sheet1!C8'), '#REF!');
});
