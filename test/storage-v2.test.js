import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBook, openBook } from '../src/book.js';
import { canonicalStringify } from '../src/storage.js';

const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gb-v2-'));
const set = (at, input) => ({ op: 'set', at, input });
const writeJson = (file, obj) => fs.writeFileSync(file, JSON.stringify(obj), 'utf8');

test('v2: канонический JSON, порядок ключей и байты', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'b.json');
  const b = createBook();
  b.apply([
    set('Sheet1!B2', '=A1+1'), set('Sheet1!A1', '0.1'),
    { op: 'addSheet', name: 'Я😀' }, set("'Я😀'!A1", 'текст'),
    { op: 'addSheet', name: 'A', index: 0 }, set('A!A1', 'true'),
    { op: 'defineName', name: 'Z', ref: 'Sheet1!B2' },
    { op: 'defineName', name: 'A', ref: 'Sheet1!A1' },
  ]);
  b.apply(set('Sheet1!C1', '5'));
  b.undo(); // редо-стек тоже попадает в файл
  b.save(file);
  const raw = fs.readFileSync(file, 'utf8');
  assert.equal(raw.endsWith('\n'), true);
  assert.equal(raw.endsWith('\n\n'), false);
  assert.equal(raw.slice(0, -1).includes('\n'), false);
  assert.equal(raw.includes('\\u'), false); // не-ASCII как есть
  assert.equal(raw.includes('Я😀'), true);
  const doc = JSON.parse(raw);
  assert.deepEqual(Object.keys(doc), ['history', 'names', 'rev', 'sheets', 'v']);
  assert.equal(doc.v, 2);
  assert.deepEqual(doc.sheets.map((s) => s.name), ['A', 'Sheet1', 'Я😀']);
  assert.deepEqual(Object.keys(doc.sheets[1].cells), ['A1', 'B2']);
  assert.deepEqual(Object.keys(doc.sheets[1].cells.A1), ['input', 'type', 'value']);
  assert.equal(doc.sheets[1].cells.A1.input, '0.1');
  assert.equal(doc.sheets[1].cells.B2.value, '1.1');
  assert.deepEqual(Object.keys(doc.names), ['A', 'Z']);
  assert.equal(doc.names.Z, 'Sheet1!$B$2');
  assert.equal(raw, `${canonicalStringify(doc)}\n`);
  // повторное сохранение после открытия — те же байты
  const copy = path.join(dir, 'b2.json');
  openBook(file).save(copy);
  assert.equal(fs.readFileSync(copy, 'utf8'), raw);
});

