import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBook } from '../src/book.js';

const at = (sheet, addr) => `${/^[A-Za-z_][A-Za-z0-9_]*$/.test(sheet) && !/^[A-Za-z]{1,3}[0-9]+$/.test(sheet) ? sheet : `'${sheet.replaceAll("'", "''")}'`}!${addr}`;
const set = (sheet, addr, input) => ({ op: 'set', at: at(sheet, addr), input });

test('канонический вид диапазонов: углы, $ и перестановка координат', () => {
  const book = createBook();
  const put = (formula) => {
    book.apply(set('Sheet1', 'D1', formula));
    return book.get('Sheet1!D1').input;
  };
  assert.equal(put('=SUM(b1:a2)'), '=SUM(A1:B2)');
  assert.equal(put('=SUM(b$3:$a1)'), '=SUM($A1:B$3)');
  assert.equal(put('=SUM(B$2:$C3)'), '=SUM(B$2:$C3)');
  assert.equal(put('=SUM($B2:C$3)'), '=SUM($B2:C$3)');
  assert.equal(put('=SUM($B$2:C3)'), '=SUM($B$2:C3)');
  const res = book.apply(set('Sheet1', 'E1', '=sum( $b$1 : a2 )'));
  assert.deepEqual(res.ops, [{ op: 'set', at: 'Sheet1!E1', input: '=SUM(A$1:$B2)' }]);
});

test('insertRows и deleteRows: рост, сдвиг, сжатие, обрезка, #REF! и LIMIT', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '2'), set('Sheet1', 'A3', '3'),
    set('Sheet1', 'C1', '=SUM(A1:A3)')]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 2 });
  assert.equal(b.get('Sheet1!C1').input, '=SUM(A1:A4)');
  assert.equal(b.display('Sheet1!C1'), '6');
  b.apply(set('Sheet1', 'A2', '10'));
  assert.equal(b.display('Sheet1!C1'), '16');

  const b2 = createBook();
  b2.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '2'), set('Sheet1', 'A3', '3'),
    set('Sheet1', 'C1', '=SUM(A2:A3)')]);
  b2.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(b2.get('Sheet1!C2').input, '=SUM(A3:A4)');
  assert.equal(b2.display('Sheet1!C2'), '5');

  const b3 = createBook();
  b3.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '2'), set('Sheet1', 'C1', '=SUM(A1:A2)')]);
  b3.apply({ op: 'insertRows', sheet: 'Sheet1', at: 3 });
  assert.equal(b3.get('Sheet1!C1').input, '=SUM(A1:A2)');
  assert.equal(b3.display('Sheet1!C1'), '3');

  const b4 = createBook();
  b4.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '2'), set('Sheet1', 'A3', '3'),
    set('Sheet1', 'A4', '4'), set('Sheet1', 'A5', '5'), set('Sheet1', 'C1', '=SUM(A1:A5)'),
    set('Sheet1', 'D1', '=SUM(A2:A3)'), set('Sheet1', 'E1', '=A2')]);
  b4.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 2 });
  assert.equal(b4.get('Sheet1!C1').input, '=SUM(A1:A3)');
  assert.equal(b4.display('Sheet1!C1'), '10');
  assert.equal(b4.get('Sheet1!D1').input, '=SUM(#REF!)');
  assert.equal(b4.display('Sheet1!D1'), '#REF!');
  assert.equal(b4.get('Sheet1!E1').input, '=#REF!');
  assert.equal(b4.display('Sheet1!E1'), '#REF!');

  const b5 = createBook();
  b5.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '2'), set('Sheet1', 'A4', '4'),
    set('Sheet1', 'A5', '5'), set('Sheet1', 'E5', '=SUM(A4:A5)')]);
  const seen = [];
  b5.onEvaluate = (s, a) => seen.push(`${s}!${a}`);
  b5.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 2 });
  assert.equal(b5.get('Sheet1!E3').input, '=SUM(A2:A3)');
  assert.equal(b5.display('Sheet1!E3'), '9');
  assert.deepEqual(seen, []);

  const b6 = createBook();
  b6.apply([set('Sheet1', 'C1', '=SUM(A99999:A100000)'), set('Sheet1', 'C2', '=A100000')]);
  b6.apply({ op: 'insertRows', sheet: 'Sheet1', at: 99999, count: 1 });
  assert.equal(b6.get('Sheet1!C1').input, '=SUM(A100000:A100000)');
  b6.apply({ op: 'insertRows', sheet: 'Sheet1', at: 100000, count: 1 });
  assert.equal(b6.get('Sheet1!C2').input, '=#REF!');
  assert.equal(b6.display('Sheet1!C2'), '#REF!');

  const b7 = createBook();
  b7.apply(set('Sheet1', 'A100000', '5'));
  const rev = b7.rev;
  assert.throws(() => b7.apply({ op: 'insertRows', sheet: 'Sheet1', at: 100000 }), { code: 'LIMIT' });
  assert.throws(() => b7.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1 }), { code: 'LIMIT' });
  assert.equal(b7.rev, rev);
  assert.equal(b7.get('Sheet1!A100000').value, '5');
});

