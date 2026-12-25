import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';
import { toCsv } from '../src/csv.js';

const set = (at, input) => ({ op: 'set', at: `Sheet1!${at}`, input });

test('точные числа, предел и правила ввода', () => {
  const book = createBook();
  book.apply([set('A1', '0.1'), set('A2', '0.2'), set('A3', '=A1+A2'), set('A4', '=1/3')]);
  assert.equal(book.display('Sheet1!A3'), '0.3');
  assert.equal(book.display('Sheet1!A4'), '0.333333333333');
  book.apply([set('B1', '=ROUND(2.5,0)'), set('B2', '=-ROUND(2.5,0)'), set('B3', '=ROUND(125,-1)'),
    set('B4', '=999999999999999999'), set('B5', '=999999999999999999+1')]);
  assert.equal(book.display('Sheet1!B1'), '3');
  assert.equal(book.display('Sheet1!B2'), '-3');
  assert.equal(book.display('Sheet1!B3'), '130');
  assert.equal(book.display('Sheet1!B4'), '999999999999999999');
  assert.equal(book.display('Sheet1!B5'), '#NUM!');
  assert.throws(() => book.apply(set('C1', '1000000000000000000')), { code: 'VALIDATION' });
  assert.throws(() => book.apply(set('C1', '=1000000000000000000')), { code: 'BAD_FORMULA' });

  book.apply([set('D1', "'007"), set('D2', ' 5'), set('D3', '1e3'), set('D4', '-0'),
    set('D5', 'true'), set('D6', 'FaLsE'), set('D7', '+1.50')]);
  assert.deepEqual(book.get('Sheet1!D1'), { input: "'007", type: 'text', value: '007' });
  assert.deepEqual(book.get('Sheet1!D2'), { input: ' 5', type: 'text', value: ' 5' });
  assert.deepEqual(book.get('Sheet1!D3'), { input: '1e3', type: 'text', value: '1e3' });
  assert.deepEqual(book.get('Sheet1!D4'), { input: '-0', type: 'number', value: '0' });
  assert.deepEqual(book.get('Sheet1!D5'), { input: 'true', type: 'bool', value: true });
  assert.deepEqual(book.get('Sheet1!D6'), { input: 'FaLsE', type: 'bool', value: false });
  assert.deepEqual(book.get('Sheet1!D7'), { input: '+1.50', type: 'number', value: '1.5' });
  book.apply(set('D8', ''));
  assert.deepEqual(book.get('Sheet1!D8'), { input: '', type: 'empty', value: null });
  assert.equal(book.display('Sheet1!D8'), '');
});

test('канонический вид формул и ошибки разбора', () => {
  const book = createBook();
  const put = (f) => {
    book.apply(set('A1', f));
    return book.get('Sheet1!A1').input;
  };
  assert.equal(put('=sum( b3 : a1 )'), '=SUM(A1:B3)');
  assert.equal(put('=b$3:$a1'), '=$A1:B$3');
  assert.equal(put('="a""b"&\'Мой лист\'!a1'), '="a""b"&\'Мой лист\'!A1');
  assert.equal(put('=if(true,a1,b1)'), '=IF(TRUE,A1,B1)');
  assert.equal(put('=0.10+01.20'), '=0.1+1.2');
  assert.equal(put('=Sheet1!A1'), '=Sheet1!A1');
  assert.equal(put('= ( B9 + 2 ) * - 3'), '=(B9+2)*-3');
  assert.equal(book.get('Sheet1!A1').value, '-6');
  for (const bad of ['=A100001', '=A0', '=AAA1', '=1.', '=.5', '=1+', '=1e3', '=SUM()', '=IF(1)',
    '="abc', "='лист!A1", '=1+2)', '=((1)']) {
    assert.throws(() => book.apply(set('B1', bad)), { code: 'BAD_FORMULA' }, bad);
  }
  assert.equal(put('=FOO(1)'), '=FOO(1)');
  assert.equal(book.display('Sheet1!A1'), '#NAME?');
  const deepOk = `=${'('.repeat(64)}1${')'.repeat(64)}`;
  book.apply(set('C1', deepOk));
  assert.equal(book.display('Sheet1!C1'), '1');
  assert.throws(() => book.apply(set('C2', `=${'('.repeat(65)}1${')'.repeat(65)}`)), { code: 'BAD_FORMULA' });
  const longChain = `=1${'+1'.repeat(4000)}`;
  book.apply(set('C3', longChain));
  assert.equal(book.display('Sheet1!C3'), '4001');
  assert.throws(() => book.apply(set('C4', `=1${'+1'.repeat(4100)}`)), { code: 'BAD_FORMULA' });
  book.apply(set('C5', '=missing!A1'));
  assert.equal(book.get('Sheet1!C5').value, '#REF!');
});

