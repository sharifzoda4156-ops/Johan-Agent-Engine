import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compareCodePoints,
  decDiv,
  decMul,
  decRound,
  formatDecimal,
  parseDecimalString,
  parseJsonNumber,
  SCALE,
} from '../src/decimal.js';
import {
  formatSheetName,
  isIdentifier,
  isValidName,
  isValidSheetName,
  parseAddress,
  parseQualifiedRef,
} from '../src/address.js';
import { formatFormula, parse } from '../src/parser.js';
import { rewriteAst, rewriteNameRef } from '../src/rewrite.js';
import { compareValues, parseLiteralInput, textVal, numVal, boolVal, EMPTY } from '../src/values.js';

test('decimal: точность, округление половина от нуля, пределы и обычная запись', () => {
  const a = parseDecimalString('0.1').value;
  const b = parseDecimalString('0.2').value;
  assert.equal(formatDecimal(a + b), '0.3');

  assert.equal(formatDecimal(parseDecimalString('-0.0000000000000').value), '0');
  assert.equal(formatDecimal(parseDecimalString('1000000000000').value), '1000000000000');
  assert.equal(formatDecimal(parseDecimalString('0.000001000').value), '0.000001');
  assert.equal(formatDecimal(parseDecimalString('-2.50').value), '-2.5');

  // Округление 13-го знака: половина от нуля
  assert.equal(formatDecimal(parseDecimalString('0.0000000000005').value), '0.000000000001');
  assert.equal(formatDecimal(parseDecimalString('-0.0000000000005').value), '-0.000000000001');
  assert.equal(formatDecimal(parseDecimalString('0.000000000000499999').value), '0');

  // Граница < 10^18
  assert.equal(parseDecimalString('999999999999999999.999999999999').ok, true);
  assert.equal(parseDecimalString('999999999999999999.9999999999995').ok, false);
  assert.equal(parseDecimalString('1000000000000000000').ok, false);
  assert.equal(parseDecimalString('-1000000000000000000').ok, false);

  // Умножение, деление, ROUND
  assert.equal(formatDecimal(decDiv(SCALE, 3n * SCALE)), '0.333333333333');
  assert.equal(formatDecimal(decDiv(2n * SCALE, 3n * SCALE)), '0.666666666667');
  assert.equal(formatDecimal(decDiv(-2n * SCALE, 3n * SCALE)), '-0.666666666667');
  assert.equal(decDiv(SCALE, 0n), null);
  assert.equal(formatDecimal(decMul(parseDecimalString('0.0000005').value, parseDecimalString('0.000001').value)), '0.000000000001');
  assert.equal(formatDecimal(decRound(parseDecimalString('-2.5').value, 0n)), '-3');
  assert.equal(formatDecimal(decRound(parseDecimalString('125').value, -1n * SCALE)), '130');
  assert.equal(decRound(SCALE, 13n * SCALE), null);
  assert.equal(decRound(SCALE, -13n * SCALE), null);
  assert.equal(decRound(SCALE, parseDecimalString('1.5').value), null);

  // parseJsonNumber (научная запись, -0, предел)
  assert.equal(formatDecimal(parseJsonNumber(1e-7).value), '0.0000001');
  assert.equal(formatDecimal(parseJsonNumber(5e-13).value), '0.000000000001');
  assert.equal(formatDecimal(parseJsonNumber(-0).value), '0');
  assert.equal(parseJsonNumber(1e18).ok, false);
});

test('code points comparison vs UTF-16', () => {
  // 😀 (U+1F600) > \uFF00 (U+FF00) по кодовым точкам, но меньше по UTF-16
  assert.ok(compareCodePoints('😀', '\uFF00') > 0);
  assert.ok(compareValues(textVal('😀'), textVal('\uFF00')) > 0);
  // Порядок типов: number < text < bool; empty приводится ко второй стороне
  assert.ok(compareValues(numVal(100n * SCALE), textVal('0')) < 0);
  assert.ok(compareValues(textVal('zzz'), boolVal(false)) < 0);
  assert.equal(compareValues(EMPTY, numVal(0n)), 0);
  assert.equal(compareValues(EMPTY, textVal('')), 0);
  assert.equal(compareValues(EMPTY, boolVal(false)), 0);
  assert.equal(compareValues(EMPTY, EMPTY), 0);
});

