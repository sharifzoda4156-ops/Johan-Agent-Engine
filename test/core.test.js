import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';
import { parse, renderFormula } from '../src/parser.js';

const set = (at, input) => ({ op: 'set', at, input });

test('точные числа и обычная запись', () => {
  const book = createBook();
  book.apply([
    set('Sheet1!A1', '=0.1+0.2'),
    set('Sheet1!A2', '=10/3'),
    set('Sheet1!A3', '=999999999999999999+1'),
    set('Sheet1!A4', '=1/0'),
    set('Sheet1!A5', '=ROUND(2.345,2)'),
    set('Sheet1!A6', '=ROUND(123.45,-1)'),
    set('Sheet1!A7', '=0.000001'),
    set('Sheet1!A8', '=-0'),
  ]);
  assert.equal(book.display('Sheet1!A1'), '0.3');
  assert.equal(book.get('Sheet1!A1').value, '0.3');
  assert.equal(book.display('Sheet1!A2'), '3.333333333333');
  assert.equal(book.display('Sheet1!A3'), '#NUM!');
  assert.equal(book.display('Sheet1!A4'), '#DIV/0!');
  assert.equal(book.display('Sheet1!A5'), '2.35');
  assert.equal(book.display('Sheet1!A6'), '120');
  assert.equal(book.display('Sheet1!A7'), '0.000001');
  assert.equal(book.display('Sheet1!A8'), '0');
});

test('ввод: числа, логика, текст и апостроф', () => {
  const book = createBook();
  book.apply([
    set('Sheet1!A1', '+007.50'),
    set('Sheet1!A2', ' 5'),
    set('Sheet1!A3', '1e3'),
    set('Sheet1!A4', 'true'),
    set('Sheet1!A5', "'=1+1"),
    set('Sheet1!A6', "'"),
    set('Sheet1!A7', '1.1234567890125'),
  ]);
  assert.deepEqual(book.get('Sheet1!A1'), { input: '+007.50', type: 'number', value: '7.5' });
  assert.deepEqual(book.get('Sheet1!A2'), { input: ' 5', type: 'text', value: ' 5' });
  assert.deepEqual(book.get('Sheet1!A3'), { input: '1e3', type: 'text', value: '1e3' });
  assert.deepEqual(book.get('Sheet1!A4'), { input: 'true', type: 'bool', value: true });
  assert.deepEqual(book.get('Sheet1!A5'), { input: "'=1+1", type: 'text', value: '=1+1' });
  assert.deepEqual(book.get('Sheet1!A6'), { input: "'", type: 'text', value: '' });
  assert.equal(book.display('Sheet1!A7'), '1.123456789013');
  assert.throws(() => book.apply(set('Sheet1!A8', '1000000000000000000')), { code: 'VALIDATION' });
  book.apply(set('Sheet1!A8', '5'));
  book.apply(set('Sheet1!A8', ''));
  assert.deepEqual(book.get('Sheet1!A8'), { input: '', type: 'empty', value: null });
});

test('каноническая запись формул, $ и скобки', () => {
  assert.equal(renderFormula(parse('= sum( a1 : b$3 )')), '=SUM(A1:B$3)');
  assert.equal(renderFormula(parse("='Мой лист'!B$3:$A1")), "='Мой лист'!$A1:B$3");
  assert.equal(renderFormula(parse('=((a$1))')), '=((A$1))');
  assert.equal(renderFormula(parse('=Sheet1!a1')), '=Sheet1!A1');
  assert.equal(renderFormula(parse('="a""b"')), '="a""b"');
  assert.equal(renderFormula(parse('=1.50')), '=1.5');
  assert.throws(() => parse('=1e3'), { code: 'BAD_FORMULA' });
  assert.throws(() => parse('=A100001'), { code: 'BAD_FORMULA' });
  assert.throws(() => parse('=AAA1'), { code: 'BAD_FORMULA' });
  assert.throws(() => parse('=1+'), { code: 'BAD_FORMULA' });
  assert.throws(() => parse('=SUM()'), { code: 'BAD_FORMULA' });
});