test('функции по docs/functions.md', () => {
  const book = createBook();
  book.apply([
    set('A1', '1'), set('A2', '2'), set('A3', 'x'), set('A4', 'TRUE'), set('B1', '3'), set('B2', '4'),
    set('C1', '=SUM(A1:A4,5)'), set('C2', '=COUNT(A1:A4,1/0)'), set('C3', '=AVERAGE(A1:B2)'),
    set('C4', '=AVERAGE(A3:A4)'), set('C5', '=MIN(A3:A4)'), set('C6', '=MAX(A3:A4)'),
    set('D1', '=IF(TRUE,1,1/0)'), set('D2', '=IF(FALSE,1/0,2)'), set('D3', '=IF(FALSE,1)'),
    set('D4', '=IFERROR(1/0,7)'), set('D5', '=AND(A1:A4)'), set('D6', '=OR(A3:A4)'),
    set('D7', '=AND(A2,1)'), set('D8', '=NOT(0)'), set('D9', '=ABS(-2.5)'),
    set('D10', '=ROUND(12.345,2)'), set('D11', '=ROUND(1,13)'), set('D12', '=LEN("😀a")'),
    set('E1', '=CONCAT(A1:B2,"!")'), set('E2', '=SUM(A3:A4)'), set('E3', '=SUM("5")'),
    set('E4', '=1="1"'), set('E5', '=1<"a"'), set('E6', '=A9=""'), set('E7', '=A9=0'),
  ]);
  assert.equal(book.display('Sheet1!C1'), '8');
  assert.equal(book.display('Sheet1!C2'), '2');
  assert.equal(book.display('Sheet1!C3'), '2.5');
  assert.equal(book.display('Sheet1!C4'), '#DIV/0!');
  assert.equal(book.display('Sheet1!C5'), '0');
  assert.equal(book.display('Sheet1!C6'), '0');
  assert.equal(book.display('Sheet1!D1'), '1');
  assert.equal(book.display('Sheet1!D2'), '2');
  assert.equal(book.display('Sheet1!D3'), 'FALSE');
  assert.equal(book.display('Sheet1!D4'), '7');
  assert.equal(book.display('Sheet1!D5'), 'TRUE');
  assert.equal(book.display('Sheet1!D6'), 'TRUE');
  assert.equal(book.display('Sheet1!D7'), 'TRUE');
  assert.equal(book.display('Sheet1!D8'), 'TRUE');
  assert.equal(book.display('Sheet1!D9'), '2.5');
  assert.equal(book.display('Sheet1!D10'), '12.35');
  assert.equal(book.display('Sheet1!D11'), '#NUM!');
  assert.equal(book.display('Sheet1!D12'), '2');
  assert.equal(book.display('Sheet1!E1'), '1324!');
  assert.equal(book.display('Sheet1!E2'), '0');
  assert.equal(book.display('Sheet1!E3'), '#VALUE!');
  assert.equal(book.display('Sheet1!E4'), 'FALSE');
  assert.equal(book.display('Sheet1!E5'), 'TRUE');
  assert.equal(book.display('Sheet1!E6'), 'TRUE');
  assert.equal(book.display('Sheet1!E7'), 'TRUE');
});

