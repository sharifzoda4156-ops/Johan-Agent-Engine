import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createBook, openBook } from '../src/book.js';
import { BookError } from '../src/errors.js';
import { canonical, cell, writeV2, tmpDir, set, qsheet } from './spec-helpers.js';

const root = path.resolve(import.meta.dirname, '..');

test('версия 2: канонический JSON, ключи по кодовым точкам, без пробелов, не-ASCII как есть, \\n в конце', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'book.json');
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Мой лист', index: 1 },
    set('Sheet1', 'A1', '2'),
    set('Sheet1', 'A2', '=A1+1'),
    set('Sheet1', 'B1', 'привет'),
    set('Sheet1', 'B2', "'5"),
    set('Sheet1', 'B3', 'TRUE'),
    set('Sheet1', 'B4', '=1/0'),
    set('Sheet1', 'C1', ''),
    set('Мой лист', 'B2', '=Sheet1!A2*2'),
    { op: 'defineName', name: 'X', ref: 'Sheet1!A2' },
    { op: 'defineName', name: 'R', ref: "'Мой лист'!B2" },
  ]);
  b.save(file);
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(raw.endsWith('\n'));
  assert.equal(raw.indexOf('\n'), raw.length - 1);
  assert.ok(raw.includes('привет'));
  assert.ok(raw.includes('Мой лист'));
  assert.ok(!raw.includes('\\u04'));
  const doc = JSON.parse(raw);
  assert.deepEqual(Object.keys(doc), ['history', 'names', 'rev', 'sheets', 'v']);
  assert.equal(doc.v, 2);
  assert.equal(doc.rev, b.rev);
  assert.deepEqual(doc.sheets.map((s) => s.name), ['Sheet1', 'Мой лист']);
  assert.equal(raw, `${canonical(doc)}\n`);
  assert.deepEqual(doc.names, Object.fromEntries(b.names().map((n) => [n.name, n.ref])));
  assert.deepEqual(doc.names, { R: "'Мой лист'!$B$2", X: 'Sheet1!$A$2' });

  const sheet1 = doc.sheets[0].cells;
  assert.ok(!('C1' in sheet1));
  assert.deepEqual(sheet1.A1, { input: '2', type: 'number', value: '2' });
  assert.deepEqual(sheet1.A2, { input: '=A1+1', type: 'number', value: '3' });
  assert.deepEqual(sheet1.B1, { input: 'привет', type: 'text', value: 'привет' });
  assert.deepEqual(sheet1.B2, { input: "'5", type: 'text', value: '5' });
  assert.deepEqual(sheet1.B3, { input: 'TRUE', type: 'bool', value: true });
  assert.deepEqual(sheet1.B4, { input: '=1/0', type: 'error', value: '#DIV/0!' });
  for (const s of doc.sheets) {
    for (const [addr, value] of Object.entries(s.cells)) {
      assert.deepEqual(value, b.get(`${qsheet(s.name)}!${addr}`));
    }
  }
});

test('открыть и сохранить версию 2 — те же байты', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'book.json');
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Второй', index: 0 },
    set('Sheet1', 'A1', '2'),
    set('Sheet1', 'A2', '=A1*3'),
    set('Второй', 'B2', "'x,y"),
    { op: 'defineName', name: 'N', ref: 'Sheet1!A1' },
  ]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  b.undo();
  b.save(file);
  const raw = fs.readFileSync(file, 'utf8');
  const b2 = openBook(file);
  const file2 = path.join(dir, 'book2.json');
  b2.save(file2);
  assert.equal(fs.readFileSync(file2, 'utf8'), raw);
  b2.save(file);
  assert.equal(fs.readFileSync(file, 'utf8'), raw);
});

test('openBook версии 2 продолжает rev, отмену, повтор и старые base', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'book.json');
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '10'), set('Sheet1', 'A2', '=A1+1')]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  b.apply(set('Sheet1', 'B1', '5'));
  b.undo();
  assert.equal(b.rev, 4);
  b.save(file);

  const o = openBook(file);
  assert.equal(o.rev, 4);
  assert.equal(o.sheets().length, 1);
  assert.equal(o.display('Sheet1!A3'), '11');
  assert.equal(o.get('Sheet1!B1').type, 'empty');

  o.apply(set('Sheet1', 'B2', '7'));
  assert.equal(o.rev, 5);
  o.undo();
  assert.equal(o.rev, 6);
  assert.equal(o.get('Sheet1!B2').type, 'empty');
  o.redo();
  assert.equal(o.rev, 7);
  assert.equal(o.get('Sheet1!B2').value, '7');
  o.undo();
  o.undo();
  assert.equal(o.get('Sheet1!A1').value, '10');
  assert.equal(o.get('Sheet1!A2').input, '=A1+1');
  assert.equal(o.get('Sheet1!A3').type, 'empty');
  o.undo();
  assert.equal(o.get('Sheet1!A1').type, 'empty');
  assert.equal(o.get('Sheet1!A2').type, 'empty');
  assert.equal(o.rev, 10);
  assert.throws(() => o.undo(), (e) => e.code === 'NOTHING_TO_UNDO');

  const p = openBook(file);
  const r = p.apply(set('Sheet1', 'A2', '=A1+1'), { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'set', at: 'Sheet1!A3', input: '=A2+1' }]);
  assert.equal(p.rev, 5);
});