test('insertCols и deleteCols: ссылки, имена, ответ и ошибки', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '2'), set('Sheet1', 'C1', '3'),
    set('Sheet1', 'E1', '=SUM(A1:C1)')]);
  const r = b.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'b' });
  assert.deepEqual(r.ops, [{ op: 'insertCols', sheet: 'Sheet1', at: 'B', count: 1 }]);
  assert.equal(b.get('Sheet1!F1').input, '=SUM(A1:D1)');
  assert.equal(b.display('Sheet1!F1'), '6');
  assert.equal(b.display('Sheet1!C1'), '2');
  assert.equal(b.display('Sheet1!D1'), '3');

  const b2 = createBook();
  b2.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '2'), set('Sheet1', 'C1', '3'),
    set('Sheet1', 'E1', '=SUM(B1:C1)')]);
  b2.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'A' });
  assert.equal(b2.get('Sheet1!F1').input, '=SUM(C1:D1)');
  assert.equal(b2.display('Sheet1!F1'), '5');

  const b3 = createBook();
  b3.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '2'), set('Sheet1', 'E1', '=SUM(A1:B1)')]);
  b3.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'D' });
  assert.equal(b3.get('Sheet1!F1').input, '=SUM(A1:B1)');
  assert.equal(b3.display('Sheet1!F1'), '3');

  const b4 = createBook();
  b4.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '2'), set('Sheet1', 'C1', '3'),
    set('Sheet1', 'D1', '4'), set('Sheet1', 'E1', '=SUM(B1:D1)'), set('Sheet1', 'E2', '=SUM(C1:C1)')]);
  b4.apply({ op: 'deleteCols', sheet: 'Sheet1', at: 'C' });
  assert.equal(b4.get('Sheet1!D1').input, '=SUM(B1:C1)');
  assert.equal(b4.display('Sheet1!D1'), '6');
  assert.equal(b4.get('Sheet1!D2').input, '=SUM(#REF!)');
  assert.equal(b4.display('Sheet1!D2'), '#REF!');

  const b5 = createBook();
  b5.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B2', '7'),
    { op: 'defineName', name: 'P', ref: 'Sheet1!B1:B2' }]);
  b5.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'B' });
  assert.equal(b5.names()[0].ref, 'Sheet1!$C$1:$C$2');
  assert.equal(b5.get('Sheet1!C2').value, '7');

  const b6 = createBook();
  b6.apply(set('Sheet1', 'ZZ1', '1'));
  assert.throws(() => b6.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'ZZ', count: 1 }), { code: 'LIMIT' });
  assert.throws(() => b6.apply({ op: 'deleteCols', sheet: 'Sheet1', at: 'ZZ', count: 2 }), { code: 'VALIDATION' });
  assert.throws(() => b6.apply({ op: 'deleteCols', sheet: 'Sheet1', at: 'AAA' }), { code: 'VALIDATION' });
  assert.throws(() => b6.apply({ op: 'insertCols', sheet: 'Sheet1', at: '' }), { code: 'VALIDATION' });
  assert.throws(() => b6.apply({ op: 'insertCols', sheet: 'Нет', at: 'A' }), { code: 'NO_SHEET' });
});

