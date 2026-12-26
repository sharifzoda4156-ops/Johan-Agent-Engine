import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';
import { BookError } from '../src/errors.js';
import { set } from './spec-helpers.js';

test('createBook: один пустой лист Sheet1, ревизия 0, пустые ячейки', () => {
  const b = createBook();
  assert.equal(b.rev, 0);
  assert.deepEqual(b.sheets(), ['Sheet1']);
  assert.deepEqual(b.names(), []);
  assert.deepEqual(b.cells('Sheet1'), []);
  assert.deepEqual(b.get('Sheet1!A1'), { input: '', type: 'empty', value: null });
  assert.equal(b.display('Sheet1!A1'), '');
});

test('createBook принимает необязательный параметр и поле onEvaluate', () => {
  assert.equal(createBook().rev, 0);
  assert.equal(createBook({}).rev, 0);
  assert.equal(createBook({ onEvaluate() {} }).rev, 0);
});

test('apply принимает одну операцию и возвращает rev и массив канонических операций', () => {
  const b = createBook();
  const r = b.apply(set('Sheet1', 'b2', '=sum(a1:a2)'));
  assert.equal(r.rev, 1);
  assert.deepEqual(r.ops, [{ op: 'set', at: 'Sheet1!B2', input: '=SUM(A1:A2)' }]);
  assert.equal(b.rev, 1);
});

test('apply принимает пачку операций за одну ревизию', () => {
  const b = createBook();
  const r = b.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '2')]);
  assert.equal(r.rev, 1);
  assert.equal(r.ops.length, 2);
  assert.equal(b.rev, 1);
  assert.equal(b.get('Sheet1!A2').value, '2');
});

test('get: типы и представления значений', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '12.5'),
    set('Sheet1', 'B1', 'привет'),
    set('Sheet1', 'C1', 'TRUE'),
    set('Sheet1', 'D1', '=1/0'),
    set('Sheet1', 'E1', ''),
  ]);
  assert.deepEqual(b.get('Sheet1!A1'), { input: '12.5', type: 'number', value: '12.5' });
  assert.deepEqual(b.get('Sheet1!B1'), { input: 'привет', type: 'text', value: 'привет' });
  assert.deepEqual(b.get('Sheet1!C1'), { input: 'TRUE', type: 'bool', value: true });
  assert.deepEqual(b.get('Sheet1!D1'), { input: '=1/0', type: 'error', value: '#DIV/0!' });
  assert.deepEqual(b.get('Sheet1!E1'), { input: '', type: 'empty', value: null });
  assert.equal(b.display('Sheet1!C1'), 'TRUE');
  assert.equal(b.display('Sheet1!D1'), '#DIV/0!');
});

test('cells: заполненные ячейки построчно, text совпадает с display', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'B2', 'низ'),
    set('Sheet1', 'A2', '2'),
    set('Sheet1', 'B1', '=1/0'),
    set('Sheet1', 'A1', '1'),
  ]);
  const cells = b.cells('Sheet1');
  assert.deepEqual(cells.map((c) => c.at), ['A1', 'B1', 'A2', 'B2']);
  for (const c of cells) {
    assert.equal(c.text, b.display(`Sheet1!${c.at}`));
  }
  assert.deepEqual(cells[0], { at: 'A1', input: '1', type: 'number', value: '1', text: '1' });
  assert.deepEqual(cells[1], { at: 'B1', input: '=1/0', type: 'error', value: '#DIV/0!', text: '#DIV/0!' });
});

test('возвращённые объекты принадлежат вызывающему', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '5'), set('Sheet1', 'A2', 'текст'),
    { op: 'defineName', name: 'X', ref: 'Sheet1!A1' }]);
  const g = b.get('Sheet1!A1');
  g.input = '9';
  g.value = '9';
  g.type = 'text';
  assert.deepEqual(b.get('Sheet1!A1'), { input: '5', type: 'number', value: '5' });

  const cs = b.cells('Sheet1');
  cs[0].at = 'Z9';
  cs.push({ at: 'Z10' });
  assert.equal(b.cells('Sheet1').length, 2);

  const ns = b.names();
  ns[0].ref = 'Sheet1!A2';
  ns.push({ name: 'Y', ref: 'Sheet1!A2' });
  assert.deepEqual(b.names(), [{ name: 'X', ref: 'Sheet1!$A$1' }]);

  const r = b.apply(set('Sheet1', 'B1', '1'));
  r.ops[0].at = 'Sheet1!Z9';
  assert.equal(b.get('Sheet1!B1').value, '1');
});

test('names: сортировка по кодовым точкам и абсолютные ссылки с $', () => {
  const b = createBook();
  b.apply([
    { op: 'defineName', name: 'zeta', ref: 'Sheet1!B3' },
    { op: 'defineName', name: 'Alpha', ref: 'Sheet1!A1:B2' },
    { op: 'defineName', name: 'beta', ref: 'Sheet1!A1' },
  ]);
  assert.deepEqual(b.names(), [
    { name: 'Alpha', ref: 'Sheet1!$A$1:$B$2' },
    { name: 'beta', ref: 'Sheet1!$A$1' },
    { name: 'zeta', ref: 'Sheet1!$B$3' },
  ]);
});

test('undo и redo возвращают новую ревизию', () => {
  const b = createBook();
  const r = b.apply(set('Sheet1', 'A1', '1'));
  assert.equal(r.rev, 1);
  const u = b.undo();
  assert.deepEqual(u, { rev: 2 });
  assert.equal(b.rev, 2);
  assert.equal(b.get('Sheet1!A1').type, 'empty');
  const rd = b.redo();
  assert.deepEqual(rd, { rev: 3 });
  assert.equal(b.rev, 3);
  assert.equal(b.get('Sheet1!A1').value, '1');
});

test('NOTHING_TO_UNDO и NOTHING_TO_REDO', () => {
  const b = createBook();
  assert.throws(() => b.undo(), (e) => e instanceof BookError && e.code === 'NOTHING_TO_UNDO');
  assert.throws(() => b.redo(), (e) => e instanceof BookError && e.code === 'NOTHING_TO_REDO');
});

test('ошибки интерфейса — BookError с полем code', () => {
  const b = createBook();
  assert.throws(() => b.apply({ op: 'unknown' }), (e) => e instanceof BookError && e.code === 'VALIDATION');
  assert.throws(() => b.get('Sheet1!'), (e) => e instanceof BookError && e.code === 'VALIDATION');
  assert.throws(() => b.get('Нет!A1'), (e) => e instanceof BookError && e.code === 'NO_SHEET');
});