test('openBook версии 2 ничего не вычисляет: значения берутся из файла', () => {
  const file = path.join(tmpDir(), 'book.json');
  writeV2(file, {
    rev: 0,
    names: {},
    history: {},
    sheets: [
      { name: 'Sheet1', cells: { A1: cell('=1+1', 'number', '999') } },
    ],
  });
  const calls = [];
  const b = openBook(file, { onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  assert.deepEqual(calls, []);
  assert.deepEqual(b.get('Sheet1!A1'), { input: '=1+1', type: 'number', value: '999' });
  assert.equal(b.display('Sheet1!A1'), '999');
  assert.deepEqual(calls, []);
});

test('save: после удачной записи рядом нет лишних файлов', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'book.json');
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  b.save(file);
  b.apply(set('Sheet1', 'A1', '2'));
  b.save(file);
  assert.deepEqual(fs.readdirSync(dir), ['book.json']);
});

test('save: сбой посреди записи не портит прежний файл', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'book.json');
  const b = createBook();
  b.apply(set('Sheet1', 'A1', 'старое'));
  b.save(file);
  const old = fs.readFileSync(file, 'utf8');
  const big = createBook();
  const ops = [];
  for (let i = 1; i <= 2000; i++) ops.push({ op: 'set', at: `Sheet1!A${i}`, input: 'x'.repeat(200) });
  big.apply(ops);
  const url = pathToFileURL(path.join(root, 'src/book.js')).href;
  const scriptFile = path.join(tmpDir(), 'save-big.mjs');
  fs.writeFileSync(scriptFile, `import { createBook } from ${JSON.stringify(url)};
const b = createBook();
const ops = [];
for (let i = 1; i <= 2000; i++) ops.push({ op: 'set', at: 'Sheet1!A' + i, input: 'x'.repeat(200) });
b.apply(ops);
b.save(${JSON.stringify(file)});
`);
  const child = spawnSync('bash', ['-c', `ulimit -f 64; exec node ${JSON.stringify(scriptFile)}`], {
    cwd: root, encoding: 'utf8',
  });
  assert.notEqual(child.status, 0, 'запись должна была прерваться лимитом размера файла');
  assert.doesNotMatch(child.stderr, /SyntaxError/);
  assert.equal(fs.readFileSync(file, 'utf8'), old);
});

test('save: каталог только для чтения не даёт испортить файл', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'book.json');
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  b.save(file);
  const old = fs.readFileSync(file, 'utf8');
  fs.chmodSync(dir, 0o555);
  try {
    const other = createBook();
    other.apply(set('Sheet1', 'A1', '2'));
    assert.throws(() => other.save(file));
    assert.equal(fs.readFileSync(file, 'utf8'), old);
  } finally {
    fs.chmodSync(dir, 0o755);
  }
  assert.deepEqual(fs.readdirSync(dir), ['book.json']);
});

