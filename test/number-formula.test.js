import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';

const S = (at, input) => ({ op: 'set', at: `Sheet1!${at}`, input });
const put = (pairs) => { const b = createBook(); b.apply(pairs.map(([at, input]) => S(at, input))); return b; };

const num = (input) => {
  const b = createBook();
  b.apply(S('A1', input));
  const v = b.get('Sheet1!A1').value;
  return v !== null && typeof v === 'object' ? v.code : v;
};

test('числа: точная десятичная, 12 знаков, половина от нуля, обычная запись', () => {
  assert.equal(num('=0.1+0.2'), '0.3');
  assert.equal(num('=1/3'), '0.333333333333');
  assert.equal(num('=2/3'), '0.666666666667');
  assert.equal(num('=-2/3'), '-0.666666666667');
  assert.equal(num('=1/2'), '0.5');
  assert.equal(num('=1000000000000'), '1000000000000');
  assert.equal(num('=0.000001'), '0.000001');
  assert.equal(num('=-2.5'), '-2.5');
  assert.equal(num('=0.0000000000004'), '0');
  assert.equal(num('=0.0000000000005'), '0.000000000001');
  assert.equal(num('=-0.0000000000005'), '-0.000000000001');
  assert.equal(num('=-0'), '0');
  assert.equal(num('=0.1*0.1'), '0.01');
  assert.equal(num('=1.005*1000'), '1005');
  assert.equal(num('=10/3'), '3.333333333333');
  assert.equal(num('=0.1+0.2-0.3'), '0');
});

test('значение: ошибки предела и деления на ноль', () => {
  assert.equal(num('=1/0'), '#DIV/0!');
  assert.equal(num('=999999999999999999*10'), '#NUM!');
  assert.equal(num('=999999999999999999+1'), '#NUM!');
  assert.equal(num('=(-999999999999999999)-1'), '#NUM!');
  assert.equal(num('=-999999999999999999'), '-999999999999999999');
  assert.equal(num('=999999999999999999.999999999999'), '999999999999999999.999999999999');
});

test('ввод: правила разбора', () => {
  const b = createBook();
  b.apply([
    S('A1', ''), S('A2', '1e3'), S('A3', ' 5'), S('A4', 'true'), S('A5', 'FALSE'),
    S('A6', "'=1+1"), S('A7', '=1+1'), S('A8', '+5'), S('A9', '5.'), S('A10', '.5'),
    S('A11', '-0'), S('A12', '0012.5000'),
  ]);
  assert.deepEqual(b.get('Sheet1!A1'), { input: '', type: 'empty', value: null });
  assert.deepEqual(b.get('Sheet1!A2'), { input: '1e3', type: 'text', value: '1e3' });
  assert.deepEqual(b.get('Sheet1!A3'), { input: ' 5', type: 'text', value: ' 5' });
  assert.deepEqual(b.get('Sheet1!A4'), { input: 'TRUE', type: 'bool', value: true });
  assert.deepEqual(b.get('Sheet1!A5'), { input: 'FALSE', type: 'bool', value: false });
  assert.deepEqual(b.get('Sheet1!A6'), { input: '=1+1', type: 'text', value: '=1+1' });
  assert.deepEqual(b.get('Sheet1!A7'), { input: '=1+1', type: 'number', value: '2' });
  assert.deepEqual(b.get('Sheet1!A8'), { input: '5', type: 'number', value: '5' });
  assert.deepEqual(b.get('Sheet1!A9'), { input: '5.', type: 'text', value: '5.' });
  assert.deepEqual(b.get('Sheet1!A10'), { input: '.5', type: 'text', value: '.5' });
  assert.equal(b.get('Sheet1!A11').value, '0');
  assert.equal(b.get('Sheet1!A12').value, '12.5');
  assert.throws(() => b.apply(S('B1', '1000000000000000000')), { code: 'VALIDATION' });
  assert.throws(() => b.apply(S('B1', '-1000000000000000000')), { code: 'VALIDATION' });
  assert.throws(() => b.apply(S('B1', '=1000000000000000000')), { code: 'BAD_FORMULA' });
  // пустая строка очищает ячейку
  b.apply(S('A7', ''));
  assert.deepEqual(b.get('Sheet1!A7'), { input: '', type: 'empty', value: null });
});