test('v2: открытие не вычисляет, значения из файла, история сохраняется', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'b.json');
  const b = createBook();
  b.apply([set('Sheet1!A1', '2'), set('Sheet1!A2', '=A1*10')]);
  b.apply({ op: 'addSheet', name: 'Data' });
  b.apply(set('Data!A1', '=Sheet1!A2+1'));
  b.apply({ op: 'defineName', name: 'N', ref: 'Data!A1' });
  b.apply({ op: 'renameSheet', sheet: 'Data', name: 'Мой лист' });
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1 });
  b.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!C1' });
  b.apply(set('Sheet1!E1', '=N'));
  b.apply(set('Sheet1!D1', '=Sheet1!D2'));
  b.apply(set('Sheet1!D2', '=Sheet1!D1'));
  b.apply({ op: 'removeSheet', sheet: 'Мой лист' });
  b.undo(); // redo-стек не пуст, лист возвращён
  b.save(file);
  const before = fs.readFileSync(file, 'utf8');

  const seen = [];
  const book = openBook(file, { onEvaluate: (s, a) => seen.push(`${s}!${a}`) });
  assert.equal(seen.length, 0);
  assert.equal(book.rev, b.rev);
  assert.deepEqual(book.sheets(), ['Sheet1', 'Мой лист']);
  assert.deepEqual(book.names(), [{ name: 'N', ref: "'Мой лист'!$A$1" }]);
  assert.equal(book.get('Sheet1!D1').value, '#CYCLE!');
  assert.equal(book.display('Sheet1!D1'), '#CYCLE!');

  // redo удаляет лист, undo возвращает
  book.redo();
  assert.deepEqual(book.sheets(), ['Sheet1']);
  assert.equal(book.names()[0].ref, '#REF!');
  assert.equal(book.display('Sheet1!E1'), '#REF!');
  book.undo();
  assert.deepEqual(book.sheets(), ['Sheet1', 'Мой лист']);
  assert.equal(book.display("'Мой лист'!A1"), '21');

  // устаревшая правка после открытия
  const f2 = path.join(dir, 'stale.json');
  const c = createBook();
  c.apply(set('Sheet1!A1', '1'));
  c.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1 });
  c.save(f2);
  const c2 = openBook(f2);
  c2.apply(set('Sheet1!A1', '9'), { base: 1 });
  assert.equal(c2.get('Sheet1!A2').value, '9');
  assert.equal(c2.get('Sheet1!A1').input, '');
  c2.save(path.join(dir, 'stale2.json'));
  assert.equal(fs.readFileSync(f2, 'utf8') !== fs.readFileSync(path.join(dir, 'stale2.json'), 'utf8'), true);

  const f3 = path.join(dir, 'again.json');
  const d = openBook(file);
  d.save(f3);
  assert.equal(fs.readFileSync(f3, 'utf8'), before);
});

test('v2: сохранение атомарно и не оставляет временных файлов', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'book.json');
  const b = createBook();
  b.apply(set('Sheet1!A1', '1'));
  b.save(file);
  const good = fs.readFileSync(file, 'utf8');
  assert.deepEqual(fs.readdirSync(dir), ['book.json']);

  const oldWrite = fs.writeFileSync;
  const oldRename = fs.renameSync;
  try {
    fs.writeFileSync = () => { throw new Error('сбой записи'); };
    assert.throws(() => b.save(file), /сбой записи/);
    assert.equal(fs.readFileSync(file, 'utf8'), good);
    assert.deepEqual(fs.readdirSync(dir), ['book.json']);
    fs.writeFileSync = oldWrite;
    fs.renameSync = () => { throw new Error('сбой переименования'); };
    assert.throws(() => b.save(file), /сбой переименования/);
    assert.equal(fs.readFileSync(file, 'utf8'), good);
    assert.deepEqual(fs.readdirSync(dir), ['book.json']);
  } finally {
    fs.writeFileSync = oldWrite;
    fs.renameSync = oldRename;
  }
  b.apply(set('Sheet1!A2', '2'));
  b.save(file);
  assert.deepEqual(fs.readdirSync(dir), ['book.json']);
  assert.notEqual(fs.readFileSync(file, 'utf8'), good);
});