test('версия 1: ревизия 0, пустая отмена, файл не меняется до save, save пишет версию 2', () => {
  const file = path.join(tmpDir(), 'v1.json');
  const v1 = {
    version: 1,
    sheets: [{
      name: 'Sheet1',
      cells: {
        A1: 0.30000000000000004,
        A2: '5',
        A3: true,
        A4: 1e-7,
        A5: 1.2345678901235,
        B1: '=sum(a1:a1)*2',
        B2: '=1+',
        C1: '=GOOD',
        C2: '=BAD',
        D1: '=A2+1',
      },
    }],
    names: { GOOD: 'Sheet1!A1', BAD: 'NoSuch!A1' },
  };
  const original = JSON.stringify(v1);
  fs.writeFileSync(file, original);
  const b = openBook(file);
  assert.equal(b.rev, 0);
  assert.throws(() => b.undo(), (e) => e.code === 'NOTHING_TO_UNDO');
  assert.throws(() => b.redo(), (e) => e.code === 'NOTHING_TO_REDO');
  assert.equal(fs.readFileSync(file, 'utf8'), original);

  assert.deepEqual(b.get('Sheet1!A1'), { input: b.get('Sheet1!A1').input, type: 'number', value: '0.3' });
  assert.equal(b.get('Sheet1!A2').type, 'text');
  assert.equal(b.get('Sheet1!A2').value, '5');
  assert.equal(b.display('Sheet1!A2'), '5');
  assert.equal(b.get('Sheet1!A3').type, 'bool');
  assert.equal(b.get('Sheet1!A3').value, true);
  assert.equal(b.get('Sheet1!A4').value, '0.0000001');
  assert.equal(b.get('Sheet1!A5').value, '1.234567890124');
  assert.equal(b.get('Sheet1!B1').input, '=SUM(A1:A1)*2');
  assert.equal(b.display('Sheet1!B1'), '0.6');
  assert.equal(b.get('Sheet1!B2').type, 'text');
  assert.equal(b.get('Sheet1!B2').value, '=1+');
  assert.equal(b.display('Sheet1!B2'), '=1+');
  assert.equal(b.display('Sheet1!C1'), '0.3');
  assert.equal(b.display('Sheet1!C2'), '#REF!');
  assert.equal(b.display('Sheet1!D1'), '#VALUE!');
  assert.deepEqual(b.names(), [
    { name: 'BAD', ref: '#REF!' },
    { name: 'GOOD', ref: 'Sheet1!$A$1' },
  ]);
  assert.equal(fs.readFileSync(file, 'utf8'), original);

  b.save(file);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.v, 2);
  assert.equal(saved.rev, 0);
  const r = openBook(file);
  assert.equal(r.get('Sheet1!A2').type, 'text');
  assert.equal(r.get('Sheet1!A2').value, '5');
  assert.equal(r.get('Sheet1!B2').type, 'text');
  assert.equal(r.get('Sheet1!B2').value, '=1+');
  assert.equal(r.display('Sheet1!C2'), '#REF!');
  assert.equal(r.display('Sheet1!D1'), '#VALUE!');
  assert.equal(r.display('Sheet1!A1'), '0.3');
  assert.equal(r.display('Sheet1!A4'), '0.0000001');
});

test('версия 1 без поля names открывается с пустыми именами', () => {
  const file = path.join(tmpDir(), 'v1.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, sheets: [{ name: 'Sheet1', cells: { A1: 1 } }] }));
  const b = openBook(file);
  assert.deepEqual(b.names(), []);
  assert.equal(b.display('Sheet1!A1'), '1');
});

test('версия 1: имя с несуществующим листом получает #REF!', () => {
  const file = path.join(tmpDir(), 'v1.json');
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    sheets: [{ name: 'Sheet1', cells: { A1: '=BAD' } }],
    names: { BAD: 'Нет!A1' },
  }));
  const b = openBook(file);
  assert.deepEqual(b.names(), [{ name: 'BAD', ref: '#REF!' }]);
  assert.equal(b.display('Sheet1!A1'), '#REF!');
});

test('BAD_FILE: не JSON, другая версия, числа вне предела, значения не того вида', () => {
  const dir = tmpDir();
  const checkBad = (name, content) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    assert.throws(
      () => openBook(file),
      (e) => e instanceof BookError && e.code === 'BAD_FILE',
      name,
    );
  };
  checkBad('notjson.json', '{');
  checkBad('v3.json', JSON.stringify({ version: 3, sheets: [], names: {} }));
  checkBad('noversion.json', JSON.stringify({ sheets: [], names: {} }));
  checkBad('big.json', '{"version":1,"sheets":[{"name":"Sheet1","cells":{"A1":1000000000000000000}}],"names":{}}');
  checkBad('null.json', JSON.stringify({ version: 1, sheets: [{ name: 'Sheet1', cells: { A1: null } }], names: {} }));
  checkBad('arr.json', JSON.stringify({ version: 1, sheets: [{ name: 'Sheet1', cells: { A1: [1] } }], names: {} }));
  checkBad('badaddr.json', JSON.stringify({ version: 1, sheets: [{ name: 'Sheet1', cells: { A0: 1 } }], names: {} }));
  checkBad('badname.json', JSON.stringify({ version: 1, sheets: [{ name: 'Sheet1', cells: {} }], names: { X: 5 } }));

  const badV2 = (name, doc) => checkBad(name, `${canonical(doc)}\n`);
  const base = { v: 2, rev: 0, sheets: [{ name: 'Sheet1', cells: {} }], names: {}, history: {} };
  badV2('v2neg.json', { ...base, rev: -1 });
  badV2('v2frac.json', { ...base, rev: 1.5 });
  badV2('v2vn.json', { ...base, v: 3 });
  badV2('v2sheet.json', { ...base, sheets: [{ name: 'Sheet1' }] });
  badV2('v2addr.json', { ...base, sheets: [{ name: 'Sheet1', cells: { A0: cell('1', 'number', '1') } }] });
  badV2('v2input.json', { ...base, sheets: [{ name: 'Sheet1', cells: { A1: { input: 5, type: 'number', value: '5' } } }] });
  badV2('v2type.json', { ...base, sheets: [{ name: 'Sheet1', cells: { A1: cell('1', 'bogus', '1') } }] });
  badV2('v2num.json', { ...base, sheets: [{ name: 'Sheet1', cells: { A1: cell('1', 'number', 1) } }] });
  badV2('v2bool.json', { ...base, sheets: [{ name: 'Sheet1', cells: { A1: cell('TRUE', 'bool', 'TRUE') } }] });
  badV2('v2names.json', { ...base, names: { X: 5 } });
});