test('copy: относительные ссылки, $, листы, перекрытие, пустой источник, LIMIT', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'B2', '=A1+$A1+A$1+$A$1'));
  b.apply({ op: 'copy', from: 'Sheet1!B2', to: 'Sheet1!D5' });
  assert.equal(b.get('Sheet1!D5').input, '=C4+$A4+C$1+$A$1');

  b.apply(set('Sheet1', 'B3', '=SUM($B1:C$3)'));
  b.apply({ op: 'copy', from: 'Sheet1!B3', to: 'Sheet1!D5' });
  assert.equal(b.get('Sheet1!D5').input, '=SUM($B3:E$3)');

  const b2 = createBook();
  b2.apply([set('Sheet1', 'A1', '5'), { op: 'addSheet', name: 'Data' },
    set('Sheet1', 'B2', '=A1+Sheet1!A1+Data!A1')]);
  b2.apply({ op: 'copy', from: 'Sheet1!B2', to: 'Data!C3' });
  assert.equal(b2.get('Data!C3').input, '=B2+Sheet1!B2+Data!B2');

  const b3 = createBook();
  b3.apply([set('Sheet1', 'B2', '=A1'), set('Sheet1', 'B3', '=SUM(A1:B2)')]);
  b3.apply({ op: 'copy', from: 'Sheet1!B2', to: 'Sheet1!A1' });
  assert.equal(b3.get('Sheet1!A1').input, '=#REF!');
  assert.equal(b3.display('Sheet1!A1'), '#REF!');
  b3.apply({ op: 'copy', from: 'Sheet1!B3', to: 'Sheet1!A1' });
  assert.equal(b3.get('Sheet1!A1').input, '=SUM(#REF!)');
  assert.equal(b3.display('Sheet1!A1'), '#REF!');

  const b4 = createBook();
  b4.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '9'), set('Sheet1', 'B2', '8')]);
  b4.apply({ op: 'copy', from: 'Sheet1!A1:A2', to: 'Sheet1!B1' });
  assert.equal(b4.get('Sheet1!B1').value, '1');
  assert.deepEqual(b4.get('Sheet1!B2'), { input: '', type: 'empty', value: null });

  const b5 = createBook();
  b5.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '2')]);
  b5.apply({ op: 'copy', from: 'Sheet1!A1:A2', to: 'Sheet1!A2' });
  assert.equal(b5.display('Sheet1!A1'), '1');
  assert.equal(b5.display('Sheet1!A2'), '1');
  assert.equal(b5.display('Sheet1!A3'), '2');

  const b6 = createBook();
  b6.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '9')]);
  const rev = b6.rev;
  assert.throws(() => b6.apply({ op: 'copy', from: 'Sheet1!A1:A2', to: 'Sheet1!A100000' }), { code: 'LIMIT' });
  assert.equal(b6.rev, rev);
  assert.equal(b6.display('Sheet1!B1'), '9');
  assert.throws(() => b6.apply({ op: 'copy', from: 'Sheet1!A1:B1', to: 'Sheet1!ZZ1' }), { code: 'LIMIT' });
});

test('copy: пересчёт затронутых формул и коды ошибок', () => {
  const seen = [];
  const b = createBook({ onEvaluate: (s, a) => seen.push(`${s}!${a}`) });
  b.apply([set('Sheet1', 'A1', '5'), set('Sheet1', 'B1', '5'),
    set('Sheet1', 'C1', '=B1+1'), set('Sheet1', 'D1', '=A1+1')]);
  seen.length = 0;
  b.apply({ op: 'copy', from: 'Sheet1!A1', to: 'Sheet1!B1' });
  assert.deepEqual(seen, ['Sheet1!C1']);
  assert.equal(b.display('Sheet1!C1'), '6');

  const b2 = createBook({ onEvaluate: (s, a) => seen.push(`${s}!${a}`) });
  b2.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '=A1')]);
  seen.length = 0;
  b2.apply({ op: 'copy', from: 'Sheet1!B1', to: 'Sheet1!C1' });
  assert.equal(b2.get('Sheet1!C1').input, '=B1');
  assert.deepEqual(seen, ['Sheet1!C1']);

  assert.throws(() => b.apply({ op: 'copy', from: 'Нет!A1', to: 'Sheet1!A1' }), { code: 'NO_SHEET' });
  assert.throws(() => b.apply({ op: 'copy', from: 'Sheet1!A1', to: 'Нет!A1' }), { code: 'NO_SHEET' });
  assert.throws(() => b.apply({ op: 'copy', from: 'Sheet1!A1', to: 'Sheet1!A1:B2' }), { code: 'VALIDATION' });
  assert.throws(() => b.apply({ op: 'copy', from: 'Sheet1!A1' }), { code: 'VALIDATION' });
  assert.throws(() => b.apply({ op: 'copy', from: 'Sheet1!A1', to: 'Sheet1!A1', extra: 1 }), { code: 'VALIDATION' });
});

