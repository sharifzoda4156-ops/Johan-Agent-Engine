import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';
import { set, at } from './spec-helpers.js';

function setFormula(b, input, cell = 'A1', sheet = 'Sheet1') {
  const r = b.apply(set(sheet, cell, input));
  return { input: b.get(at(sheet, cell)).input, op: r.ops[0].input };
}

test('приоритеты и левая ассоциативность операторов', () => {
  const b = createBook();
  assert.equal(b.display('Sheet1!A1'), '');
  b.apply([
    set('Sheet1', 'A1', '=1+2*3'),
    set('Sheet1', 'A2', '=10-2-3'),
    set('Sheet1', 'A3', '=20/4/2'),
    set('Sheet1', 'A4', '=1&2&3'),
    set('Sheet1', 'A5', '=-2*3'),
    set('Sheet1', 'A6', '=2*-3'),
    set('Sheet1', 'A7', '=--2'),
    set('Sheet1', 'A8', '=-(1+2)'),
  ]);
  assert.equal(b.display('Sheet1!A1'), '7');
  assert.equal(b.display('Sheet1!A2'), '5');
  assert.equal(b.display('Sheet1!A3'), '2.5');
  assert.equal(b.display('Sheet1!A4'), '123');
  assert.equal(b.display('Sheet1!A5'), '-6');
  assert.equal(b.display('Sheet1!A6'), '-6');
  assert.equal(b.display('Sheet1!A7'), '2');
  assert.equal(b.display('Sheet1!A8'), '-3');
});

test('сравнения слабее &, а & слабее +', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '="a"&"b"="ab"'),
    set('Sheet1', 'A2', '=1+1=2'),
  ]);
  assert.equal(b.display('Sheet1!A1'), 'TRUE');
  assert.equal(b.display('Sheet1!A2'), 'TRUE');
});

test('канонический вид: без пробелов, функции/адреса/логические заглавными', () => {
  const b = createBook();
  assert.equal(setFormula(b, '= sum( a1 : b2 ) + true ').input, '=SUM(A1:B2)+TRUE');
  assert.equal(setFormula(b, '=false&" a  b "').input, '=FALSE&" a  b "');
  assert.equal(setFormula(b, '=$a$1+b2').input, '=$A$1+B2');
  assert.equal(setFormula(b, '=unknownfn(1)').input, '=UNKNOWNFN(1)');
});

test('канонический вид: числа в обычной записи', () => {
  const b = createBook();
  assert.equal(setFormula(b, '=1.50+0.50').input, '=1.5+0.5');
  assert.equal(setFormula(b, '=1000000').input, '=1000000');
});

test('канонический вид: скобки и $ ровно там, где их поставили', () => {
  const b = createBook();
  assert.equal(setFormula(b, '=((1+2))*3').input, '=((1+2))*3');
  assert.equal(setFormula(b, '=-(1+2)').input, '=-(1+2)');
  assert.equal(setFormula(b, '=(1+2)*3').input, '=(1+2)*3');
  assert.equal(setFormula(b, '=$A$1+A$1+$A1').input, '=$A$1+A$1+$A1');
});

test('канонический вид: имя листа в апострофах только когда без них нельзя', () => {
  const b = createBook();
  assert.equal(setFormula(b, "='Sheet1'!A1").input, '=Sheet1!A1');
  assert.equal(setFormula(b, "='Лист'!A1").input, '=Лист!A1');
  assert.equal(setFormula(b, "='Мой лист'!A1").input, "='Мой лист'!A1");
  assert.equal(setFormula(b, "='Sheet_2'!A1").input, '=Sheet_2!A1');
  assert.equal(setFormula(b, "='B'!A1", 'A2').input, '=B!A1');
});

test('канонический вид: явное имя листа сохраняется', () => {
  const b = createBook();
  assert.equal(setFormula(b, '=Sheet1!A1').input, '=Sheet1!A1');
  assert.equal(setFormula(b, '=A1', 'A2').input, '=A1');
});

test('канонический вид: углы диапазона переставляются, $ остаётся при координате', () => {
  const b = createBook();
  assert.equal(setFormula(b, '=B$3:$A1').input, '=$A1:B$3');
  assert.equal(setFormula(b, '=C5:A2').input, '=A2:C5');
  assert.equal(setFormula(b, "='Мой лист'!C5:A2").input, "='Мой лист'!A2:C5");
});

