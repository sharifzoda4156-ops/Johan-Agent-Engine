import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createBook, openBook } from '../src/book.js';
import { set, tmpFile } from './spec-helpers.js';

test('возвращённые apply ops принадлежат вызывающему и не меняют историю', () => {
  const b = createBook();
  const r = b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1 });
  r.ops[0].at = 5;
  b.apply(set('Sheet1', 'A1', '2'), { base: 0 });
  assert.equal(b.get('Sheet1!A2').value, '2');

  const c = createBook();
  const r2 = c.apply({ op: 'insertRows', sheet: 'Sheet1', at: 2, count: 1 });
  r2.ops[0].count = 5;
  c.apply(set('Sheet1', 'A3', '1'), { base: 0 });
  assert.equal(c.get('Sheet1!A4').value, '1');
});

test('астральная буква Unicode в имени листа — допустимый идентификатор', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: '𐐀' },
    set('𐐀', 'A1', '5'),
    set('Sheet1', 'A1', "='𐐀'!A1"),
  ]);
  assert.equal(b.get('Sheet1!A1').input, '=𐐀!A1');
  assert.equal(b.display('Sheet1!A1'), '5');
  const file = tmpFile();
  b.save(file);
  const opened = openBook(file);
  assert.equal(opened.display('Sheet1!A1'), '5');
  fs.unlinkSync(file);
  assert.ok(path.isAbsolute(file));
});

test('set формулы и структурная правка в одной пачке вычисляют новую формулу один раз', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push(`${sheet}!${addr}`) });
  b.apply(set('Sheet1', 'A1', '5'));
  calls.length = 0;
  b.apply([
    set('Sheet1', 'B1', '=A1'),
    { op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 },
  ]);
  assert.deepEqual(calls, ['Sheet1!B2']);
  assert.equal(b.get('Sheet1!B2').input, '=A2');
  assert.equal(b.display('Sheet1!B2'), '5');
});

test('undo переименования с именем не пересчитывает формулу, если значение то же', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push(`${sheet}!${addr}`) });
  b.apply([
    set('Sheet1', 'A1', '5'),
    { op: 'defineName', name: 'X', ref: 'Sheet1!A1' },
    set('Sheet1', 'B1', '=X'),
  ]);
  b.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'Data' });
  calls.length = 0;
  b.undo();
  assert.deepEqual(calls, []);
  assert.equal(b.display('Sheet1!B1'), '5');
});

test('renameSheet с новым именем включает ранее #REF! ссылку на этот лист', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Data2' },
    set('Data2', 'B1', '=X!A1'),
  ]);
  assert.equal(b.display('Data2!B1'), '#REF!');
  b.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'X' });
  assert.equal(b.get('Data2!B1').input, '=X!A1');
  assert.equal(b.display('Data2!B1'), '0');
});

test('устаревший deleteRows на границе вставки сдвигает удаляемый диапазон', () => {
  const b = createBook();
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 2, count: 1 });
  const r = b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 }, { base: 0 });
  assert.deepEqual(r.ops, [{ op: 'deleteRows', sheet: 'Sheet1', at: 3, count: 1 }]);
});
