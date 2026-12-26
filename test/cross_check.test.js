import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createBook, openBook } from '../src/book.js';

const PY_DIR = path.resolve(import.meta.dirname, '../python');

function runGridcheck(file) {
  const res = spawnSync('python3', ['-m', 'gridcheck', file], {
    cwd: PY_DIR,
    encoding: 'utf8',
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sheetRef(name) {
  return /^[\p{L}_][\p{L}0-9_]*$/u.test(name) && !/^[A-Za-z]{1,3}[0-9]+$/.test(name)
    ? name
    : `'${name.replaceAll("'", "''")}'`;
}

test('сверка на Python: миграция examples/budget.json -> v2 сходится на 100%', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-xc-'));
  const v2File = path.join(dir, 'budget-v2.json');
  const budgetPath = path.resolve(import.meta.dirname, '../examples/budget.json');
  const book = openBook(budgetPath);
  book.save(v2File);

  const check = runGridcheck(v2File);
  assert.equal(check.status, 0, check.stdout + check.stderr);
  const parsed = JSON.parse(check.stdout);
  assert.equal(parsed.ok, true);
  assert.ok(parsed.cells > 20);
  assert.ok(parsed.formulas > 10);
});

test('сверка на Python: случайные последовательности операций, отмен, повторов и stale-base OT', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-fuzz-'));
  const file = path.join(dir, 'fuzz.json');
  const rand = mulberry32(140014);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const cols = ['A', 'B', 'C', 'D', 'E'];

  let book = createBook();
  book.apply([
    { op: 'addSheet', name: 'Мой лист' },
    { op: 'set', at: 'Sheet1!A1', input: '0.1' },
    { op: 'set', at: 'Sheet1!A2', input: '0.2' },
    { op: 'set', at: 'Sheet1!B1', input: '=A1+A2' },
    { op: 'set', at: "'Мой лист'!A1", input: '10' },
    { op: 'defineName', name: 'BASE_VAL', ref: "'Мой лист'!A1" },
  ]);

  let sheetCounter = 2;

  for (let step = 0; step < 120; step++) {
    const sheets = book.sheets();
    const s = pick(sheets);
    const sRef = sheetRef(s);
    const c1 = pick(cols);
    const r1 = 1 + Math.floor(rand() * 8);
    const action = Math.floor(rand() * 14);

    try {
      if (action <= 3) {
        // set число, текст, bool, очистка или формула (включая SUMIF/MATCH/INDEX/IF/IFERROR/циклы)
        const c2 = pick(cols);
        const r2 = 1 + Math.floor(rand() * 8);
        const otherS = sheetRef(pick(sheets));
        const inputs = [
          '',
          '0.1',
          '-2.5',
          '100',
          '0',
          'true',
          'FALSE',
          "'5",
          "'=notformula",
          'текст, "с" кавычками',
          `=${c2}${r2}+0.2`,
          `=SUM(${c1}1:${c2}${r2})`,
          `=AVERAGE(${c1}1:${c2}${r2})`,
          `=COUNT(A1:E8,1,"x")`,
          `=MIN(A1:C5)+MAX(A1:C5)`,
          `=ROUND(${c2}${r2}/3,2)`,
          `=IF(${c2}${r2}>0,${otherS}!A1,BASE_VAL)`,
          `=IFERROR(${c2}${r2}/0,42)`,
          `=AND(A1:B3)`,
          `=OR(A1:B3,FALSE)`,
          `=CONCAT(A1:B2,"-",LEN(A1))`,
          `=SUMIF(A1:A6,">0",B1:B6)`,
          `=SUMIF(A1:A6,"<>0")`,
          `=MATCH(100,A1:A8)`,
          `=INDEX(A1:E8,${1 + Math.floor(rand() * 8)},${1 + Math.floor(rand() * 5)})`,
        ];
        const useStale = rand() < 0.2 && book.rev > 0;
        const base = useStale ? Math.floor(rand() * book.rev) : book.rev;
        book.apply({ op: 'set', at: `${sRef}!${c1}${r1}`, input: pick(inputs) }, { base });
      } else if (action === 4) {
        book.apply({ op: 'insertRows', sheet: s, at: 1 + Math.floor(rand() * 6), count: 1 + Math.floor(rand() * 2) });
      } else if (action === 5) {
        book.apply({ op: 'deleteRows', sheet: s, at: 1 + Math.floor(rand() * 6), count: 1 + Math.floor(rand() * 2) });
      } else if (action === 6) {
        book.apply({ op: 'insertCols', sheet: s, at: pick(['A', 'B', 'C']), count: 1 });
      } else if (action === 7) {
        book.apply({ op: 'deleteCols', sheet: s, at: pick(['A', 'B', 'C']), count: 1 });
      } else if (action === 8) {
        const destS = sheetRef(pick(sheets));
        book.apply({ op: 'copy', from: `${sRef}!A1:B3`, to: `${destS}!${pick(['C', 'D'])}${1 + Math.floor(rand() * 4)}` });
      } else if (action === 9) {
        const destS = sheetRef(pick(sheets));
        book.apply({ op: 'move', from: `${sRef}!A1:B2`, to: `${destS}!${pick(['C', 'D'])}${1 + Math.floor(rand() * 4)}` });
      } else if (action === 10) {
        if (sheets.length < 4) {
          book.apply({ op: 'addSheet', name: `Лист_${sheetCounter++}`, index: Math.floor(rand() * (sheets.length + 1)) });
        } else {
          book.apply({ op: 'renameSheet', sheet: s, name: `Переим ${sheetCounter++}` });
        }
      } else if (action === 11 && sheets.length > 2) {
        book.apply({ op: 'removeSheet', sheet: s });
      } else if (action === 12) {
        book.apply({ op: 'defineName', name: pick(['BASE_VAL', 'RANGE_A']), ref: `${sRef}!A1:B3` });
      } else if (action === 13) {
        if (rand() < 0.6) book.undo();
        else book.redo();
      }
    } catch (e) {
      // Ожидаемые отказы операций в случайном потоке (CONFLICT, NO_SHEET, NOTHING_TO_REDO и т.д.)
      assert.ok(e.code, `неожиданная ошибка без code: ${e}`);
    }

    // Каждые 15 шагов сохраняем, переоткрываем и сверяем через Python gridcheck!
    if (step % 15 === 14) {
      book.save(file);
      const check = runGridcheck(file);
      assert.equal(check.status, 0, `шаг ${step}: ${check.stdout} ${check.stderr}`);
      const parsed = JSON.parse(check.stdout);
      assert.equal(parsed.ok, true);
      // Переоткрытие v2 должно давать те же байты при сохранении
      const bytesBefore = fs.readFileSync(file, 'utf8');
      book = openBook(file);
      book.save(file);
      assert.equal(fs.readFileSync(file, 'utf8'), bytesBefore);
    }
  }
});

test('сверка на Python: книга с 10 000 цепочкой формул и 1000 огромными диапазонами A1:ZZ100000', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-bigpy-'));
  const file = path.join(dir, 'big.json');
  const b = createBook();
  const ops = [
    { op: 'addSheet', name: 'Data' },
    { op: 'set', at: 'Data!A1', input: '1' },
    { op: 'set', at: 'Data!ZZ100000', input: '2' },
    { op: 'set', at: 'Sheet1!A1', input: '1' },
  ];
  for (let i = 2; i <= 10000; i++) {
    ops.push({ op: 'set', at: `Sheet1!A${i}`, input: `=A${i - 1}+1` });
  }
  for (let i = 1; i <= 1000; i++) {
    ops.push({ op: 'set', at: `Sheet1!B${i}`, input: '=SUM(Data!A1:ZZ100000)' });
  }
  b.apply(ops);
  b.save(file);

  const check = runGridcheck(file);
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.equal(check.stdout, '{"cells":11002,"formulas":10999,"ok":true}\n');
});