test('апостроф в имени листа удваивается в формуле', () => {
  const b = createBook();
  b.apply([{ op: 'addSheet', name: "O'Brien" }]);
  const r = setFormula(b, "='O''Brien'!A1", 'A1', 'Sheet1');
  assert.equal(r.input, "='O''Brien'!A1");
  assert.equal(r.op, "='O''Brien'!A1");
});

test('строки в кавычках, удвоенная кавычка внутри', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '="a""b"'));
  assert.equal(b.display('Sheet1!A1'), 'a"b');
  assert.equal(b.get('Sheet1!A1').input, '="a""b"');
});

test('литерал #REF! и пустой результат формулы', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '=#REF!'), set('Sheet1', 'B1', '=B1')]);
  assert.equal(b.display('Sheet1!A1'), '#REF!');
  assert.equal(b.get('Sheet1!A1').type, 'error');
  b.apply(set('Sheet1', 'C1', '=C2'));
  assert.deepEqual(b.get('Sheet1!C1'), { input: '=C2', type: 'number', value: '0' });
  assert.equal(b.display('Sheet1!C1'), '0');
});

test('адреса за краем листа в формуле — BAD_FORMULA', () => {
  const b = createBook();
  for (const bad of ['=AAA1', '=A0', '=A100001', '=ZZ100001']) {
    assert.throws(() => b.apply(set('Sheet1', 'A1', bad)), (e) => e.code === 'BAD_FORMULA', bad);
  }
  b.apply(set('Sheet1', 'A1', '=ZZ100000'));
  assert.equal(b.display('Sheet1!A1'), '0');
});

test('формула длиной 8192 символа принимается, 8193 — BAD_FORMULA', () => {
  const b = createBook();
  const long = '=' + Array(4096).fill('1').join('+');
  assert.equal(long.length, 8192);
  b.apply(set('Sheet1', 'A1', long));
  assert.equal(b.display('Sheet1!A1'), '4096');
  const longer = '="' + 'a'.repeat(8190) + '"';
  assert.equal(longer.length, 8193);
  assert.throws(() => b.apply(set('Sheet1', 'A2', longer)), (e) => e.code === 'BAD_FORMULA');
});

test('вложенность 64 принимается, 65 — BAD_FORMULA (скобки)', () => {
  const b = createBook();
  const ok = '=' + '('.repeat(64) + '1' + ')'.repeat(64);
  b.apply(set('Sheet1', 'A1', ok));
  assert.equal(b.display('Sheet1!A1'), '1');
  const bad = '=' + '('.repeat(65) + '1' + ')'.repeat(65);
  assert.throws(() => b.apply(set('Sheet1', 'A2', bad)), (e) => e.code === 'BAD_FORMULA');
});

test('вложенность 64 принимается, 65 — BAD_FORMULA (вызовы)', () => {
  const b = createBook();
  const ok = '=' + 'SUM('.repeat(64) + '1' + ')'.repeat(64);
  b.apply(set('Sheet1', 'A1', ok));
  assert.equal(b.display('Sheet1!A1'), '1');
  const bad = '=' + 'SUM('.repeat(65) + '1' + ')'.repeat(65);
  assert.throws(() => b.apply(set('Sheet1', 'A2', bad)), (e) => e.code === 'BAD_FORMULA');
});

test('вложенность 64 принимается, 65 — BAD_FORMULA (унарные знаки)', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '=' + '-'.repeat(64) + '1'));
  assert.equal(b.display('Sheet1!A1'), '1');
  assert.throws(
    () => b.apply(set('Sheet1', 'A2', '=' + '-'.repeat(65) + '1')),
    (e) => e.code === 'BAD_FORMULA',
  );
});

test('длинная цепочка 1+1+... не считается вложенностью', () => {
  const b = createBook();
  const long = '=' + Array(4000).fill('1').join('+');
  b.apply(set('Sheet1', 'A1', long));
  assert.equal(b.display('Sheet1!A1'), '4000');
});

test('число в формуле вне предела — BAD_FORMULA', () => {
  const b = createBook();
  assert.throws(() => b.apply(set('Sheet1', 'A1', '=1000000000000000000')), (e) => e.code === 'BAD_FORMULA');
  assert.throws(() => b.apply(set('Sheet1', 'A2', '=1.5.2')), (e) => e.code === 'BAD_FORMULA');
});

test('неизвестная функция и неизвестное имя дают #NAME?', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '=FOO(1)'), set('Sheet1', 'A2', '=nope')]);
  assert.equal(b.display('Sheet1!A1'), '#NAME?');
  assert.equal(b.display('Sheet1!A2'), '#NAME?');
});