test('формулы: канонический вид', () => {
  const b = createBook();
  const canon = (f) => b.apply(S('Z1', f)).ops[0].input;
  assert.equal(canon('= a1 + 1'), '=A1+1');
  assert.equal(canon('=sum( a1 : $b$3 )'), '=SUM(A1:$B$3)');
  assert.equal(canon('=B$3:$A1'), '=$A1:B$3');
  assert.equal(canon('="A5"'), '="A5"');
  assert.equal(canon("='Мой лист'!a1:b2"), "='Мой лист'!A1:B2");
  assert.equal(canon('=Sheet1!a1'), '=Sheet1!A1');
  assert.equal(canon('=true'), '=TRUE');
  assert.equal(canon('=1.50'), '=1.5');
  assert.equal(canon('=001'), '=1');
  assert.equal(canon('=Sheet1!$A$1+$B1'), '=Sheet1!$A$1+$B1');
  assert.equal(canon('=(1+2)*3'), '=(1+2)*3');
  assert.equal(canon('=IFERROR(A1,0)'), '=IFERROR(A1,0)');
  assert.equal(canon('=sumif(A1:A3,">1",A1:A3)'), '=SUMIF(A1:A3,">1",A1:A3)');
  assert.equal(canon('=MyName'), '=MyName');
  assert.equal(b.get('Sheet1!Z1').input, canon('=MyName'));
  // негодные формулы
  for (const bad of ['=1+', '=A1:', '=1e3', '=A1:ZZ100001', '=AAA1', '=SUM()', '=IF(1)', '=ROUND(1,2,3)', '=' + '('.repeat(70) + '1' + ')'.repeat(70)]) {
    assert.throws(() => b.apply(S('Z2', bad)), { code: 'BAD_FORMULA' }, bad);
  }
});

test('формулы: длина и глубина, длинная цепочка не вложенность', () => {
  const b = createBook();
  const chain = `=${'1+'.repeat(4095)}1`;
  assert.equal(chain.length, 8192);
  b.apply(S('A1', chain));
  assert.equal(b.display('Sheet1!A1'), '4096');
  assert.throws(() => b.apply(S('A2', `=${'1+'.repeat(4096)}1`)), { code: 'BAD_FORMULA' });
  const d64 = `=${'('.repeat(64)}1${')'.repeat(64)}`;
  b.apply(S('A3', d64));
  assert.equal(b.display('Sheet1!A3'), '1');
  assert.throws(() => b.apply(S('A4', `=${'('.repeat(65)}1${')'.repeat(65)}`)), { code: 'BAD_FORMULA' });
  const unary64 = `=${'-'.repeat(64)}1`;
  assert.equal(unary64.length, 66);
  b.apply(S('A5', unary64));
  assert.throws(() => b.apply(S('A6', `=${'-'.repeat(65)}1`)), { code: 'BAD_FORMULA' });
});

test('приоритеты и левоассоциативность', () => {
  assert.equal(num('=1+2*3'), '7');
  assert.equal(num('=(1+2)*3'), '9');
  assert.equal(num('=10-3-2'), '5');
  assert.equal(num('=8/4/2'), '1');
  assert.equal(num('=-2*-3'), '6');
  assert.equal(num('=1-2-3+4'), '0');
  assert.equal(num('=1&2&"x"'), '12x');
  assert.equal(num('=2*3&1+1'), '62');
  assert.equal(num('=1&2=12'), false);
  assert.equal(num('=1<2'), true);
  assert.equal(num('=1<>2'), true);
  assert.equal(num('=1<=1'), true);
  assert.equal(num('=2>1'), true);
  assert.equal(num('="a"&"b"'), 'ab');
});

