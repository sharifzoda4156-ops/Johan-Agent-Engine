// Ввод, функции, операции, пересчёт, циклы, большие книги, отмена.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';
import { toCsv } from '../src/csv.js';

const set = (at, input) => ({ op: 'set', at: at.includes('!') ? at : `Sheet1!${at}`, input });

function tracked(cells = {}) {
  const log = [];
  const book = createBook({ onEvaluate: (sheet, at) => log.push(at) });
  const entries = Object.entries(cells);
  if (entries.length) book.apply(entries.map(([at, input]) => set(at, input)));
  const taken = () => log.splice(0);
  taken();
  return { book, taken, show: (at) => book.display(at.includes('!') ? at : `Sheet1!${at}`) };
}

test('ввод: типы значений', () => {
  const { book } = tracked({ A1: '007', A2: "'007", A3: 'tRuE', A4: '1e3', A5: ' 5', A6: '+0.10', A7: '-0', A8: "'=1", A9: "'" });
  const row = (at) => Object.values(book.get(`Sheet1!${at}`));
  assert.deepEqual(row('A1'), ['007', 'number', '7']);
  assert.deepEqual(row('A2'), ["'007", 'text', '007']);
  assert.deepEqual(row('A3'), ['tRuE', 'bool', true]);
  assert.deepEqual(row('A4'), ['1e3', 'text', '1e3']);
  assert.deepEqual(row('A5'), [' 5', 'text', ' 5']);
  assert.deepEqual(row('A6'), ['+0.10', 'number', '0.1']);
  assert.deepEqual(row('A7'), ['-0', 'number', '0']);
  assert.deepEqual(row('A8'), ["'=1", 'text', '=1']);
  assert.deepEqual(row('A9'), ["'", 'text', '']);
  assert.deepEqual(row('B1'), ['', 'empty', null]);
  assert.throws(() => book.apply(set('B1', '1000000000000000000')), { code: 'VALIDATION' });
});

test('функции и правила значений', () => {
  const { show, book } = tracked({ A1: '1', A2: 'x', A3: 'TRUE', A4: '', A5: '2' });
  const cases = {
    '=0.1+0.2': '0.3',
    '=1/3*3': '0.999999999999',
    '=999999999999999999+1': '#NUM!',
    '=SUM(999999999999999999,1,-1)': '999999999999999999',
    '=AVERAGE(999999999999999999,999999999999999999)': '999999999999999999',
    '="x"+1/0': '#DIV/0!',
    '="1"+1': '#VALUE!',
    '=SUM(A1:A5)': '3',
    '=SUM(A2)': '0',
    '=SUM((A2))': '0',
    '=SUM("2")': '#VALUE!',
    '=SUM(TRUE,A1)': '2',
    '=COUNT(A1:A5,TRUE,"3",1/0)': '2',
    '=AVERAGE(A2)': '#DIV/0!',
    '=MIN(A2)': '0',
    '=AND(A2)': '#VALUE!',
    '=AND(A1:A5)': 'TRUE',
    '=A4': '0',
    '=A4=""': 'TRUE',
    '=1<"a"': 'TRUE',
    '="я"<FALSE': 'TRUE',
    '="😀">"ﬀ"': 'TRUE',
    '=LEN("😀a")': '2',
    '=ROUND(-2.5)': '-3',
    '=ROUND(1,13)': '#NUM!',
    '=ROUND(1,0.5)': '#NUM!',
    '=A1:A2': '#VALUE!',
    '=ABS(A1:A1)': '#VALUE!',
    '=IFERROR(A1:A2,7)': '7',
    '=FOO(1/0)': '#NAME?',
    '=nope': '#NAME?',
    '=Ghost!A1': '#REF!',
    '=COUNT(Ghost!A1:A2)': '0',
    '=IF(FALSE,1)': 'FALSE',
    '=SUMIF(A1:A5,">0")': '3',
    '=SUMIF(A1:A5,"<>1")': '2',
    '=SUMIF(A1:A5,"x",A1:A5)': '0',
    '=SUMIF(A1:A5,1,A5:A9)': '2',
    '=SUMIF(A1:A5,1,A1:A4)': '#VALUE!',
    '=SUMIF(5,1)': '#VALUE!',
    '=MATCH("x",A1:A5)': '2',
    '=MATCH(2,A1:A5)': '5',
    '=MATCH(9,A1:A5)': '#N/A',
    '=MATCH(1,A1:B5)': '#VALUE!',
    '=INDEX(A1:A5,5)': '2',
    '=INDEX(A1:A5,6)': '#REF!',
    '=INDEX(A1:A5,1.5)': '#REF!',
    '=INDEX(A1:A5,1,2)': '#REF!',
  };
  for (const [formula, expected] of Object.entries(cases)) {
    book.apply(set('C1', formula));
    assert.equal(show('C1'), expected, formula);
  }
});