test('move: значения, формулы, диапазоны, назначение и перекрытие', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '2'), set('Sheet1', 'A3', '3'),
    set('Sheet1', 'D1', '=SUM(A1:A2)'), set('Sheet1', 'D2', '=SUM(A1:A3)'),
    set('Sheet1', 'D3', '=SUM(C1:C2)'), set('Sheet1', 'D4', '=C1'), set('Sheet1', 'D5', '=SUM(C1:D1)')]);
  const res = b.apply({ op: 'move', from: 'Sheet1!A1:A2', to: 'Sheet1!C1' });
  assert.deepEqual(res.ops, [{ op: 'move', from: 'Sheet1!A1:A2', to: 'Sheet1!C1' }]);
  assert.equal(b.display('Sheet1!C1'), '1');
  assert.equal(b.display('Sheet1!C2'), '2');
  assert.deepEqual(b.get('Sheet1!A1'), { input: '', type: 'empty', value: null });
  assert.equal(b.get('Sheet1!D1').input, '=SUM(C1:C2)');
  assert.equal(b.display('Sheet1!D1'), '3');
  assert.equal(b.get('Sheet1!D2').input, '=SUM(A1:A3)');
  assert.equal(b.display('Sheet1!D2'), '3');
  assert.equal(b.get('Sheet1!D3').input, '=SUM(#REF!)');
  assert.equal(b.display('Sheet1!D3'), '#REF!');
  assert.equal(b.get('Sheet1!D4').input, '=#REF!');
  assert.equal(b.display('Sheet1!D4'), '#REF!');
  assert.equal(b.get('Sheet1!D5').input, '=SUM(C1:D1)');
  assert.equal(b.display('Sheet1!D5'), '4');

  const b2 = createBook();
  b2.apply([set('Sheet1', 'A1', '5'), set('Sheet1', 'B1', '=A1'), set('Sheet1', 'C1', '=B1*2')]);
  b2.apply({ op: 'move', from: 'Sheet1!B1', to: 'Sheet1!D1' });
  assert.equal(b2.get('Sheet1!D1').input, '=A1');
  assert.equal(b2.display('Sheet1!D1'), '5');
  assert.equal(b2.get('Sheet1!C1').input, '=D1*2');
  assert.equal(b2.display('Sheet1!C1'), '10');

  const b3 = createBook();
  b3.apply([set('Sheet1', 'A1', '5'), set('Sheet1', 'B1', '=A1'), { op: 'addSheet', name: 'Data' }]);
  b3.apply({ op: 'move', from: 'Sheet1!B1', to: 'Data!C1' });
  assert.equal(b3.get('Data!C1').input, '=Sheet1!A1');
  assert.equal(b3.display('Data!C1'), '5');

  const b4 = createBook();
  b4.apply([set('Sheet1', 'A1', '5'), set('Sheet1', 'B1', '=A1'), { op: 'addSheet', name: 'Data' }]);
  b4.apply({ op: 'move', from: 'Sheet1!A1:B1', to: 'Data!A1' });
  assert.equal(b4.display('Data!A1'), '5');
  assert.equal(b4.get('Data!B1').input, '=A1');
  assert.equal(b4.display('Data!B1'), '5');

  const b5 = createBook();
  b5.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '2'), set('Sheet1', 'A2', '3'),
    set('Sheet1', 'C1', '=A1+B1'), { op: 'addSheet', name: 'Data' }]);
  b5.apply({ op: 'move', from: 'Sheet1!B1', to: 'Data!A1' });
  assert.equal(b5.get('Sheet1!C1').input, '=A1+Data!A1');
  assert.equal(b5.display('Sheet1!C1'), '3');

  const b6 = createBook();
  b6.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '2'), set('Sheet1', 'A3', '3'),
    set('Sheet1', 'B1', '9')]);
  b6.apply({ op: 'move', from: 'Sheet1!A1:A2', to: 'Sheet1!A2' });
  assert.deepEqual(b6.get('Sheet1!A1'), { input: '', type: 'empty', value: null });
  assert.equal(b6.display('Sheet1!A2'), '1');
  assert.equal(b6.display('Sheet1!A3'), '2');

  const b7 = createBook();
  b7.apply([set('Sheet1', 'B1', '9'), set('Sheet1', 'C1', '=B1*2')]);
  b7.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!B1' });
  assert.deepEqual(b7.get('Sheet1!B1'), { input: '', type: 'empty', value: null });
  assert.equal(b7.get('Sheet1!C1').input, '=#REF!*2');
  assert.equal(b7.display('Sheet1!C1'), '#REF!');
});

