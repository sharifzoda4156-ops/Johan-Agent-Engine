import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createBook, openBook } from '../src/book.js';

const pythonDir = path.resolve(import.meta.dirname, '../python');

function gridcheck(file) {
  return spawnSync('python3', ['-m', 'gridcheck', file], {
    cwd: pythonDir,
    encoding: 'utf8',
  });
}

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gridbook-py-'));
}

function writeJson(file, obj) {
  fs.writeFileSync(file, JSON.stringify(obj), 'utf8');
}

function quoteSheet(name) {
  return `'${name.replaceAll("'", "''")}'`;
}

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function randomBook(seed) {
  const rnd = makeRng(seed);
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = (arr) => arr[int(0, arr.length - 1)];
  const cols = ['A', 'B', 'C', 'D', 'E', 'F'];
  const book = createBook();
  const applied = [];
  let undoable = 0;
  let redoable = 0;
  const extraSheets = ['Data', 'Мой лист', 'S2'];

  const sheetNames = () => book.sheets();
  const addr = (sheet, row, col) => `${quoteSheet(sheet)}!${col}${row}`;
  const randomSheet = () => pick(sheetNames());
  const randomCell = (sheet = randomSheet()) => `${pick(cols)}${int(1, 8)}`;
  const cellRef = (sheet = randomSheet()) => `${quoteSheet(sheet)}!${randomCell(sheet)}`;
  const rangeRef = (sheet = randomSheet(), size = pick(['col', 'row', 'box'])) => {
    const c1 = int(0, cols.length - 2);
    const r1 = int(1, 7);
    if (size === 'col') return `${quoteSheet(sheet)}!${cols[c1]}${r1}:${cols[c1]}${r1 + int(1, 2)}`;
    if (size === 'row') return `${quoteSheet(sheet)}!${cols[c1]}${r1}:${cols[c1 + int(1, 2)]}${r1}`;
    return `${quoteSheet(sheet)}!${cols[c1]}${r1}:${cols[c1 + 1]}${r1 + 1}`;
  };

  const randomFormula = () => {
    const ref = () => cellRef();
    const range = () => rangeRef();
    const names = book.names();
    const exprs = [
      () => `${pick(['0.1', '2', '3.5', '-1.25'])}`,
      () => `${ref()}+${ref()}`,
      () => `${ref()}*2-${pick(['0.1', '1', '3'])}`,
      () => `ROUND(${ref()}+${ref()},1)`,
      () => `IF(${ref()}>0,${ref()},0)`,
      () => `IFERROR(${ref()}/${ref()},0)`,
      () => `${
        pick(['SUM', 'AVERAGE', 'COUNT', 'MIN', 'MAX', 'CONCAT', 'AND', 'OR'])
      }(${range()})`,
      () => `CONCAT(${ref()},"-",${ref()})`,
      () => `SUMIF(${range()},${pick(['">0"', '2', '"<>1"', '""', 'TRUE'])})`,
      () => `MATCH(${ref()},${rangeRef(undefined, pick(['col', 'row']))})`,
      () => `INDEX(${range()},1,1)`,
      () => `LEN("😀x")`,
      () => `${ref()}&"!"`,
      () => `${ref()}=${ref()}`,
      () => `NOT(${ref()}>0)`,
      () => `ABS(-${ref()})`,
    ];
    if (names.length && rnd() < 0.25) return `=${pick(names).name}`;
    if (names.length && rnd() < 0.15) return `=SUM(${pick(names).name})`;
    return `=${pick(exprs)()}`;
  };

  const randomInput = () => {
    if (rnd() < 0.45) return randomFormula();
    return pick([
      'text', "'5", '5', '0.1', '+2.50', '-0', 'TRUE', 'false', '1e3', ' 5',
      "'=1+1", "'true", '', 'a,b"c', 'строка', '0', '-3.75',
    ]);
  };

  const randomSet = () => {
    const sheet = randomSheet();
    return { op: 'set', at: addr(sheet, int(1, 9), pick(cols)), input: randomInput() };
  };

  const randomStructural = () => {
    const kind = pick([
      'insertRows', 'deleteRows', 'insertCols', 'deleteCols',
      'copy', 'move', 'addSheet', 'renameSheet', 'removeSheet',
      'defineName', 'removeName',
    ]);
    const sheet = randomSheet();
    switch (kind) {
      case 'insertRows':
        return { op: kind, sheet, at: int(1, 12), count: int(1, 2) };
      case 'deleteRows':
        return { op: kind, sheet, at: int(1, 12), count: int(1, 2) };
      case 'insertCols':
        return { op: kind, sheet, at: pick(cols), count: int(1, 2) };
      case 'deleteCols':
        return { op: kind, sheet, at: pick(cols), count: int(1, 2) };
      case 'copy':
      case 'move': {
        const fromSheet = sheet;
        const from = rnd() < 0.5
          ? addr(fromSheet, int(1, 7), pick(cols))
          : `${addr(fromSheet, int(1, 6), cols[int(0, 3)])}:${addr(fromSheet, int(2, 7), cols[int(2, 5)])}`;
        // Упорядочим углы диапазона вручную через две ячейки в одной строке/столбце.
        const f = rnd() < 0.5
          ? addr(fromSheet, int(1, 7), pick(cols))
          : `${quoteSheet(fromSheet)}!${cols[int(0, 2)]}${int(1, 3)}:${cols[int(3, 5)]}${int(4, 6)}`;
        return { op: kind, from: rnd() < 0.3 ? from : f, to: addr(fromSheet, int(1, 6), pick(cols)) };
      }
      case 'addSheet':
        return { op: kind, name: pick(extraSheets) + int(1, 99), index: rnd() < 0.5 ? int(0, 5) : undefined };
      case 'renameSheet':
        return { op: kind, sheet, name: `R${int(1, 50)}` };
      case 'removeSheet':
        return { op: kind, sheet };
      case 'defineName': {
        const s = randomSheet();
        const r = rnd() < 0.5
          ? addr(s, int(1, 7), pick(cols))
          : `${quoteSheet(s)}!${cols[int(0, 2)]}${int(1, 3)}:${cols[int(3, 5)]}${int(4, 6)}`;
        return { op: kind, name: pick(['N1', namesSafe()]), ref: r };
      }
      case 'removeName': {
        const ns = book.names();
        if (ns.length) return { op: kind, name: pick(ns).name };
        return { op: 'defineName', name: namesSafe(), ref: addr(sheet, 1, 'A') };
      }
      default:
        return randomSet();
    }
  };
  function namesSafe() {
    return `N${int(1, 20)}`;
  }

  const run = (op, opts) => {
    try {
      book.apply(op, opts);
      undoable += 1;
      redoable = 0;
      applied.push(op);
      return true;
    } catch (e) {
      assert.equal(e.name, 'BookError');
      return false;
    }
  };

  for (let step = 0; step < 80; step++) {
    const roll = rnd();
    if (roll < 0.10) {
      if (undoable > 0) {
        book.undo();
        undoable -= 1;
        redoable += 1;
      }
    } else if (roll < 0.18) {
      if (redoable > 0) {
        book.redo();
        redoable -= 1;
        undoable += 1;
      }
    } else if (roll < 0.60) {
      // Пачка команд содержимого.
      const ops = Array.from({ length: int(1, 4) }, randomSet);
      const base = rnd() < 0.25 ? int(0, book.rev) : undefined;
      run(ops.length === 1 && rnd() < 0.3 ? ops[0] : ops, base !== undefined && ops.length === 1 ? { base } : undefined);
    } else if (roll < 0.85) {
      const op = randomStructural();
      const opts = rnd() < 0.3 ? { base: int(0, book.rev) } : undefined;
      if (op.index === undefined) delete op.index;
      run(op, opts);
    } else {
      // На всякий случай проверим пачку с несколькими операциями.
      const ops = [randomSet(), randomSet()];
      run(ops);
    }
  }
  return book;
}