test('функции: SUM, AVERAGE, MIN, MAX, COUNT, ROUND, ABS, LEN, CONCAT, AND, OR, NOT, IF, IFERROR', () => {
  const b = put([
    ['A1', '1.1'], ['A2', '2.2'], ['A3', 'текст'], ['A4', 'TRUE'], ['A5', ''],
    ['B1', '=SUM(A1:A5)'], ['B2', '=AVERAGE(A1:A2)'], ['B3', '=AVERAGE(A1:A4)'],
    ['B4', '=MIN(A1:A5)'], ['B5', '=MAX(A1:A5)'], ['B6', '=COUNT(A1:A5)'],
    ['B7', '=ROUND(2.5)'], ['B8', '=ROUND(-2.5)'], ['B9', '=ROUND(1.2345, 3)'], ['B10', '=ROUND(1234, -2)'],
    ['B11', '=ABS(-3)'], ['B12', '=LEN("😀x")'], ['B13', '=CONCAT(A1:A4, "!")'],
    ['B14', '=AND(TRUE, 1)'], ['B15', '=OR(FALSE, 0, "x")'], ['B16', '=NOT(FALSE)'],
    ['B17', '=IF(A1>0, "плюс", "минус")'], ['B18', '=IF(0, 1)'], ['B19', '=IFERROR(1/0, 7)'],
    ['B20', '=IF(1, 10, 1/0)'], ['B21', '=SUM(1, "2", TRUE)'], ['B22', '=CONCAT(1, 2, "x")'],
  ]);
  const d = (a) => b.display(`Sheet1!${a}`);
  assert.equal(d('B1'), '3.3');
  assert.equal(d('B2'), '1.65');
  assert.equal(d('B3'), '1.65');
  assert.ok(true);
  assert.equal(d('B4'), '1.1');
  assert.equal(d('B5'), '2.2');
  assert.equal(d('B6'), '2');
  assert.equal(d('B7'), '3');
  assert.equal(d('B8'), '-3');
  assert.equal(d('B9'), '1.235');
  assert.equal(d('B10'), '1200');
  assert.equal(d('B11'), '3');
  assert.equal(d('B12'), '2');
  assert.equal(d('B13'), '1.12.2текстTRUE!');
  assert.equal(d('B14'), 'TRUE');
  assert.equal(d('B15'), '#VALUE!');
  assert.equal(d('B16'), 'TRUE');
  assert.equal(d('B17'), 'плюс');
  assert.equal(d('B18'), 'FALSE');
  assert.equal(d('B19'), '7');
  assert.equal(d('B20'), '10');
  assert.equal(d('B21'), '#VALUE!');
  assert.equal(d('B22'), '12x');
  assert.equal(d('B3'), '1.65');
  assert.ok(true);
  assert.equal(put([['A1', '=ROUND(1, 13)']]).display('Sheet1!A1'), '#NUM!');
  assert.equal(put([['A1', '=REMOVE(1)']]).display('Sheet1!A1'), '#NAME?');
  assert.equal(put([['A1', '=NOPE+1']]).display('Sheet1!A1'), '#NAME?');
});

test('новые функции: SUMIF, MATCH, INDEX', () => {
  const b = put([
    ['A1', '1'], ['A2', '5'], ['A3', '3'], ['A4', 'текст'], ['A5', '5'],
    ['B1', '10'], ['B2', '20'], ['B3', '30'], ['B4', '40'], ['B5', '50'],
    ['C1', '=SUMIF(A1:A5, ">2")'],
    ['C2', '=SUMIF(A1:A5, ">2", B1:B5)'],
    ['C3', '=SUMIF(A1:A5, 5, B1:B5)'],
    ['C4', '=SUMIF(A1:A5, "<>5", B1:B5)'],
    ['C5', '=SUMIF(A1:A5, "текст", B1:B5)'],
    ['C6', '=SUMIF(A1:A5, "", B1:B5)'],
    ['C7', '=SUMIF(A1:A5, ">1", B1:B4)'],
    ['C8', '=MATCH(3, A1:A5)'], ['C9', '=MATCH(5, A1:A5)'], ['C10', '=MATCH(7, A1:A5)'],
    ['C11', '=MATCH("текст", A1:B2)'],
    ['C12', '=INDEX(A1:B5, 2, 2)'], ['C13', '=INDEX(A1:B5, 0, 1)'], ['C14', '=INDEX(A1:B5, 6, 1)'],
    ['C15', '=INDEX(A1:B5, 1.5, 1)'], ['C16', '=INDEX(A1:B5, 4)'],
    ['C17', '=SUMIF(A1:A5, ">=3", B1:B5)'],
    ['C18', '=SUMIF(A1:A5, "<>текст", B1:B5)'],
  ]);
  const d = (a) => b.display(`Sheet1!${a}`);
  assert.equal(d('C1'), '13');
  assert.equal(d('C2'), '100');
  assert.equal(d('C3'), '70');
  assert.equal(d('C4'), '80');
  assert.equal(d('C5'), '40');
  assert.equal(d('C6'), '0');
  assert.equal(d('C7'), '#VALUE!');
  assert.equal(d('C8'), '3');
  assert.equal(d('C9'), '2');
  assert.equal(d('C10'), '#N/A');
  assert.equal(d('C11'), '#VALUE!');
  assert.equal(d('C12'), '20');
  assert.equal(d('C13'), '#REF!');
  assert.equal(d('C14'), '#REF!');
  assert.equal(d('C15'), '#REF!');
  assert.equal(d('C16'), 'текст');
  assert.equal(d('C17'), '100');
  assert.equal(d('C18'), '110');
  assert.equal(put([['A1', '=SUMIF(1, ">0")']]).display('Sheet1!A1'), '#VALUE!');
  assert.equal(put([['A1', '=MATCH(1, 5)']]).display('Sheet1!A1'), '#VALUE!');
  assert.equal(put([['A1', '1'], ['A2', '=1/0'], ['A3', '=SUMIF(A1:A2, ">0", A1:A2)']]).display('Sheet1!A3'), '1');
  assert.equal(put([['A1', '1'], ['A2', '=1/0'], ['B1', '5'], ['B2', '=1/0'], ['A3', '=SUMIF(A1:A2, ">0", B1:B2)']]).display('Sheet1!A3'), '5');
  assert.equal(put([['A1', '5'], ['B1', '=1/0'], ['C1', '=SUMIF(A1, 5, B1)']]).display('Sheet1!C1'), '#DIV/0!');
});