test('docs/format.md обновлён описанием версии 2', () => {
  const text = fs.readFileSync(path.join(root, 'docs/format.md'), 'utf8');
  assert.match(text, /("v"\s*:\s*2|верси[яи]\s*2|version\s*2)/i);
});


test('версия 1: диапазонное имя и несколько неразбираемых формул становятся текстом', () => {
  const file = path.join(tmpDir(), 'v1.json');
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    sheets: [{
      name: 'Sheet1',
      cells: {
        A1: 1,
        A2: 2,
        A3: '=SUM(R)',
        B1: '=AAA1',
        B2: '=SUM()',
      },
    }],
    names: { R: 'Sheet1!A1:A2' },
  }));
  const b = openBook(file);
  assert.equal(b.display('Sheet1!A3'), '3');
  assert.deepEqual(b.names(), [{ name: 'R', ref: 'Sheet1!$A$1:$A$2' }]);
  assert.equal(b.get('Sheet1!B1').type, 'text');
  assert.equal(b.get('Sheet1!B1').value, '=AAA1');
  assert.equal(b.get('Sheet1!B2').type, 'text');
  assert.equal(b.get('Sheet1!B2').value, '=SUM()');
  assert.equal(b.display('Sheet1!B1'), '=AAA1');
});

test('история не раздувается: состояния хранятся дельтами от текущих листов', { timeout: 30000 }, () => {
  const dir = tmpDir();
  const file = path.join(dir, 'book.json');
  const b = createBook();
  const ops = [set('Sheet1', 'A1', '1')];
  for (let i = 2; i <= 5000; i++) ops.push(set('Sheet1', `A${i}`, `=A${i - 1}+1`));
  b.apply(ops);
  b.apply(set('Sheet1', 'A1', '2'));
  b.undo();
  b.redo();
  b.apply(set('Sheet1', 'A1', '3'));
  b.save(file);
  const raw = fs.readFileSync(file, 'utf8');
  const doc = JSON.parse(raw);
  const sheetsSize = JSON.stringify(doc.sheets).length;
  const historySize = JSON.stringify(doc.history).length;
  assert.ok(historySize < sheetsSize, `история ${historySize} против листов ${sheetsSize}`);
  const o = openBook(file);
  assert.equal(o.display('Sheet1!A5000'), '5002');
  o.undo();
  assert.equal(o.display('Sheet1!A5000'), '5001');
  o.undo();
  assert.equal(o.display('Sheet1!A5000'), '5000');
  o.redo();
  assert.equal(o.display('Sheet1!A5000'), '5001');
  const file2 = path.join(dir, 'book2.json');
  o.save(file2);
  const o2 = openBook(file2);
  o2.undo();
  assert.equal(o2.display('Sheet1!A5000'), '5000');
});

test('история линейна по числу ревизий: 600 отдельных правок не раздувают файл', { timeout: 30000 }, () => {
  const dir = tmpDir();
  const file = path.join(dir, 'book.json');
  const b = createBook();
  for (let i = 1; i <= 600; i++) b.apply(set('Sheet1', `A${i}`, String(i)));
  b.save(file);
  const size = fs.statSync(file).size;
  assert.ok(size < 400 * 1024, `файл ${size} байт`);
  const o = openBook(file);
  assert.equal(o.rev, 600);
  assert.equal(o.display('Sheet1!A600'), '600');
  for (let i = 0; i < 600; i++) o.undo();
  assert.equal(o.get('Sheet1!A1').type, 'empty');
  for (let i = 0; i < 600; i++) o.redo();
  assert.equal(o.display('Sheet1!A600'), '600');
  assert.throws(() => o.redo(), (e) => e.code === 'NOTHING_TO_REDO');
});