test('идентификаторы, имена листов и адресов', () => {
  assert.equal(isIdentifier('Sheet1'), true);
  assert.equal(isIdentifier('Настройки'), true);
  assert.equal(isIdentifier('А1'), true); // кириллическая А
  assert.equal(isIdentifier('ABCD1'), true); // 4 латинские буквы
  assert.equal(isIdentifier('A1_x'), true);
  assert.equal(isIdentifier('A1'), false);
  assert.equal(isIdentifier('ZZ100'), false);
  assert.equal(isIdentifier('AAA1'), false);
  assert.equal(isIdentifier('S1'), false);

  assert.equal(isValidName('TAX'), true);
  assert.equal(isValidName('true'), false);
  assert.equal(isValidName('FALSE'), false);
  assert.equal(isValidName('A1'), false);

  assert.equal(isValidSheetName('Мой лист'), true);
  assert.equal(isValidSheetName(''), false);
  assert.equal(isValidSheetName('a\nb'), false);
  assert.equal(isValidSheetName('x'.repeat(64)), true);
  assert.equal(isValidSheetName('x'.repeat(65)), false);
  assert.equal(isValidSheetName('😀'.repeat(64)), true);
  assert.equal(isValidSheetName('😀'.repeat(65)), false);

  assert.equal(formatSheetName('Sheet1'), 'Sheet1');
  assert.equal(formatSheetName('S1'), "'S1'");
  assert.equal(formatSheetName("a'b"), "'a''b'");
  assert.deepEqual(parseAddress("'a''b'!b2"), { sheet: "a'b", addr: 'B2', r: 2, c: 2 });
  assert.throws(() => parseAddress('Sheet1!$A$1'), { code: 'VALIDATION' });
  assert.throws(() => parseAddress('S1!A1'), { code: 'VALIDATION' });
  assert.equal(parseQualifiedRef("'A!B'!C3:A1", { allowRange: true }).sheet, 'A!B');
});

test('ввод по разделу 2', () => {
  assert.deepEqual(parseLiteralInput(''), EMPTY);
  assert.deepEqual(parseLiteralInput("'5"), textVal('5'));
  assert.deepEqual(parseLiteralInput("'=1+1"), textVal('=1+1'));
  assert.deepEqual(parseLiteralInput("'"), textVal(''));
  assert.deepEqual(parseLiteralInput('1e3'), textVal('1e3'));
  assert.deepEqual(parseLiteralInput(' 5'), textVal(' 5'));
  assert.deepEqual(parseLiteralInput('true'), boolVal(true));
  assert.deepEqual(parseLiteralInput('FaLsE'), boolVal(false));
  assert.equal(parseLiteralInput('+005.10').type, 'number');
  assert.equal(formatDecimal(parseLiteralInput('+005.10').value), '5.1');
  assert.throws(() => parseLiteralInput('1000000000000000000'), { code: 'VALIDATION' });
});

test('парсер и канонический вид формул, лимиты и арность', () => {
  assert.equal(formatFormula(parse('= sum( b$3 : $a1 ) + 001.50')), '=SUM($A1:B$3)+1.5');
  assert.equal(formatFormula(parse("='Sheet1'!a1 + 'Мой лист'!b2")), "=Sheet1!A1+'Мой лист'!B2");
  assert.equal(formatFormula(parse("='S1'!a1")), "='S1'!A1");
  assert.equal(formatFormula(parse('="a""b" & true & false')), '="a""b"&TRUE&FALSE');
  assert.equal(formatFormula(parse('=((A1)+(B2))')), '=((A1)+(B2))');
  assert.equal(formatFormula(parse('=#REF!+1')), '=#REF!+1');

  // За краем листа и неверные адреса -> BAD_FORMULA
  assert.throws(() => parse('=A0'), { code: 'BAD_FORMULA' });
  assert.throws(() => parse('=A100001'), { code: 'BAD_FORMULA' });
  assert.throws(() => parse('=AAA1'), { code: 'BAD_FORMULA' });
  assert.throws(() => parse('=S1!A1'), { code: 'BAD_FORMULA' });
  assert.throws(() => parse('=1000000000000000000'), { code: 'BAD_FORMULA' });

  // Арность известных функций
  assert.throws(() => parse('=SUM()'), { code: 'BAD_FORMULA' });
  assert.throws(() => parse('=IF(1)'), { code: 'BAD_FORMULA' });
  assert.throws(() => parse('=IF(1,2,3,4)'), { code: 'BAD_FORMULA' });
  assert.throws(() => parse('=IFERROR(1)'), { code: 'BAD_FORMULA' });
  assert.throws(() => parse('=MATCH(1,A1:A5,0)'), { code: 'BAD_FORMULA' });
  assert.throws(() => parse('=INDEX(A1:A5)'), { code: 'BAD_FORMULA' });
  assert.equal(formatFormula(parse('=UNKNOWN_FN()')), '=UNKNOWN_FN()');

  // Лимиты: длина 8192 и глубина 64, длинная цепочка 1+1+... допустима
  const longChain = `=${'1+'.repeat(4000)}1`; // 8002 символа
  assert.equal(formatFormula(parse(longChain)), longChain);
  assert.throws(() => parse(`=${'1+'.repeat(4100)}1`), { code: 'BAD_FORMULA' });

  const depth64 = `=${'('.repeat(64)}1${')'.repeat(64)}`;
  assert.equal(formatFormula(parse(depth64)), depth64);
  assert.throws(() => parse(`=${'('.repeat(65)}1${')'.repeat(65)}`), { code: 'BAD_FORMULA' });

  const unary64 = `=${'-'.repeat(64)}1`;
  assert.equal(formatFormula(parse(unary64)), unary64);
  assert.throws(() => parse(`=${'-'.repeat(65)}1`), { code: 'BAD_FORMULA' });
});