test('move: имена, пересчёт затронутых формул, ошибки и LIMIT', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '2'), set('Sheet1', 'B1', '9'),
    { op: 'defineName', name: 'P', ref: 'Sheet1!A1' },
    { op: 'defineName', name: 'Q', ref: 'Sheet1!B1' },
    { op: 'defineName', name: 'R', ref: 'Sheet1!A1:A3' },
    set('Sheet1', 'D1', '=P+Q')]);
  b.apply({ op: 'move', from: 'Sheet1!A1:A2', to: 'Sheet1!C1' });
  assert.deepEqual(b.names(), [
    { name: 'P', ref: 'Sheet1!$C$1' },
    { name: 'Q', ref: 'Sheet1!$B$1' },
    { name: 'R', ref: 'Sheet1!$A$1:$A$3' },
  ]);
  assert.equal(b.display('Sheet1!D1'), '10');

  const b2 = createBook();
  b2.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '9'),
    { op: 'defineName', name: 'Q', ref: 'Sheet1!B1' }, set('Sheet1', 'D1', '=Q+1')]);
  b2.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!B1' });
  assert.deepEqual(b2.names(), [{ name: 'Q', ref: '#REF!' }]);
  assert.equal(b2.get('Sheet1!D1').input, '=Q+1');
  assert.equal(b2.display('Sheet1!D1'), '#REF!');

  const seen = [];
  const b3 = createBook({ onEvaluate: (s, a) => seen.push(`${s}!${a}`) });
  b3.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '=A1'), set('Sheet1', 'C1', '=B1+1')]);
  seen.length = 0;
  b3.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!E1' });
  assert.deepEqual(seen, ['Sheet1!B1']);
  assert.equal(b3.get('Sheet1!B1').input, '=E1');
  assert.equal(b3.display('Sheet1!C1'), '2');

  const seenMove = [];
  const bm = createBook({ onEvaluate: (s, a) => seenMove.push(`${s}!${a}`) });
  bm.apply([
    { op: 'addSheet', name: 'Sheet2' },
    set('Sheet1', 'C1', '5'), set('Sheet1', 'A1', '=C1'),
  ]);
  seenMove.length = 0;
  bm.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet2!B1' });
  assert.deepEqual(seenMove, ['Sheet2!B1']);
  assert.equal(bm.get('Sheet2!B1').input, '=Sheet1!C1');
  assert.equal(bm.display('Sheet2!B1'), '5');

  assert.throws(() => b3.apply({ op: 'move', from: 'Нет!A1', to: 'Sheet1!A1' }), { code: 'NO_SHEET' });
  assert.throws(() => b3.apply({ op: 'move', from: 'Sheet1!A1:A2', to: 'Sheet1!A100000' }), { code: 'LIMIT' });
  assert.throws(() => b3.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!A1:B2' }), { code: 'VALIDATION' });
  assert.throws(() => b3.apply({ op: 'move', from: 'Sheet1!A1' }), { code: 'VALIDATION' });
});