test('v1: перенос в версию 2, значения, формулы и имена', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'v1.json');
  const old = {
    version: 1,
    sheets: [
      { name: 'Sheet1', cells: { A1: 5, B1: '5', C1: 0.30000000000000004, D1: '=1+', E1: '=A1*2', F1: true, G1: '=A1/0', H1: 'текст', I1: 'true', J1: '', K1: "'x" } },
      { name: 'Data', cells: { A1: 7 } },
    ],
    names: { N: 'Data!A1', BAD: 'Нет!A1', R: 'Sheet1!A1:B1' },
  };
  writeJson(file, old);
  const original = fs.readFileSync(file, 'utf8');
  const seen = [];
  const b = openBook(file, { onEvaluate: (s, a) => seen.push(`${s}!${a}`) });
  assert.equal(b.rev, 0);
  assert.equal(seen.length, 2); // E1 и G1
  assert.throws(() => b.undo(), { code: 'NOTHING_TO_UNDO' });
  assert.throws(() => b.redo(), { code: 'NOTHING_TO_REDO' });
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.deepEqual(b.get('Sheet1!A1'), { input: '5', type: 'number', value: '5' });
  assert.deepEqual(b.get('Sheet1!B1'), { input: "'5", type: 'text', value: '5' });
  assert.deepEqual(b.get('Sheet1!C1'), { input: '0.3', type: 'number', value: '0.3' });
  assert.deepEqual(b.get('Sheet1!D1'), { input: "'=1+", type: 'text', value: '=1+' });
  assert.equal(b.display('Sheet1!D1'), '=1+');
  assert.deepEqual(b.get('Sheet1!E1'), { input: '=A1*2', type: 'number', value: '10' });
  assert.deepEqual(b.get('Sheet1!F1'), { input: 'TRUE', type: 'bool', value: true });
  assert.deepEqual(b.get('Sheet1!G1'), { input: '=A1/0', type: 'error', value: '#DIV/0!' });
  assert.deepEqual(b.get('Sheet1!H1'), { input: 'текст', type: 'text', value: 'текст' });
  assert.deepEqual(b.get('Sheet1!I1'), { input: "'true", type: 'text', value: 'true' });
  assert.deepEqual(b.get('Sheet1!J1'), { input: "'", type: 'text', value: '' });
  assert.deepEqual(b.get('Sheet1!K1'), { input: "''x", type: 'text', value: "'x" });
  assert.deepEqual(b.names(), [
    { name: 'BAD', ref: '#REF!' },
    { name: 'N', ref: 'Data!$A$1' },
    { name: 'R', ref: 'Sheet1!$A$1:$B$1' },
  ]);
  const out = path.join(dir, 'v2.json');
  b.save(out);
  const doc = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(doc.v, 2);
  assert.deepEqual(doc.sheets[0].cells.B1, { type: 'text', value: '5', input: "'5" });
  assert.deepEqual(doc.sheets[0].cells.D1, { input: "'=1+", type: 'text', value: '=1+' });
  // v1 -> v2 дальше открывается и сохраняется без изменений
  const out2 = path.join(dir, 'v2b.json');
  openBook(out).save(out2);
  assert.equal(fs.readFileSync(out2, 'utf8'), fs.readFileSync(out, 'utf8'));
});