test('Python gridcheck: случайные последовательности операций и сверка v2', () => {
  for (const seed of [1, 7, 42]) {
    const book = randomBook(seed);
    assert.ok(book.sheets().length >= 1);
    const dir = tmpdir();
    const file = path.join(dir, 'book.json');
    book.save(file);
    const saved = fs.readFileSync(file, 'utf8');
    assert.ok(saved.endsWith('\n'));
    const reopened = path.join(dir, 'reopened.json');
    openBook(file).save(reopened);
    assert.equal(fs.readFileSync(reopened, 'utf8'), saved, `seed ${seed}: save/open не совпал`);

    const p = gridcheck(file);
    assert.equal(p.status, 0, `seed ${seed}: ${p.stdout}${p.stderr}`);
    const out = JSON.parse(p.stdout);
    const doc = JSON.parse(saved);
    const cellsCount = doc.sheets.reduce((n, s) => n + Object.keys(s.cells).length, 0);
    const formulasCount = doc.sheets.reduce(
      (n, s) => n + Object.values(s.cells).filter((c) => c.input.startsWith('=')).length,
      0,
    );
    assert.deepEqual(out, { cells: cellsCount, formulas: formulasCount, ok: true });
    assert.equal(p.stdout, JSON.stringify(out).replace(/\s+/g, '') + '\n');

    // Подмена одного сохранённого значения: ровно одна жалоба, зависимые считаются верно.
    const targetSheet = doc.sheets.find((s) => Object.values(s.cells).some((c) => c.type !== 'empty'));
    assert.ok(targetSheet);
    const addr = Object.keys(targetSheet.cells).sort()[0];
    const cell = targetSheet.cells[addr];
    if (!cell) continue;
    const originalStored = { type: cell.type, value: cell.value };
    if (cell.type === 'number') cell.value = cell.value === '123456.5' ? '123.5' : '123456.5';
    else if (cell.type === 'text') cell.value = `${cell.value}!`;
    else if (cell.type === 'bool') cell.value = !cell.value;
    else if (cell.type === 'error') cell.value = cell.value === '#N/A' ? '#VALUE!' : '#N/A';
    else continue;
    const tampered = path.join(dir, 'tampered.json');
    writeJson(tampered, doc);
    const tp = gridcheck(tampered);
    assert.equal(tp.status, 1, `seed ${seed}: ${tp.stdout}${tp.stderr}`);
    const tOut = JSON.parse(tp.stdout);
    assert.equal(tOut.ok, false);
    assert.equal(tOut.cells, cellsCount);
    assert.equal(tOut.formulas, formulasCount);
    assert.equal(tOut.mismatches.length, 1);
    assert.equal(tOut.mismatches[0].sheet, targetSheet.name);
    assert.equal(tOut.mismatches[0].at, addr);
    assert.deepEqual(tOut.mismatches[0].expected, originalStored);
    assert.deepEqual(tOut.mismatches[0].stored, { type: cell.type, value: cell.value });
  }
});

