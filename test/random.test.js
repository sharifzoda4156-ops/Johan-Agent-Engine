// Случайные последовательности операций: инкрементальный пересчёт сверяется с независимым
// пересчётом на Python, отмена — с запомненными состояниями, отказ — с файлом до него.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createBook, openBook } from '../src/book.js';

const python = path.join(import.meta.dirname, '../python');

function generator(seed) {
  const next = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const int = (n) => Math.floor(next() * n);
  const pick = (list) => list[int(list.length)];
  const sheets = ['Sheet1', 'T', 'Мой лист', "It's"];
  const names = ['n', 'm', 'итог'];
  const q = (s) => (/^(Sheet1|T)$/.test(s) ? s : `'${s.replaceAll("'", "''")}'`);
  const cell = () => `${pick(['', '$'])}${'ABCD'[int(4)]}${pick(['', '$'])}${1 + int(6)}`;
  const ref = () => `${next() < 0.2 ? `${q(pick(sheets))}!` : ''}${cell()}`;
  const range = () => (next() < 0.2 ? pick(names) : `${ref()}:${cell()}`);
  const leaf = () => pick([ref, ref, ref, () => String(int(5)), () => '0.3', () => '"a"', () => 'TRUE', () => pick(names), () => '#REF!',
    () => '999999999999999999'])();
  const expr = (depth) => {
    if (depth > 2) return leaf();
    const e = () => expr(depth + 1);
    return pick([
      leaf, leaf,
      () => `${e()}${pick(['+', '-', '*', '/', '&', '=', '<', '>=', '<>'])}${e()}`,
      () => `-(${e()})`,
      () => `${pick(['SUM', 'MIN', 'MAX', 'AVERAGE', 'COUNT', 'AND', 'OR', 'CONCAT'])}(${range()},${e()})`,
      () => `IF(${e()},${e()},${e()})`,
      () => `IFERROR(${e()},${e()})`,
      () => `ROUND(${e()}/7,${int(4) - 1})`,
      () => `${pick(['ABS', 'LEN', 'NOT'])}(${e()})`,
      () => `SUMIF(${range()},${pick(['">1"', '"<>a"', '1', '"="', '""', ref()])})`,
      () => `SUMIF(A1:B2,">0",${pick(['C1:D2', 'A3:B4'])})`,
      () => `MATCH(${e()},A${1 + int(3)}:A6)`,
      () => `INDEX(${range()},${1 + int(3)},${1 + int(2)})`,
    ])();
  };
  const input = () => pick([() => `=${expr(0)}`, () => `=${expr(0)}`, () => String(int(9) - 3), () => '', () => 'a', () => 'true',
    () => "'5", () => '0.000000000001'])();
  const plainCell = () => `${'ABCD'[int(4)]}${1 + int(6)}`;
  const at = () => `${next() < 0.7 ? 'Sheet1' : q(pick(sheets))}!${plainCell()}`;
  const area = () => (next() < 0.5 ? at() : `${at()}:${plainCell()}`);
  const op = () => pick([
    () => ({ op: 'set', at: at(), input: input() }),
    () => ({ op: 'set', at: at(), input: input() }),
    () => ({ op: 'set', at: at(), input: input() }),
    () => ({ op: 'set', at: at(), input: input() }),
    () => ({ op: pick(['insertRows', 'deleteRows']), sheet: pick(sheets), at: 1 + int(6), count: 1 + int(2) }),
    () => ({ op: pick(['insertCols', 'deleteCols']), sheet: pick(sheets), at: 'ABCD'[int(4)] }),
    () => ({ op: pick(['copy', 'move']), from: area(), to: at() }),
    () => ({ op: 'addSheet', name: pick(sheets), index: int(3) }),
    () => ({ op: 'renameSheet', sheet: pick(sheets), name: pick(sheets) }),
    () => ({ op: 'removeSheet', sheet: pick(sheets) }),
    () => ({ op: 'defineName', name: pick(names), ref: area() }),
    () => ({ op: 'removeName', name: pick(names) }),
  ])();
  return { next, int, op };
}

const snapshot = (book) => JSON.stringify([book.sheets(), book.names(), book.sheets().map((s) => book.cells(s))]);

function verify(file, label) {
  const done = spawnSync('python3', ['-m', 'gridcheck', file], { cwd: python, encoding: 'utf8' });
  assert.equal(done.status, 0, `${label}: ${done.stdout}${done.stderr}`);
}

for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
  test(`случайные операции, зерно ${seed}`, () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-')), 'b.json');
    const { next, int, op } = generator(seed * 7919);
    let evaluated = new Set();
    const onEvaluate = (sheet, addr) => {
      const id = `${sheet}!${addr}`;
      assert.ok(!evaluated.has(id), `${id} вычислена дважды`);
      evaluated.add(id);
    };
    let book = createBook({ onEvaluate });
    const done = [snapshot(book)];
    let undone = [];
    for (let step = 0; step < 250; step++) {
      evaluated = new Set();
      const dice = next();
      const label = `зерно ${seed}, шаг ${step}`;
      if (dice < 0.1 && done.length > 1) {
        book.undo();
        undone.push(done.pop());
        assert.equal(snapshot(book), done.at(-1), label);
      } else if (dice < 0.16 && undone.length) {
        book.redo();
        done.push(undone.pop());
        assert.equal(snapshot(book), done.at(-1), label);
      } else {
        const batch = next() < 0.8 ? op() : [op(), op(), op()];
        const base = next() < 0.15 ? int(book.rev + 1) : undefined;
        const before = snapshot(book);
        const rev = book.rev;
        try {
          book.apply(batch, { base });
          done.push(snapshot(book));
          undone = [];
        } catch (e) {
          assert.ok(e.code, `${label}: ${e.stack}`);
          assert.deepEqual([book.rev, snapshot(book)], [rev, before], label);
        }
      }
      if (step % 25 === 24) {
        book.save(file);
        verify(file, label);
        const bytes = fs.readFileSync(file, 'utf8');
        book = openBook(file, { onEvaluate });
        book.save(file);
        assert.equal(fs.readFileSync(file, 'utf8'), bytes, label);
        assert.equal(snapshot(book), done.at(-1), label);
      }
    }
    while (done.length > 1) {
      evaluated = new Set();
      book.undo();
      done.pop();
      assert.equal(snapshot(book), done.at(-1), `зерно ${seed}: отмена до начала`);
    }
  });
}