test('неверное число аргументов известной функции — BAD_FORMULA', () => {
  const b = createBook();
  for (const bad of ['=SUM()', '=ABS(1,2)', '=IF(1)', '=IF(1,2,3,4)', '=SUMIF(A1:A2)', '=MATCH(1)', '=INDEX(A1:B2)']) {
    assert.throws(() => b.apply(set('Sheet1', 'A1', bad)), (e) => e.code === 'BAD_FORMULA', bad);
  }
});

test('имена диапазонов: идентификатор, регистрозависимость, Unicode и подчёркивание', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '3'),
    { op: 'defineName', name: 'МойИмя', ref: 'Sheet1!A1' },
    { op: 'defineName', name: '_x1', ref: 'Sheet1!A1' },
    { op: 'defineName', name: 'ABCD1', ref: 'Sheet1!A1' },
    set('Sheet1', 'B1', '=МойИмя'),
    set('Sheet1', 'B2', '=мойимя'),
    set('Sheet1', 'B3', '=_x1+ABCD1'),
  ]);
  assert.equal(b.display('Sheet1!B1'), '3');
  assert.equal(b.display('Sheet1!B2'), '#NAME?');
  assert.equal(b.display('Sheet1!B3'), '6');
});

test('недопустимое имя диапазона — VALIDATION', () => {
  const b = createBook();
  for (const bad of ['A1', 'AAA1', 'TRUE', 'FALSE', '', '1abc', 'a-b', 'a b']) {
    assert.throws(
      () => b.apply({ op: 'defineName', name: bad, ref: 'Sheet1!A1' }),
      (e) => e.code === 'VALIDATION',
      bad,
    );
  }
});

test('имя листа: 1..64 символа Unicode без управляющих, регистрозависимое', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Я'.repeat(64) },
    { op: 'addSheet', name: 'sheet1' },
  ]);
  assert.deepEqual(b.sheets(), ['Sheet1', 'Я'.repeat(64), 'sheet1']);
  for (const bad of ['', 'x'.repeat(65), 'bad\nname', 'bad\u0001name']) {
    assert.throws(() => b.apply({ op: 'addSheet', name: bad }), (e) => e.code === 'VALIDATION', JSON.stringify(bad));
  }
  assert.throws(() => b.apply({ op: 'addSheet', name: 'Sheet1' }), (e) => e.code === 'SHEET_EXISTS');
});

test('ссылка на несуществующий лист даёт #REF!, текст не меняется, появление листа включает ссылку', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '=Нет!B2'));
  assert.equal(b.display('Sheet1!A1'), '#REF!');
  assert.equal(b.get('Sheet1!A1').input, '=Нет!B2');
  b.apply({ op: 'addSheet', name: 'Нет' });
  assert.equal(b.display('Sheet1!A1'), '0');
  b.apply(set('Нет', 'B2', '5'));
  assert.equal(b.display('Sheet1!A1'), '5');
});

test('имя листа с пробелом и апострофом в формуле и адресе', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Мой лист' },
    { op: 'set', at: "'Мой лист'!A1", input: '7' },
    set('Sheet1', 'A1', "='Мой лист'!A1*2"),
  ]);
  assert.equal(b.display('Sheet1!A1'), '14');
  assert.equal(b.get('Sheet1!A1').input, "='Мой лист'!A1*2");
});


test('имена листов различают регистр в ссылках', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'sheet1' },
    set('Sheet1', 'A1', '10'),
    set('sheet1', 'A1', '20'),
    set('Sheet1', 'B1', '=Sheet1!A1'),
    set('Sheet1', 'B2', '=sheet1!A1'),
  ]);
  assert.equal(b.display('Sheet1!B1'), '10');
  assert.equal(b.display('Sheet1!B2'), '20');
});

test('имя листа из 64 символов Unicode (включая эмодзи) принимается, 65 — нет', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: '😀' },
    { op: 'addSheet', name: '😀'.repeat(64) },
  ]);
  assert.equal(b.sheets().length, 3);
  assert.throws(
    () => b.apply({ op: 'addSheet', name: '😀'.repeat(65) }),
    (e) => e.code === 'VALIDATION',
  );
  b.apply(set("'😀'", 'A1', '7'));
  b.apply(set('Sheet1', 'A1', "='😀'!A1*2"));
  assert.equal(b.display('Sheet1!A1'), '14');
});