test('Python gridcheck: перенос v1 и сверка результата', () => {
  const dir = tmpdir();
  const v1file = path.join(dir, 'v1.json');
  writeJson(v1file, {
    version: 1,
    sheets: [
      {
        name: 'Sheet1',
        cells: {
          A1: 5, B1: '5', C1: 0.30000000000000004, D1: '=1+',
          E1: '=A1*2', F1: true, G1: '=A1/0', H1: 'текст',
          I1: 'true', J1: '', K1: "'x",
        },
      },
      { name: 'Data', cells: { A1: 7 } },
    ],
    names: { N: 'Data!A1', BAD: 'Нет!A1', R: 'Sheet1!A1:B1' },
  });
  const v2file = path.join(dir, 'v2.json');
  openBook(v1file).save(v2file);
  const p = gridcheck(v2file);
  assert.equal(p.status, 0, `${p.stdout}${p.stderr}`);
  const out = JSON.parse(p.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.cells, 12);
  assert.equal(out.formulas, 2);
});

test('Python gridcheck: CLI ничего не пишет на диск', () => {
  const dir = tmpdir();
  const pkg = path.join(dir, 'gridcheck');
  fs.cpSync(path.join(pythonDir, 'gridcheck'), pkg, { recursive: true });
  const missing = path.join(dir, 'missing.json');
  const listFiles = (root) => {
    const out = [];
    const walk = (d) => {
      for (const name of fs.readdirSync(d).sort()) {
        const p = path.join(d, name);
        if (fs.statSync(p).isDirectory()) walk(p);
        else out.push(path.relative(root, p));
      }
    };
    walk(root);
    return out;
  };
  const before = listFiles(dir);
  const env = { ...process.env };
  delete env.PYTHONDONTWRITEBYTECODE;
  const p = spawnSync('python3', ['-m', 'gridcheck', missing], {
    cwd: dir, encoding: 'utf8', env,
  });
  assert.equal(p.status, 2);
  assert.equal(p.stdout, '{"error":"BAD_FILE"}\n');
  assert.deepEqual(listFiles(dir), before);
});