test('AST-переписчик ссылок: строки, кавычки, диапазоны, move, copy', () => {
  // Жалоба 2: строка "A5" не трогается, ссылка на 'Мой лист' не двигается при вставке в Sheet1
  const ast = parse(`=CONCAT("A5", 'Мой лист'!A5, A5)`);
  const res = rewriteAst(ast, 'Sheet1', 'Sheet1', { op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(formatFormula(res.ast), `=CONCAT("A5",'Мой лист'!A5,A6)`);

  // Диапазон: вставка внутрь растит, перед первой сдвигает, сразу после последней не меняет
  const r1 = rewriteAst(parse('=SUM(A2:A4)'), 'Sheet1', 'Sheet1', { op: 'insertRows', sheet: 'Sheet1', at: 2, count: 2 });
  assert.equal(formatFormula(r1.ast), '=SUM(A4:A6)');
  assert.equal(r1.sizeChanged, false);

  const r2 = rewriteAst(parse('=SUM(A2:A4)'), 'Sheet1', 'Sheet1', { op: 'insertRows', sheet: 'Sheet1', at: 3, count: 2 });
  assert.equal(formatFormula(r2.ast), '=SUM(A2:A6)');
  assert.equal(r2.sizeChanged, true);

  const r3 = rewriteAst(parse('=SUM(A2:A4)'), 'Sheet1', 'Sheet1', { op: 'insertRows', sheet: 'Sheet1', at: 5, count: 2 });
  assert.equal(formatFormula(r3.ast), '=SUM(A2:A4)');
  assert.equal(r3.changed, false);

  // Удаление: сжимает или #REF!
  const d1 = rewriteAst(parse('=SUM(A2:A5)+A3'), 'Sheet1', 'Sheet1', { op: 'deleteRows', sheet: 'Sheet1', at: 3, count: 2 });
  assert.equal(formatFormula(d1.ast), '=SUM(A2:A3)+#REF!');

  // copy: относительные сдвигаются, $ нет, углы снова нормализуются
  const c1 = rewriteAst(parse('=SUM(A$3:$B5)'), 'Sheet1', 'Sheet1', { op: 'copy', dr: -3, dc: 1 });
  assert.equal(formatFormula(c1.ast), '=SUM(B2:$B$3)');
  const c2 = rewriteAst(parse('=SUM(A$3:$B5)'), 'Sheet1', 'Sheet1', { op: 'copy', dr: -3, dc: 2 });
  assert.equal(formatFormula(c2.ast), '=SUM($B2:C$3)');

  // move: добавление имени листа только при необходимости
  const m1 = rewriteAst(parse('=A1+B1'), 'Sheet1', 'Sheet2', {
    op: 'move',
    from: { sheet: 'Sheet1', r1: 1, c1: 1, r2: 1, c2: 1 },
    to: { sheet: 'Sheet2', r: 1, c: 1 },
  });
  assert.equal(formatFormula(m1.ast), '=A1+Sheet1!B1');

  // Имя с #REF!
  const nr = rewriteNameRef('Sheet1!$A$2', { op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 });
  assert.equal(nr.refStr, '#REF!');
});