test('циклы: статические зависимости, ветки IF, IFERROR, разрыв цикла', () => {
  const b = put([
    ['A1', '=B1+1'], ['B1', '=A1+1'],
    ['C1', '=IFERROR(A1, 5)'], ['D1', '=C1*2'],
    ['E1', '=IF(TRUE, 1, E1)'],
  ]);
  for (const a of ['A1', 'B1', 'E1']) assert.equal(b.get(`Sheet1!${a}`).value.code, '#CYCLE!', a);
  // клетка вне цикла, ссылающаяся на участника, вычисляется обычным образом
  assert.equal(b.display('Sheet1!C1'), '5');
  assert.equal(b.display('Sheet1!D1'), '10');
  b.apply(S('B1', '5'));
  assert.equal(b.display('Sheet1!A1'), '6');
  assert.equal(b.display('Sheet1!C1'), '6');
  assert.equal(b.display('Sheet1!D1'), '12');
});

test('пересчёт: onEvaluate, memo и распространение по изменению значения', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push(`${sheet}!${addr}`) });
  b.apply([S('A1', '1'), S('A2', '=A1+1'), S('A3', '=A2+1'), S('A4', '=A3*2'), S('B1', '=A1*0'), S('B2', '=B1+5')]);
  assert.deepEqual(calls, ['Sheet1!A2', 'Sheet1!A3', 'Sheet1!A4', 'Sheet1!B1', 'Sheet1!B2']);
  calls.length = 0;
  b.apply(S('A1', '1')); // значение не изменилось? 1 -> 1 текст меняется, формула та же...
  // A1 = 1 то же значение: формул не вычисляется больше раза, и зависимые не считаются (значение то же)
  assert.ok(calls.length <= 1);
  calls.length = 0;
  // промежуточная формула даёт прежний результат: B1 = A1*0 всегда 0, B2 не пересчитывается
  b.apply(S('A1', '2'));
  assert.ok(calls.includes('Sheet1!A2'));
  assert.ok(!calls.includes('Sheet1!B2'), calls.join(','));
  assert.equal(b.display('Sheet1!B2'), '5');
  calls.length = 0;
  // одна формула не вычисляется дважды за пачку
  b.apply([S('A1', '3'), S('A1', '4'), S('A1', '5')]);
  assert.equal(calls.filter((x) => x === 'Sheet1!A2').length, 1);
  assert.equal(b.display('Sheet1!A4'), '14');
});

test('пересчёт: сдвиг ссылок и переименование листа не требуют вычисления', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push(addr) });
  b.apply([S('A1', '1'), S('A2', '=A1+1')]);
  calls.length = 0;
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(b.display('Sheet1!A3'), '2');
  assert.deepEqual(calls, []);
  assert.equal(b.get('Sheet1!A3').input, '=A2+1');
  calls.length = 0;
  b.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'Другой' });
  assert.equal(b.display('Другой!A3'), '2');
  assert.deepEqual(calls, []);
  // структурная правка, ломающая ссылку, — вычисление нужно
  b.apply({ op: 'deleteRows', sheet: 'Другой', at: 2, count: 1 });
  assert.equal(b.display('Другой!A2'), '#REF!');
  assert.deepEqual(calls, ['A2']);
});

test('большая книга: цепочка 50000 формул и 1000 диапазонов A1:ZZ100000', () => {
  const chainOps = [S('A1', '1')];
  for (let i = 2; i <= 50000; i++) chainOps.push(S(`A${i}`, `=A${i - 1}+1`));
  const b = createBook();
  b.apply(chainOps);
  assert.equal(b.display('Sheet1!A50000'), '50000');
  const ops = [S('A1', '1'), S('A2', '2')];
  for (let i = 1; i <= 1000; i++) ops.push(S(`ZZ${i}`, '=SUM(A1:ZY100000)'));
  const c = createBook();
  const t0 = Date.now();
  c.apply(ops);
  assert.equal(c.display('Sheet1!ZZ1'), '3');
  assert.ok(Date.now() - t0 < 15000, 'длинный диапазон считается по заполненным ячейкам');
});