test('addSheet, renameSheet, removeSheet и ссылки на листы', () => {
  const b = createBook();
  b.apply([{ op: 'addSheet', name: 'B' }, { op: 'addSheet', name: 'A', index: 0 },
    { op: 'addSheet', name: 'Z', index: 99 }]);
  assert.deepEqual(b.sheets(), ['A', 'Sheet1', 'B', 'Z']);
  assert.throws(() => b.apply({ op: 'addSheet', name: 'A' }), { code: 'SHEET_EXISTS' });
  assert.throws(() => b.apply({ op: 'addSheet', name: 'C', index: -1 }), { code: 'VALIDATION' });
  assert.throws(() => b.apply({ op: 'addSheet', name: 'C', index: 1.5 }), { code: 'VALIDATION' });
  assert.throws(() => b.apply({ op: 'addSheet', name: '' }), { code: 'VALIDATION' });
  assert.throws(() => b.apply({ op: 'addSheet', name: 'x'.repeat(65) }), { code: 'VALIDATION' });
  assert.throws(() => b.apply({ op: 'addSheet', name: 'a\u0001b' }), { code: 'VALIDATION' });

  const c = createBook();
  c.apply([set('Sheet1', 'A1', '5'), set('Sheet1', 'B1', '=Sheet1!A1+A1'),
    { op: 'addSheet', name: 'Data' }, set('Data', 'A1', '7'),
    { op: 'set', at: 'Data!B1', input: '=Sheet1!A1' },
    { op: 'defineName', name: 'R', ref: 'Sheet1!A1' }]);
  const r = c.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'Мой лист' });
  assert.deepEqual(r.ops, [{ op: 'renameSheet', sheet: 'Sheet1', name: 'Мой лист' }]);
  assert.deepEqual(c.sheets(), ['Мой лист', 'Data']);
  assert.equal(c.get("'Мой лист'!B1").input, "='Мой лист'!A1+A1");
  assert.equal(c.get('Data!B1').input, "='Мой лист'!A1");
  assert.equal(c.names()[0].ref, "'Мой лист'!$A$1");
  assert.equal(c.display("'Мой лист'!B1"), '10');
  assert.equal(c.display('Data!B1'), '5');
  assert.throws(() => c.apply({ op: 'renameSheet', sheet: 'Мой лист', name: 'Data' }), { code: 'SHEET_EXISTS' });
  assert.throws(() => c.apply({ op: 'renameSheet', sheet: 'Нет', name: 'X' }), { code: 'NO_SHEET' });
  assert.throws(() => c.apply({ op: 'renameSheet', sheet: 'Мой лист', name: 'a\u0000b' }), { code: 'VALIDATION' });

  const seen = [];
  c.onEvaluate = (s, a) => seen.push(`${s}!${a}`);
  seen.length = 0;
  c.apply({ op: 'renameSheet', sheet: 'Мой лист', name: 'Sheet1' });
  assert.deepEqual(seen, []);
  assert.equal(c.get('Sheet1!B1').input, '=Sheet1!A1+A1');
  assert.equal(c.names()[0].ref, 'Sheet1!$A$1');

  const d = createBook();
  d.apply([set('Sheet1', 'A1', '1'), { op: 'addSheet', name: 'Data' },
    set('Data', 'A1', '7'), set('Data', 'B1', '=Sheet1!A1+1'),
    { op: 'defineName', name: 'P', ref: 'Data!A1' }, set('Sheet1', 'C1', '=P+1'),
    set('Sheet1', 'D1', '=Data!A1+1')]);
  assert.throws(() => d.apply({ op: 'removeSheet', sheet: 'Нет' }), { code: 'NO_SHEET' });
  d.apply({ op: 'removeSheet', sheet: 'Data' });
  assert.deepEqual(d.sheets(), ['Sheet1']);
  assert.equal(d.get('Sheet1!D1').input, '=#REF!+1');
  assert.equal(d.display('Sheet1!D1'), '#REF!');
  assert.equal(d.get('Sheet1!C1').input, '=P+1');
  assert.equal(d.display('Sheet1!C1'), '#REF!');
  assert.deepEqual(d.names(), [{ name: 'P', ref: '#REF!' }]);
  assert.throws(() => d.apply({ op: 'removeSheet', sheet: 'Sheet1' }), { code: 'LAST_SHEET' });
  d.undo();
  assert.deepEqual(d.sheets(), ['Sheet1', 'Data']);
  assert.equal(d.display('Data!B1'), '2');
  assert.equal(d.display('Sheet1!C1'), '8');
  assert.equal(d.display('Sheet1!D1'), '8');
  assert.deepEqual(d.names(), [{ name: 'P', ref: 'Data!$A$1' }]);

  const e = createBook();
  assert.throws(() => e.apply({ op: 'removeSheet', sheet: 'Sheet1' }), { code: 'LAST_SHEET' });
});