test('пересчёт: только затронутое и не больше раза', () => {
  const { book, taken } = tracked({ A1: '5', B1: '=A1>0', C1: '=IF(B1,1,2)', D1: '=A1+A1+C1' });
  book.apply(set('A1', '5.0'));
  assert.deepEqual(taken(), []);
  book.apply(set('A1', '6'));
  assert.deepEqual(taken().sort(), ['B1', 'D1']);
  book.apply([set('A1', '1'), set('A1', '2'), set('A1', '6')]);
  assert.deepEqual(taken(), []);
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1 });
  assert.deepEqual(taken(), []);
  book.undo();
  assert.deepEqual(taken(), []);
  book.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'Лист' });
  assert.deepEqual(taken(), []);
});

test('пересчёт: размер диапазона, имена, появление листа', () => {
  const { book, taken, show } = tracked({ A1: '1', A3: '2', B1: '=SUM(A1:A3)', B2: '=Rate', B3: '=Later!A1' });
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 2 });
  assert.deepEqual(taken(), ['B1']);
  book.apply({ op: 'defineName', name: 'Rate', ref: 'Sheet1!A1' });
  assert.deepEqual(taken(), ['B3']); // B2 переехала в B3
  assert.equal(show('B3'), '1');
  book.apply({ op: 'addSheet', name: 'Later' });
  assert.deepEqual(taken(), ['B4']);
  assert.equal(show('B4'), '0');
  book.undo();
  assert.equal(show('B4'), '#REF!');
  book.apply({ op: 'removeName', name: 'Rate' });
  assert.equal(show('B3'), '#NAME?');
});

test('циклы', () => {
  const { book, taken, show } = tracked({ A1: '=IFERROR(B1,1)', B1: '=A1', C1: '=IFERROR(A1,"поймано")', D1: '=IF(FALSE,D1,1)' });
  assert.deepEqual([show('A1'), show('B1'), show('C1'), show('D1')], ['#CYCLE!', '#CYCLE!', 'поймано', '#CYCLE!']);
  book.apply(set('B1', '3'));
  assert.deepEqual(taken(), ['A1', 'C1']);
  assert.equal(show('C1'), '3');
  book.undo();
  assert.deepEqual(taken(), ['C1']);
  assert.equal(show('A1'), '#CYCLE!');
  book.apply(set('E1', '=SUM(E1:E2)'));
  assert.equal(show('E1'), '#CYCLE!');
});

test('большие книги', () => {
  const book = createBook();
  const ops = [set('A1', '1')];
  for (let i = 2; i <= 50000; i++) ops.push(set(`A${i}`, `=A${i - 1}+1`));
  book.apply(ops);
  assert.equal(book.display('Sheet1!A50000'), '50000');
  book.apply(set('A1', '2'));
  assert.equal(book.display('Sheet1!A50000'), '50001');
  for (let i = 0; i < 100; i++) book.apply(set(`B${i + 1}`, '1'));
  book.apply([{ op: 'addSheet', name: 'S' }, ...Array.from({ length: 1000 }, (_, i) => set(`S!A${i + 1}`, '=SUM(Big!A1:ZZ100000)'))]);
  book.apply([{ op: 'addSheet', name: 'Big' }, set('Big!ZZ100000', '4')]);
  assert.equal(book.display('S!A1000'), '4');
  book.apply(set('A1', '=A50000'));
  assert.equal(book.display('Sheet1!A2'), '#CYCLE!');
});