test('SUMIF, MATCH, INDEX', () => {
  const book = createBook();
  book.apply([
    set('A1', '1'), set('A2', '5'), set('A3', '10'), set('A4', 'x'), set('A5', '0'),
    set('B1', '10'), set('B2', '20'), set('B3', '30'), set('B4', '40'), set('B5', '50'),
    set('C1', '=SUMIF(A1:A5,">2",B1:B5)'), set('C2', '=SUMIF(A1:A5,"<>x",B1:B5)'),
    set('C3', '=SUMIF(A1:A5,"=0")'), set('C4', '=SUMIF(A1:A5,5,B1:B5)'),
    set('C5', '=SUMIF(A1:A5,"",B1:B5)'), set('C6', '=SUMIF(A1:A5,">=5",B1:B4)'),
    set('C7', '=SUMIF(A1:A5,">",B1:B5)'),
    set('D1', '=MATCH(5,A1:A4)'), set('D2', '=MATCH(99,A1:A4)'), set('D3', '=MATCH("x",A1:A4)'),
    set('D4', '=MATCH(1,B1:B5)'), set('D5', '=MATCH(5,A1:B2)'), set('D6', '=MATCH(A9,A5:A5)'),
    set('E1', '=INDEX(B1:B5,2)'), set('E2', '=INDEX(A1:B5,2,2)'), set('E3', '=INDEX(B1:B5,0)'),
    set('E4', '=INDEX(B1:B5,1.5)'), set('E5', '=INDEX(B1:B5,6)'), set('E6', '=INDEX(A1:A5,1,2)'),
    set('F1', '=SUMIF(1/0,1)'), set('F2', '=MATCH(1,1/0)'),
    set('F3', '=INDEX(1/0,1)'), set('F4', '=SUMIF(A1:A5,1,1/0)'),
    set('F5', '=SUMIF(A1:A5,1/0,B1:B5)'),
  ]);
  assert.equal(book.display('Sheet1!C1'), '50');
  assert.equal(book.display('Sheet1!C2'), '110');
  assert.equal(book.display('Sheet1!C3'), '0');
  assert.equal(book.display('Sheet1!C4'), '20');
  assert.equal(book.display('Sheet1!C5'), '50');
  assert.equal(book.display('Sheet1!C6'), '#VALUE!');
  assert.equal(book.display('Sheet1!C7'), '40');
  assert.equal(book.display('Sheet1!D1'), '2');
  assert.equal(book.display('Sheet1!D2'), '#N/A');
  assert.equal(book.display('Sheet1!D3'), '4');
  assert.equal(book.display('Sheet1!D4'), '#N/A');
  assert.equal(book.display('Sheet1!D5'), '#VALUE!');
  assert.equal(book.display('Sheet1!D6'), '1');
  assert.equal(book.display('Sheet1!E1'), '20');
  assert.equal(book.display('Sheet1!E2'), '20');
  assert.equal(book.display('Sheet1!E3'), '#REF!');
  assert.equal(book.display('Sheet1!E4'), '#REF!');
  assert.equal(book.display('Sheet1!E5'), '#REF!');
  assert.equal(book.display('Sheet1!E6'), '#REF!');
  assert.equal(book.display('Sheet1!F1'), '#DIV/0!');
  assert.equal(book.display('Sheet1!F2'), '#DIV/0!');
  assert.equal(book.display('Sheet1!F3'), '#DIV/0!');
  assert.equal(book.display('Sheet1!F4'), '#DIV/0!');
  assert.equal(book.display('Sheet1!F5'), '#DIV/0!');
});

test('циклы по всем ссылкам и выход из цикла', () => {
  const book = createBook();
  book.apply([set('A1', '=B1+1'), set('B1', '=IFERROR(A1,0)'), set('C1', '=A1*2'),
    set('D1', '=IF(FALSE,D1,1)')]);
  assert.equal(book.display('Sheet1!A1'), '#CYCLE!');
  assert.equal(book.display('Sheet1!B1'), '#CYCLE!');
  assert.equal(book.display('Sheet1!C1'), '#CYCLE!');
  assert.equal(book.display('Sheet1!D1'), '#CYCLE!');
  book.apply(set('B1', '5'));
  assert.equal(book.display('Sheet1!A1'), '6');
  assert.equal(book.display('Sheet1!B1'), '5');
  assert.equal(book.display('Sheet1!C1'), '12');
});

