import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createBook, openBook } from '../src/book.js';

const set = (at, input) => ({ op: 'set', at, input });
const cwd = path.resolve(import.meta.dirname, '../python');

test('independent Python calculations agree after mixed revisions and reopening', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gridbook-cross-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'book.json');
  let book = createBook();
  book.apply([
    { op: 'addSheet', name: "Données α" },
    { op: 'defineName', name: 'données', ref: "'Données α'!A1:A6" },
    set('Sheet1!K1', '=SUM(données)'),
    set('Sheet1!K2', '=IFERROR(MATCH(2,données),0)'),
    set('Sheet1!K3', '=SUMIF(données,">=0.1")'),
    set('Sheet1!K4', '=IFERROR(INDEX(données,3),0)'),
  ]);

  function verify(step) {
    book.save(file);
    const check = spawnSync('python3', ['-m', 'gridcheck', file], { cwd, encoding: 'utf8' });
    assert.equal(check.status, 0, 'revision ' + book.rev + ', step ' + step + '\n' + check.stdout + check.stderr);
    assert.equal(JSON.parse(check.stdout).ok, true);
    book = openBook(file);
  }

  let state = 1404;
  function pick(count) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 13) % count;
  }

  const values = ['2', '0.1', "'5", 'TRUE', '=-0.2', '=A1+0.2', '=IFERROR(A2,9)', '=SUM(A1:A8)', ''];
  verify(0);
  for (let step = 1; step <= 45; step++) {
    if (book.sheets().length === 1) book.redo();
    const sheet = pick(2) ? 'Sheet1' : "'Données α'";
    const at = 1 + pick(6);
    const choice = pick(10);
    if (choice < 4) book.apply(set(sheet + '!A' + at, values[pick(values.length)]));
    else if (choice === 4) book.apply({ op: 'insertRows', sheet: 'Données α', at });
    else if (choice === 5) book.apply({ op: 'deleteRows', sheet: 'Données α', at });
    else if (choice === 6) book.apply({ op: 'copy', from: sheet + '!A1:A2', to: sheet + '!B' + at });
    else if (choice === 7) book.apply({ op: 'move', from: sheet + '!A1:A2', to: sheet + '!A' + at });
    else {
      try {
        if (choice === 8) book.undo();
        else book.redo();
      } catch (error) {
        if (!['NOTHING_TO_UNDO', 'NOTHING_TO_REDO'].includes(error.code)) throw error;
      }
    }
    verify(step);
  }
});