test('глубина и длина формулы', () => {
  const book = createBook();
  book.apply(set('Sheet1!A1', `=${'('.repeat(64)}1${')'.repeat(64)}`));
  assert.equal(book.display('Sheet1!A1'), '1');
  assert.throws(() => book.apply(set('Sheet1!A1', `=${'('.repeat(65)}1${')'.repeat(65)}`)), { code: 'BAD_FORMULA' });
  const long = `=1${'+1'.repeat(4000)}`;
  book.apply(set('Sheet1!A2', long));
  assert.equal(book.display('Sheet1!A2'), '4001');
  assert.throws(() => book.apply(set('Sheet1!A2', `=${'1+'.repeat(4100)}1`)), { code: 'BAD_FORMULA' });
});

test('функции, условия, ошибки и сравнения', () => {
  const book = createBook();
  book.apply([
    set('Sheet1!A1', '0.1'),
    set('Sheet1!A2', '0.2'),
    set('Sheet1!A3', 'text'),
    set('Sheet1!B1', '=SUM(A1:A2)'),
    set('Sheet1!B2', '=MIN(A1:A2)'),
    set('Sheet1!B3', '=MAX(A1:A2)'),
    set('Sheet1!B4', '=AVERAGE(A1:A2)'),
    set('Sheet1!B5', '=COUNT(A1:A3)'),
    set('Sheet1!B6', '=IF(TRUE,5,1/0)'),
    set('Sheet1!B7', '=IFERROR(1/0,4)'),
    set('Sheet1!B8', '=AND(1,TRUE)'),
    set('Sheet1!B9', '=OR(0,2)'),
    set('Sheet1!B10', '=NOT(0)'),
    set('Sheet1!B11', '=ROUND(1.5,0)'),
    set('Sheet1!B12', '=ABS(-2.5)'),
    set('Sheet1!B13', '=LEN("😀a")'),
    set('Sheet1!B14', '=CONCAT("a",1,TRUE)'),
    set('Sheet1!B15', '=1<"1"'),
    set('Sheet1!B16', '=A999=FALSE'),
    set('Sheet1!B17', '=COUNT(1/0,2)'),
    set('Sheet1!B18', '=AVERAGE("x")'),
  ]);
  assert.equal(book.display('Sheet1!B1'), '0.3');
  assert.equal(book.display('Sheet1!B2'), '0.1');
  assert.equal(book.display('Sheet1!B3'), '0.2');
  assert.equal(book.display('Sheet1!B4'), '0.15');
  assert.equal(book.display('Sheet1!B5'), '2');
  assert.equal(book.display('Sheet1!B6'), '5');
  assert.equal(book.display('Sheet1!B7'), '4');
  assert.equal(book.display('Sheet1!B8'), 'TRUE');
  assert.equal(book.display('Sheet1!B9'), 'TRUE');
  assert.equal(book.display('Sheet1!B10'), 'TRUE');
  assert.equal(book.display('Sheet1!B11'), '2');
  assert.equal(book.display('Sheet1!B12'), '2.5');
  assert.equal(book.display('Sheet1!B13'), '2');
  assert.equal(book.display('Sheet1!B14'), 'a1TRUE');
  assert.equal(book.display('Sheet1!B15'), 'TRUE');
  assert.equal(book.display('Sheet1!B16'), 'TRUE');
  assert.equal(book.display('Sheet1!B17'), '1');
  assert.equal(book.display('Sheet1!B18'), '#VALUE!');
});