test('пересчёт и onEvaluate', () => {
  const seen = [];
  const book = createBook({ onEvaluate: (sheet, addr) => seen.push(`${sheet}!${addr}`) });
  book.apply([set('A1', '1'), set('A2', '=A1+1'), set('A3', '=A2+1')]);
  assert.deepEqual(seen, ['Sheet1!A2', 'Sheet1!A3']);
  seen.length = 0;
  book.apply(set('A1', '1'));
  assert.deepEqual(seen, []);
  book.apply(set('A1', '2'));
  assert.deepEqual(seen, ['Sheet1!A2', 'Sheet1!A3']);
  seen.length = 0;
  book.apply(set('A2', '=A1+1'));
  assert.deepEqual(seen, []);

  const b = createBook({ onEvaluate: (sheet, addr) => seen.push(`${sheet}!${addr}`) });
  seen.length = 0;
  b.apply([set('A1', '1'), set('A2', '=A1*0'), set('A3', '=A2+5')]);
  assert.deepEqual(seen, ['Sheet1!A2', 'Sheet1!A3']);
  seen.length = 0;
  b.apply(set('A1', '2'));
  assert.deepEqual(seen, ['Sheet1!A2']);

  seen.length = 0;
  b.apply({ op: 'defineName', name: 'X', ref: 'Sheet1!B1' });
  b.apply([set('B1', '3'), set('B2', '4'), set('C1', '=X*2')]);
  assert.equal(b.display('Sheet1!C1'), '6');
  seen.length = 0;
  b.apply({ op: 'defineName', name: 'X', ref: 'Sheet1!B2' });
  assert.deepEqual(seen, ['Sheet1!C1']);
  seen.length = 0;
  b.apply({ op: 'removeName', name: 'X' });
  assert.deepEqual(seen, ['Sheet1!C1']);
  assert.equal(b.display('Sheet1!C1'), '#NAME?');

  seen.length = 0;
  b.apply(set('D1', '=NewSheet!A1'));
  assert.equal(b.display('Sheet1!D1'), '#REF!');
  seen.length = 0;
  b.apply([{ op: 'addSheet', name: 'NewSheet' }, { op: 'set', at: 'NewSheet!A1', input: '9' }]);
  assert.equal(b.display('Sheet1!D1'), '9');

  seen.length = 0;
  b.apply(set('E1', '=A1+10'));
  assert.deepEqual(seen, ['Sheet1!E1']);
  seen.length = 0;
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1 });
  // E1 переместилась в E2, ссылка на A1 сдвинулась, значение прежнее
  assert.deepEqual(seen, []);
  assert.equal(b.display('Sheet1!E2'), '12');
});

test('CSV экранирует запятые, кавычки и переводы строк', () => {
  const book = createBook();
  book.apply([set('A1', 'a,b'), set('B1', 'x"y'), set('C1', 'l1\nl2'), set('D1', 'plain')]);
  assert.equal(toCsv(book, 'Sheet1'), '"a,b","x""y","l1\nl2",plain\n');
});

test('большие книги: цепочка и широкий диапазон', () => {
  const book = createBook();
  const ops = [set('A1', '1')];
  for (let i = 2; i <= 50000; i++) ops.push(set(`A${i}`, `=A${i - 1}+1`));
  book.apply(ops);
  assert.equal(book.display('Sheet1!A50000'), '50000');

  const wide = createBook();
  wide.apply([{ op: 'addSheet', name: 'Data' }, { op: 'set', at: 'Data!A1', input: '1' },
    { op: 'set', at: 'Data!B2', input: '2' }]);
  const wideOps = [];
  for (let i = 1; i <= 1000; i++) wideOps.push(set(`A${i}`, '=SUM(Data!A1:ZZ100000)'));
  wide.apply(wideOps);
  assert.equal(wide.display('Sheet1!A1000'), '3');
});
