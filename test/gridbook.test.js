import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createBook, openBook } from '../src/book.js';
import { toCsv } from '../src/csv.js';
import { renderSheet } from '../src/render.js';

const set = (at, input) => ({ op: 'set', at: `Sheet1!${at}`, input });
const cli = (...args) => spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../src/cli.js'), ...args], { encoding: 'utf8' });

function sample() {
  const book = createBook();
  book.apply([set('A1', '2'), set('A2', '3'), set('A3', '=SUM(A1:A2)*10'), set('B1', 'итого'), set('B2', '=B1&": "&A3')]);
  return book;
}

test('формулы считаются и пересчитываются', () => {
  const book = sample();
  assert.equal(book.display('Sheet1!A3'), '50');
  assert.equal(book.display('Sheet1!B2'), 'итого: 50');
  book.apply(set('A1', '7'));
  assert.equal(book.display('Sheet1!B2'), 'итого: 100');
  assert.throws(() => book.apply(set('C1', '=1+')), { code: 'BAD_FORMULA' });
});

test('вставка и удаление строк двигают ссылки', () => {
  const book = sample();
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 2 });
  assert.equal(book.display('Sheet1!A5'), '50');
  book.apply(set('A3', '1'));
  assert.equal(book.display('Sheet1!A5'), '40');
  book.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 2 });
  assert.equal(book.display('Sheet1!A3'), '40');
});

test('листы, имена, отмена', () => {
  const book = sample();
  book.apply([{ op: 'addSheet', name: 'Rates' }, { op: 'set', at: 'Rates!A1', input: '4' }, { op: 'defineName', name: 'RATE', ref: 'Rates!A1' }]);
  book.apply(set('C1', '=RATE*Rates!A1'));
  assert.equal(book.display('Sheet1!C1'), '16');
  book.apply(set('A1', '100'));
  book.undo();
  assert.equal(book.display('Sheet1!A1'), '2');
  assert.throws(() => book.display('Нет!A1'), { code: 'NO_SHEET' });
});

test('файл, показ и CSV', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-')), 'b.json');
  sample().save(file);
  const book = openBook(file);
  assert.equal(toCsv(book, 'Sheet1'), '2,итого\n3,итого: 50\n50,\n');
  assert.equal(renderSheet(book, 'Sheet1'), '  | A  | B\n1 |  2 | итого\n2 |  3 | итого: 50\n3 | 50 |\n');
});

test('команда', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-')), 'b.json');
  assert.equal(cli(file, 'set', 'Sheet1!A1', '5').status, 0);
  assert.equal(cli(file, 'set', 'Sheet1!A2', '=A1*3').status, 0);
  assert.equal(cli(file, 'get', 'Sheet1!A2').stdout, '15\n');
  const bad = cli(file, 'get', 'Sheet1!');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^VALIDATION: /);
});