test('v2: упрощённая история и BAD_FILE', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'hand.json');
  writeJson(file, {
    v: 2, rev: 3, names: { N: 'Sheet1!$A$1' },
    sheets: [{ name: 'Sheet1', cells: { A1: { input: '=B1+1', type: 'number', value: '6' }, B1: { input: '5', type: 'number', value: '5' } } }],
    history: {},
  });
  const seen = [];
  const b = openBook(file, { onEvaluate: () => seen.push(1) });
  assert.equal(seen.length, 0);
  assert.equal(b.rev, 3);
  assert.equal(b.display('Sheet1!A1'), '6');
  b.save(path.join(dir, 'hand2.json'));

  const bad = (obj, text) => {
    const f = path.join(dir, `bad-${Math.random().toString(16).slice(2)}.json`);
    if (text !== undefined) fs.writeFileSync(f, text, 'utf8');
    else writeJson(f, obj);
    assert.throws(() => openBook(f), { code: 'BAD_FILE' }, `${f}`);
  };
  bad(null, 'не JSON');
  bad({ v: 3, rev: 0, names: {}, sheets: [] });
  bad({ version: 2, rev: 0, names: {}, sheets: [] });
  bad({ v: 2, rev: 0, names: {}, sheets: [] }); // нет листов
  bad({ v: 2, rev: -1, names: {}, sheets: [{ name: 'S', cells: {} }] });
  bad({ v: 2, rev: 0, names: {}, sheets: [{ name: 'S', cells: {} }], extra: 1 });
  bad({ v: 2, rev: 0, names: {}, sheets: [{ name: 'S', cells: {} }], history: 'x' });
  bad({ v: 2, rev: 0, names: {}, sheets: [{ name: 'S', cells: { A1: { input: '1', type: 'number', value: 1 } } }] });
  bad({ v: 2, rev: 0, names: {}, sheets: [{ name: 'S', cells: { A1: { input: '1', type: 'number', value: '1000000000000000000' } } }] });
  bad({ v: 2, rev: 0, names: {}, sheets: [{ name: 'S', cells: { A1: { input: 'x', type: 'bool', value: 'true' } } }] });
  bad({ v: 2, rev: 0, names: {}, sheets: [{ name: 'S', cells: { A1: { input: 'x', type: 'error', value: '#BAD' } } }] });
  bad({ v: 2, rev: 0, names: {}, sheets: [{ name: 'S', cells: { A1: { input: 'x', type: 'text', value: null } } }] });
  bad({ v: 2, rev: 0, names: {}, sheets: [{ name: 'S', cells: { A1: { input: '=1+', type: 'text', value: '=1+' } } }] });
  bad({ v: 2, rev: 0, names: {}, sheets: [{ name: 'S', cells: { a1: { input: '1', type: 'text', value: '1' } } }] });
  bad({ v: 2, rev: 0, names: {}, sheets: [{ name: 'S', cells: {} }, { name: 'S', cells: {} }] });
  bad({ v: 2, rev: 0, names: { '1bad': 'S!$A$1' }, sheets: [{ name: 'S', cells: {} }] });
  bad({ v: 2, rev: 0, names: { N: 'S!A1!' }, sheets: [{ name: 'S', cells: {} }] });
  assert.throws(() => openBook(path.join(dir, 'нет.json')), { code: 'BAD_FILE' });

  // v1 ошибки
  const v1 = (obj) => {
    const f = path.join(dir, `v1-${Math.random().toString(16).slice(2)}.json`);
    writeJson(f, obj);
    assert.throws(() => openBook(f), { code: 'BAD_FILE' });
  };
  v1({ version: 1, sheets: [{ name: 'S', cells: { A1: 1e18 } }] });
  v1({ version: 1, sheets: [{ name: 'S', cells: { A1: { x: 1 } } }] });
  v1({ version: 1, sheets: [{ name: 'S', cells: { a1: 1 } }] });
  v1({ version: 1, sheets: [{ name: 'S', cells: {} }], names: { N: 5 } });
  v1({ version: 1, sheets: [] });

  // повреждённая собственная история
  const goodFile = path.join(dir, 'good.json');
  const g = createBook();
  g.apply(set('Sheet1!A1', '1'));
  g.apply(set('Sheet1!A2', '=A1+1'));
  g.save(goodFile);
  const good = JSON.parse(fs.readFileSync(goodFile, 'utf8'));
  const corrupt = (mut) => {
    const doc = JSON.parse(JSON.stringify(good));
    mut(doc);
    assert.throws(() => openBook(writeJsonRet(path.join(dir, `cor-${Math.random().toString(16).slice(2)}.json`), doc)), { code: 'BAD_FILE' });
  };
  const writeJsonRet = (f, obj) => { writeJson(f, obj); return f; };
  corrupt((d) => { d.history.revisions = []; });
  corrupt((d) => { d.history.nextSheetId = 1; });
  corrupt((d) => { d.history.cells['1'].origin = '999'; });
  corrupt((d) => { d.history.cells['1'].value = '1e3'; });
  corrupt((d) => { d.history.current = [999]; });
  corrupt((d) => { d.history.undo.push('x'); });

  // значение в верхнем уровне — источник истины, даже если разошлось с историей
  const tampered = JSON.parse(JSON.stringify(good));
  tampered.sheets[0].cells.A1.value = '2';
  const tf = path.join(dir, 'tampered.json');
  writeJson(tf, tampered);
  const seen2 = [];
  const tb = openBook(tf, { onEvaluate: () => seen2.push(1) });
  assert.equal(seen2.length, 0);
  assert.equal(tb.get('Sheet1!A1').value, '2');
});