test('имена: порядок, переопределение, удаление и проверки', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '2'), set('Sheet1', 'A2', '3'),
    { op: 'defineName', name: 'b', ref: 'Sheet1!A1' },
    { op: 'defineName', name: 'A', ref: 'Sheet1!A1:A2' },
    { op: 'defineName', name: 'я', ref: 'Sheet1!A2' },
    { op: 'defineName', name: 'a', ref: 'Sheet1!A1' }]);
  assert.deepEqual(b.names().map((x) => x.name), ['A', 'a', 'b', 'я']);
  assert.deepEqual(b.names()[0], { name: 'A', ref: 'Sheet1!$A$1:$A$2' });
  const res = b.apply({ op: 'defineName', name: 'b', ref: 'Sheet1!A2' });
  assert.deepEqual(res.ops, [{ op: 'defineName', name: 'b', ref: 'Sheet1!A2' }]);
  assert.deepEqual(b.names().find((x) => x.name === 'b'), { name: 'b', ref: 'Sheet1!$A$2' });
  assert.throws(() => b.apply({ op: 'removeName', name: 'нет' }), { code: 'NO_NAME' });
  b.apply({ op: 'removeName', name: 'b' });
  assert.equal(b.names().some((x) => x.name === 'b'), false);
  for (const name of ['A1', 'TRUE', 'false', '1x', 'a-b', '', 'ZZ99']) {
    assert.throws(() => b.apply({ op: 'defineName', name, ref: 'Sheet1!A1' }), { code: 'VALIDATION' }, name);
    assert.throws(() => b.apply({ op: 'removeName', name }), { code: 'VALIDATION' }, name);
  }
  assert.throws(() => b.apply({ op: 'removeName', name: 'true' }), { code: 'VALIDATION' });
  assert.throws(() => b.apply({ op: 'removeName', name: 5 }), { code: 'VALIDATION' });
  assert.throws(() => b.apply({ op: 'removeName', name: 'Нет' }), { code: 'NO_NAME' });
  assert.throws(() => b.apply({ op: 'defineName', name: 'X', ref: 'Нет!A1' }), { code: 'NO_SHEET' });
  assert.throws(() => b.apply({ op: 'defineName', name: 'X', ref: 'Sheet1!A1', extra: 1 }), { code: 'VALIDATION' });

  const seen = [];
  const c = createBook({ onEvaluate: (s, a) => seen.push(`${s}!${a}`) });
  c.apply([set('Sheet1', 'A1', '5'), set('Sheet1', 'A2', '6'),
    { op: 'defineName', name: 'X', ref: 'Sheet1!A1' }, set('Sheet1', 'B1', '=X*2')]);
  seen.length = 0;
  c.apply({ op: 'defineName', name: 'X', ref: 'Sheet1!A1' });
  assert.deepEqual(seen, []);
  c.apply({ op: 'defineName', name: 'X', ref: 'Sheet1!A2' });
  assert.deepEqual(seen, ['Sheet1!B1']);
  assert.equal(c.display('Sheet1!B1'), '12');
  seen.length = 0;
  c.apply({ op: 'removeName', name: 'X' });
  assert.deepEqual(seen, ['Sheet1!B1']);
  assert.equal(c.display('Sheet1!B1'), '#NAME?');
});

