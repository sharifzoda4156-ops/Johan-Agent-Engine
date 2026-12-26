import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createBook } from '../src/book.js';
import { set, tmpFile } from './spec-helpers.js';

test('сохранённая книга версии 2 проходит независимую сверку на Python', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Мой лист', index: 1 },
    { op: 'addSheet', name: 'Cycle' },
    set('Sheet1', 'A1', '10'),
    set('Sheet1', 'A2', '20'),
    set('Sheet1', 'A3', '30'),
    set('Sheet1', 'B1', '=SUM(A1:A3)'),
    set('Sheet1', 'B2', '=SUMIF(A1:A3,">15",A1:A3)'),
    set('Sheet1', 'B3', '=MATCH(20,A1:A3)'),
    set('Sheet1', 'B4', '=INDEX(A1:A3,3)'),
    set('Sheet1', 'C1', '=0.1+0.2'),
    set('Sheet1', 'C2', '=LEN("😀")'),
    set('Sheet1', 'C3', '=IF(TRUE,1,1/0)'),
    set('Sheet1', 'C4', '=ROUND(1.005,2)'),
    set('Sheet1', 'D1', '=1/0'),
    set('Мой лист', 'A1', '5'),
    { op: 'defineName', name: 'RATE', ref: "'Мой лист'!A1" },
    set('Sheet1', 'E1', '=RATE*2'),
    set('Cycle', 'A1', '=B1'),
    set('Cycle', 'B1', '=A1'),
  ]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 2, count: 1 });
  b.apply({ op: 'copy', from: 'Sheet1!B1', to: 'Sheet1!B6' });
  b.apply(set('Sheet1', 'A6', '1'));
  const file = tmpFile();
  b.save(file);
  const root = path.resolve(import.meta.dirname, '..');
  const res = spawnSync('python3', ['-m', 'gridcheck', file], {
    cwd: path.join(root, 'python'),
    encoding: 'utf8',
    timeout: 20000,
  });
  assert.equal(res.status, 0, `stdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout, /"ok":true/);
  const out = JSON.parse(res.stdout);
  let cells = 0;
  let formulas = 0;
  for (const s of b.sheets()) {
    for (const c of b.cells(s)) {
      cells++;
      if (c.input.startsWith('=')) formulas++;
    }
  }
  assert.equal(out.cells, cells);
  assert.equal(out.formulas, formulas);
});