test('операции: канонический вид, ошибки, атомарность', () => {
  const { book, show } = tracked({ A1: '1', B1: '= a1 * 2' });
  const { ops, rev } = book.apply([{ op: 'insertRows', sheet: 'Sheet1', at: 5 }, set('c1', '= sum(b1:a1)')]);
  assert.equal(rev, 2);
  assert.deepEqual(ops, [{ op: 'insertRows', sheet: 'Sheet1', at: 5, count: 1 }, set('C1', '=SUM(A1:B1)')]);
  const broken = [
    [{ op: 'deleteRows', sheet: 'Sheet1', at: 1 }, { op: 'set', at: 'No!A1', input: '1' }, 'NO_SHEET'],
    [set('A1', '9'), { op: 'removeSheet', sheet: 'Sheet1' }, 'LAST_SHEET'],
    [{ op: 'addSheet', name: 'X' }, { op: 'addSheet', name: 'X' }, 'SHEET_EXISTS'],
    [{ op: 'defineName', name: 'n', ref: 'Sheet1!A1' }, { op: 'removeName', name: 'N' }, 'NO_NAME'],
    [set('ZZ100000', '1'), { op: 'insertCols', sheet: 'Sheet1', at: 'A' }, 'LIMIT'],
    [set('A1', '2'), { op: 'copy', from: 'Sheet1!A1:B1', to: 'Sheet1!ZZ1' }, 'LIMIT'],
    [set('A1', '2'), { op: 'set', at: 'Sheet1!A1', input: '1', extra: 1 }, 'VALIDATION'],
  ];
  for (const [first, second, code] of broken) {
    assert.throws(() => book.apply([first, second]), { code });
    assert.equal(book.rev, 2);
    assert.deepEqual([show('A1'), show('B1'), book.sheets(), book.names()], ['1', '2', ['Sheet1'], []]);
  }
  assert.throws(() => book.apply([]), { code: 'VALIDATION' });
  book.undo();
  assert.equal(show('C1'), '');
});

test('copy, move, листы и имена', () => {
  const { book, show } = tracked({ A1: '1', A2: '=A1+1', B1: '=A2*10' });
  const input = (at) => book.get(at).input;
  book.apply({ op: 'defineName', name: 'n', ref: 'Sheet1!A1:A2' });
  book.apply([{ op: 'addSheet', name: 'Мой лист' }, { op: 'move', from: 'Sheet1!A1:A2', to: "'Мой лист'!C3" }]);
  assert.equal(input('Sheet1!B1'), "='Мой лист'!C4*10");
  assert.equal(input("'Мой лист'!C4"), '=C3+1');
  assert.deepEqual(book.names(), [{ name: 'n', ref: "'Мой лист'!$C$3:$C$4" }]);
  book.apply({ op: 'copy', from: 'Sheet1!B1', to: 'Sheet1!B5' });
  assert.equal(input('Sheet1!B5'), "='Мой лист'!C8*10");
  book.apply({ op: 'removeSheet', sheet: 'Мой лист' });
  assert.equal(input('Sheet1!B1'), '=#REF!*10');
  assert.deepEqual(book.names(), [{ name: 'n', ref: '#REF!' }]);
  book.apply(set('C1', '=SUM(n)'));
  assert.equal(show('C1'), '#REF!');
  book.undo();
  book.undo();
  assert.equal(input('Sheet1!B1'), "='Мой лист'!C4*10");
  assert.equal(show('B1'), '20');
  assert.deepEqual(book.sheets(), ['Sheet1', 'Мой лист']);
});

test('отмена до самого начала и повтор', () => {
  const book = createBook();
  const state = () => JSON.stringify([book.sheets(), book.names(), book.sheets().map((s) => book.cells(s))]);
  const states = [state()];
  const batches = [
    [set('A1', '1'), set('A2', '=A1+B9'), set('A3', '=SUM(A1:A2)')],
    { op: 'defineName', name: 'top', ref: 'Sheet1!A1:A3' },
    { op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 2 },
    { op: 'insertCols', sheet: 'Sheet1', at: 'A', count: 3 },
    [{ op: 'addSheet', name: 'B', index: 0 }, { op: 'renameSheet', sheet: 'Sheet1', name: 'C' }],
    { op: 'move', from: 'C!D1', to: 'B!B2' },
    { op: 'removeSheet', sheet: 'C' },
  ];
  for (const batch of batches) {
    book.apply(batch);
    states.push(state());
  }
  for (let i = batches.length - 1; i >= 0; i--) {
    book.undo();
    assert.equal(state(), states[i], `отмена ${i}`);
  }
  assert.throws(() => book.undo(), { code: 'NOTHING_TO_UNDO' });
  for (let i = 1; i <= batches.length; i++) {
    book.redo();
    assert.equal(state(), states[i], `повтор ${i}`);
  }
  assert.throws(() => book.redo(), { code: 'NOTHING_TO_REDO' });
  assert.equal(book.rev, 21);
  book.undo();
  book.apply(set('B!A1', '1'));
  assert.throws(() => book.redo(), { code: 'NOTHING_TO_REDO' });
});

test('CSV экранирует запятые, кавычки и переводы строк', () => {
  const { book } = tracked({ A1: 'a,"b"', B2: 'x\ny' });
  assert.equal(toCsv(book, 'Sheet1'), '"a,""b""",\n,"x\ny"\n');
});