test('атомарность пачки, откат и независимость возвращённых объектов', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '=A1+1'),
    { op: 'defineName', name: 'P', ref: 'Sheet1!A1' }]);
  const rev = b.rev;
  const beforeCells = b.cells('Sheet1');
  const beforeNames = b.names();
  const beforeSheets = b.sheets();
  assert.throws(() => b.apply([
    set('Sheet1', 'A1', '100'),
    set('Sheet1', 'B1', '=A1*10'),
    { op: 'addSheet', name: 'New' },
    set('Sheet1', 'C1', '=1+'),
  ]), { code: 'BAD_FORMULA' });
  assert.equal(b.rev, rev);
  assert.deepEqual(b.cells('Sheet1'), beforeCells);
  assert.deepEqual(b.names(), beforeNames);
  assert.deepEqual(b.sheets(), beforeSheets);
  assert.equal(b.display('Sheet1!A1'), '1');
  assert.equal(b.display('Sheet1!B1'), '2');

  assert.throws(() => b.apply([
    { op: 'insertRows', sheet: 'Sheet1', at: 1 },
    { op: 'copy', from: 'Sheet1!A1:A2', to: 'Sheet1!A100000' },
  ]), { code: 'LIMIT' });
  assert.equal(b.rev, rev);
  assert.deepEqual(b.cells('Sheet1'), beforeCells);
  assert.throws(() => b.apply([]), { code: 'VALIDATION' });
  const saved = b.get('Sheet1!A1');
  saved.value = '999';
  saved.input = '999';
  assert.deepEqual(b.get('Sheet1!A1'), { input: '1', type: 'number', value: '1' });
  const list = b.names();
  list[0].ref = 'bad';
  assert.equal(b.names()[0].ref, 'Sheet1!$A$1');
  const cells = b.cells('Sheet1');
  cells[0].value = '999';
  assert.equal(b.cells('Sheet1')[0].value, '1');
  const applied = b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 2 });
  assert.deepEqual(applied.ops, [{ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 2 }]);
  applied.ops[0].at = 999;
  applied.ops[0].sheet = 'Нет';
  b.undo();
  assert.equal(b.get('Sheet1!B1').value, '2');
  b.redo();
  assert.equal(b.get('Sheet1!B3').value, '2');
  b.undo();
  // Неудачная пачка с addSheet не меняет внутренний счётчик листов.
  assert.throws(() => b.apply([
    { op: 'addSheet', name: 'Temp' },
    { op: 'set', at: 'Sheet1!C1', input: '=1+' },
  ]), { code: 'BAD_FORMULA' });
  const first = b.apply({ op: 'addSheet', name: 'New' });
  assert.deepEqual(first.ops, [{ op: 'addSheet', name: 'New', index: 1 }]);
  const doc = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-')), 'b.json');
  b.save(doc);
  const parsed = JSON.parse(fs.readFileSync(doc, 'utf8'));
  assert.equal(parsed.history.nextSheetId, 3);

  const revBeforeBad = b.rev;
  for (const bad of [
    { op: 'set', at: 'A1', input: '1' },
    { op: 'set', at: 'Sheet1!A1:B2', input: '1' },
    { op: 'set', at: 'Sheet1!A1' },
    { op: 'set', at: 'Sheet1!A1', input: 5 },
    { op: 'set', at: 'Sheet1!A1', input: '1', extra: true },
    { op: 'set', at: 5, input: '1' },
    { op: 'insertRows', sheet: 'Sheet1', at: 0 },
    { op: 'insertRows', sheet: 'Sheet1', at: 1.5 },
    { op: 'insertRows', sheet: 'Sheet1', at: 1, count: 0 },
    { op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1.5 },
    { op: 'deleteRows', sheet: 'Sheet1', at: 100000, count: 2 },
    { op: 'unknown' },
    { op: 'removeName' },
    { op: 'removeName', name: 'P', extra: 1 },
    { op: 'addSheet' },
    { op: 'renameSheet', sheet: 'Sheet1' },
    { op: 'copy', from: 'Sheet1!A1' },
    { op: 5 },
  ]) {
    assert.throws(() => b.apply(bad), { code: 'VALIDATION' }, JSON.stringify(bad));
  }
  assert.equal(b.rev, revBeforeBad);
});

test('отмена и повтор операций через снимки', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '=A1+1'),
    { op: 'addSheet', name: 'Data' }, set('Data', 'A1', '5'),
    { op: 'defineName', name: 'P', ref: 'Data!A1' }]);
  b.apply({ op: 'copy', from: 'Sheet1!A1', to: 'Sheet1!C1' });
  assert.equal(b.display('Sheet1!C1'), '1');
  b.undo();
  assert.deepEqual(b.get('Sheet1!C1'), { input: '', type: 'empty', value: null });
  b.redo();
  assert.equal(b.display('Sheet1!C1'), '1');

  b.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'A' });
  assert.equal(b.get('Sheet1!B1').value, '1');
  b.undo();
  assert.equal(b.get('Sheet1!A1').value, '1');
  b.redo();
  assert.equal(b.get('Sheet1!B1').value, '1');
  b.undo();

  b.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!E1' });
  assert.equal(b.get('Sheet1!B1').input, '=E1+1');
  b.undo();
  assert.equal(b.get('Sheet1!A1').value, '1');
  assert.equal(b.get('Sheet1!E1').value, null);
  assert.equal(b.get('Sheet1!B1').input, '=A1+1');
  b.redo();
  assert.equal(b.get('Sheet1!B1').input, '=E1+1');
  b.undo();

  b.apply({ op: 'removeSheet', sheet: 'Data' });
  assert.deepEqual(b.sheets(), ['Sheet1']);
  b.undo();
  assert.deepEqual(b.sheets(), ['Sheet1', 'Data']);
  assert.equal(b.names()[0].ref, 'Data!$A$1');
  b.redo();
  assert.deepEqual(b.names(), [{ name: 'P', ref: '#REF!' }]);
});