test('SUMIF, MATCH, INDEX', () => {
  const book = createBook();
  book.apply([
    set('Sheet1!A1', '1'), set('Sheet1!A2', '2'), set('Sheet1!A3', '3'), set('Sheet1!A4', 'x'),
    set('Sheet1!B1', '10'), set('Sheet1!B2', '20'), set('Sheet1!B3', '30'), set('Sheet1!B4', '40'),
    set('Sheet1!C1', '=SUMIF(A1:A4,">=2",B1:B4)'),
    set('Sheet1!C2', '=SUMIF(A1:A4,"<>2",B1:B4)'),
    set('Sheet1!C3', '=SUMIF(A1:A4,2,B1:B4)'),
    set('Sheet1!C4', '=SUMIF(A1:A4,">0")'),
    set('Sheet1!C5', '=MATCH(3,A1:A4)'),
    set('Sheet1!C6', '=MATCH("x",A1:A4)'),
    set('Sheet1!C7', '=MATCH(9,A1:A4)'),
    set('Sheet1!C8', '=INDEX(B1:B4,3)'),
    set('Sheet1!C9', '=INDEX(B1:B4,5)'),
  ]);
  assert.equal(book.display('Sheet1!C1'), '50');
  assert.equal(book.display('Sheet1!C2'), '80');
  assert.equal(book.display('Sheet1!C3'), '20');
  assert.equal(book.display('Sheet1!C4'), '6');
  assert.equal(book.display('Sheet1!C5'), '3');
  assert.equal(book.display('Sheet1!C6'), '4');
  assert.equal(book.display('Sheet1!C7'), '#N/A');
  assert.equal(book.display('Sheet1!C8'), '30');
  assert.equal(book.display('Sheet1!C9'), '#REF!');
});

test('циклы и выход из них', () => {
  const calls = [];
  const book = createBook({ onEvaluate: (s, a) => calls.push(`${s}!${a}`) });
  book.apply([
    set('Sheet1!A1', '=B1+1'),
    set('Sheet1!B1', '=A1+1'),
    set('Sheet1!C1', '=IFERROR(A1,42)'),
    set('Sheet1!D1', '=IF(TRUE,1,B1)'),
  ]);
  assert.equal(book.display('Sheet1!A1'), '#CYCLE!');
  assert.equal(book.display('Sheet1!B1'), '#CYCLE!');
  assert.equal(book.display('Sheet1!C1'), '42');
  assert.equal(book.display('Sheet1!D1'), '1');
  calls.length = 0;
  book.apply(set('Sheet1!B1', '5'));
  assert.equal(book.display('Sheet1!A1'), '6');
  assert.equal(book.display('Sheet1!C1'), '6');
  assert.deepEqual(calls.sort(), ['Sheet1!A1', 'Sheet1!C1', 'Sheet1!D1']);
});

test('пересчёт только нужных формул и не больше раза', () => {
  const calls = [];
  const book = createBook({ onEvaluate: (s, a) => calls.push(a) });
  book.apply([
    set('Sheet1!A1', '1'), set('Sheet1!B1', '=A1+1'),
    set('Sheet1!C1', '=B1+1'), set('Sheet1!D1', '=1+1'),
  ]);
  calls.length = 0;
  book.apply(set('Sheet1!A1', '2'));
  assert.deepEqual(calls, ['B1', 'C1']);
  calls.length = 0;
  book.apply([set('Sheet1!A1', '3'), set('Sheet1!A1', '2')]);
  assert.deepEqual(calls, []);
  calls.length = 0;
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.deepEqual(calls, []);
  assert.equal(book.display('Sheet1!B2'), '3');
  calls.length = 0;
  book.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'Лист' });
  assert.deepEqual(calls, []);
  assert.equal(book.display('Лист!C2'), '4');
});

test('вставка и удаление не трогают строки и чужие листы', () => {
  const book = createBook();
  book.apply([
    set('Sheet1!A1', '="A5"'), set('Sheet1!A2', '5'),
    { op: 'addSheet', name: 'Мой лист' }, set("'Мой лист'!A1", '7'),
    set('Sheet1!A3', "='Мой лист'!A1"),
  ]);
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(book.get('Sheet1!A2').input, '="A5"');
  assert.equal(book.get('Sheet1!A4').input, "='Мой лист'!A1");
  assert.equal(book.display('Sheet1!A4'), '7');
  assert.equal(book.get("'Мой лист'!A1").value, '7');
  book.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(book.get('Sheet1!A1').input, '="A5"');
  assert.equal(book.display('Sheet1!A3'), '7');
});
