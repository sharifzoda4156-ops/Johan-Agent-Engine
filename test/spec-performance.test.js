import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createBook, openBook } from '../src/book.js';
import { tmpFile, set } from './spec-helpers.js';

test('цепочка 50 000 формул: ввод, значение, пересчёт, отмена, повтор', { timeout: 60000 }, () => {
  const b = createBook();
  const ops = [set('Sheet1', 'A1', '1')];
  for (let i = 2; i <= 50000; i++) ops.push(set('Sheet1', `A${i}`, `=A${i - 1}+1`));
  const t0 = Date.now();
  b.apply(ops);
  assert.equal(b.rev, 1);
  assert.equal(b.display('Sheet1!A50000'), '50000');
  b.apply(set('Sheet1', 'A1', '2'));
  assert.equal(b.display('Sheet1!A50000'), '50001');
  b.undo();
  assert.equal(b.display('Sheet1!A50000'), '50000');
  b.redo();
  assert.equal(b.display('Sheet1!A50000'), '50001');
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 20000, `слишком долго: ${elapsed} мс`);
});

test('цепочка 50 000 формул: сохранение и открытие', { timeout: 60000 }, () => {
  const b = createBook();
  const ops = [set('Sheet1', 'A1', '1')];
  for (let i = 2; i <= 50000; i++) ops.push(set('Sheet1', `A${i}`, `=A${i - 1}+1`));
  b.apply(ops);
  assert.equal(b.display('Sheet1!A50000'), '50000');
  const file = tmpFile();
  const t0 = Date.now();
  b.save(file);
  const o = openBook(file);
  assert.equal(o.rev, 1);
  assert.equal(o.display('Sheet1!A50000'), '50000');
  assert.ok(fs.statSync(file).size > 0);
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 20000, `слишком долго: ${elapsed} мс`);
});

test('тысяча формул SUM(A1:ZZ100000) на почти пустом листе', { timeout: 60000 }, () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Data' },
    set('Data', 'A1', '1'),
    set('Data', 'A2', '2'),
  ]);
  const ops = [];
  for (let i = 1; i <= 1000; i++) {
    ops.push({ op: 'set', at: `Sheet1!A${i}`, input: '=SUM(Data!A1:ZZ100000)' });
  }
  const t0 = Date.now();
  b.apply(ops);
  assert.equal(b.display('Sheet1!A1'), '3');
  assert.equal(b.display('Sheet1!A1000'), '3');
  b.apply(set('Data', 'A1', '10'));
  assert.equal(b.display('Sheet1!A1000'), '12');
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 15000, `слишком долго: ${elapsed} мс`);
});

test('самоцикл через A1:ZZ100000 определяется без перебора площади', { timeout: 10000 }, () => {
  const b = createBook();
  const t0 = Date.now();
  b.apply(set('Sheet1', 'A1', '=SUM(A1:ZZ100000)'));
  assert.equal(b.display('Sheet1!A1'), '#CYCLE!');
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 3000, `слишком долго: ${elapsed} мс`);
});
