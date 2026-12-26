import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createBook, openBook } from '../src/book.js';
import { canonicalJson } from '../src/storage.js';
import { toCsv } from '../src/csv.js';

const set = (at, input) => ({ op: 'set', at, input });
const tmpFile = (name = 'book.json') => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-file-')), name);
const cli = (...args) => spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../src/cli.js'), ...args], { encoding: 'utf8' });

test('формат версии 2, канонический JSON и байты при открытии-сохранении', () => {
  const file = tmpFile();
  const book = createBook();
  book.apply([
    set('Sheet1!A1', '0.1'), set('Sheet1!A2', '=A1+0.2'),
    set('Sheet1!B1', 'текст, с "кавычками"'),
    { op: 'addSheet', name: 'Лист 2', index: 0 },
    set("'Лист 2'!A1", '5'),
    { op: 'defineName', name: 'X', ref: "'Лист 2'!A1" },
  ]);
  book.save(file);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.endsWith('\n'));
  const data = JSON.parse(text);
  assert.deepEqual(Object.keys(data), ['history', 'names', 'rev', 'sheets', 'v']);
  assert.equal(data.v, 2);
  assert.equal(data.rev, 1);
  assert.deepEqual(data.sheets.map((s) => s.name), ['Лист 2', 'Sheet1']);
  assert.deepEqual(data.sheets[1].cells.A2, { input: '=A1+0.2', type: 'number', value: '0.3' });
  assert.deepEqual(data.names, { X: "'Лист 2'!$A$1" });
  // ключи по кодовым точкам, без пробелов, не-ASCII как есть
  assert.ok(text.includes('"Лист 2"'));
  assert.ok(!/\n\s+"/.test(text.trim()));
  const parsed = JSON.parse(text);
  assert.equal(canonicalJson(parsed) + '\n', text);
  // открыть и сохранить — те же байты
  const file2 = tmpFile();
  const opened = openBook(file);
  assert.equal(opened.rev, 1);
  opened.save(file2);
  assert.equal(fs.readFileSync(file2, 'utf8'), text);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['book.json']);
});

test('после открытия работают отмена, повтор и устаревшие ревизии', () => {
  const file = tmpFile();
  const book = createBook();
  book.apply([set('Sheet1!A1', '1'), set('Sheet1!A2', '=A1+1')]); // rev1
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 }); // rev2
  book.apply(set('Sheet1!A1', '5')); // rev3
  book.undo(); // rev4
  book.save(file);
  const text = fs.readFileSync(file, 'utf8');
  const opened = openBook(file);
  assert.equal(opened.rev, 4);
  assert.equal(opened.display('Sheet1!A3'), '2');
  // повтор после открытия
  opened.redo(); // rev5 возвращает A1=5
  assert.equal(opened.rev, 5);
  assert.equal(opened.display('Sheet1!A1'), '5');
  // отмена после открытия: сначала отменяем повтор, затем вставку строки
  opened.undo(); // rev6
  assert.equal(opened.display('Sheet1!A1'), '');
  opened.undo(); // rev7 возвращает состояние rev1
  assert.equal(opened.display('Sheet1!A1'), '1');
  assert.equal(opened.display('Sheet1!A2'), '2');
  // правка из старой ревизии после открытия
  opened.apply(set('Sheet1!A1', '7'), { base: 1 });
  assert.equal(opened.display('Sheet1!A1'), '7');
  assert.equal(opened.display('Sheet1!A2'), '8');
  opened.save(file);
  const again = openBook(file);
  assert.equal(again.rev, 8);
  assert.equal(again.display('Sheet1!A2'), '8');
  // сохранение после открытия без изменений сохраняет байты
  const file2 = tmpFile();
  const opened2 = openBook(file);
  opened2.save(file2);
  assert.equal(fs.readFileSync(file2, 'utf8'), fs.readFileSync(file, 'utf8'));
  void text;
});

test('открытие версии 2 не вычисляет формулы', () => {
  let calls = 0;
  const file = tmpFile();
  const data = {
    history: { ids: [['Sheet1', 'A1', 1]], nextFormulaId: 2, nextSheetId: 2, redo: [], revs: [{}], sheetIds: [['Sheet1', 1]], undo: [] },
    names: {},
    rev: 1,
    sheets: [{ cells: { A1: { input: '=1+1', type: 'number', value: '999' } }, name: 'Sheet1' }],
    v: 2,
  };
  // revs должен совпадать по длине; наш history-view допускает объект
  data.history.revs = [{ actions: [] }];
  fs.writeFileSync(file, `${canonicalJson(data)}\n`);
  const book = openBook(file, { onEvaluate: () => { calls++; } });
  assert.equal(calls, 0);
  assert.deepEqual(book.get('Sheet1!A1'), { input: '=1+1', type: 'number', value: '999' });
  assert.equal(book.display('Sheet1!A1'), '999');
});

test('версия 1: перенос, типы, имена и BAD_FILE', () => {
  const file = tmpFile();
  const v1 = {
    version: 1,
    sheets: [
      { name: 'Sheet1', cells: {
        A1: 0.1234567890125,
        A2: '5',
        A3: 5,
        A4: true,
        A5: '=sum(A3:A3)+A1',
        A6: '=1+',
        B1: '=NOPE!A1',
      } },
      { name: 'Нет листа', cells: { A1: '=1' } },
    ],
    names: { BROKEN: 'Нет листа!A1', MISSING: 'Нет!A1' },
  };
  const raw = JSON.stringify(v1);
  fs.writeFileSync(file, raw);
  const calls = [];
  const book = openBook(file, { onEvaluate: (s, a) => calls.push(`${s}!${a}`) });
  assert.equal(fs.readFileSync(file, 'utf8'), raw);
  assert.equal(book.rev, 0);
  assert.throws(() => book.undo(), { code: 'NOTHING_TO_UNDO' });
  assert.deepEqual(book.get('Sheet1!A1'), { input: '0.123456789013', type: 'number', value: '0.123456789013' });
  // '5' в JSON — текст, 5 — число
  assert.deepEqual(book.get('Sheet1!A2'), { input: "'5", type: 'text', value: '5' });
  assert.deepEqual(book.get('Sheet1!A3'), { input: '5', type: 'number', value: '5' });
  assert.deepEqual(book.get('Sheet1!A4'), { input: 'TRUE', type: 'bool', value: true });
  assert.deepEqual(book.get('Sheet1!A5'), { input: '=SUM(A3:A3)+A1', type: 'number', value: '5.123456789013' });
  // непонятная формула стала текстом
  assert.deepEqual(book.get('Sheet1!A6'), { input: "'=1+", type: 'text', value: '=1+' });
  assert.equal(book.display('Sheet1!B1'), '#REF!');
  assert.deepEqual(book.names(), [
    { name: 'BROKEN', ref: "'Нет листа'!$A$1" },
    { name: 'MISSING', ref: '#REF!' },
  ]);
  // save пишет версию 2
  const out = tmpFile('v2.json');
  book.save(out);
  const data = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(data.v, 2);
  assert.equal(data.sheets[0].cells.A2.type, 'text');
  assert.ok(calls.length > 0);
});

test('ошибки файла: BAD_FILE', () => {
  const bad = (content) => {
    const file = tmpFile();
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
    assert.throws(() => openBook(file), { code: 'BAD_FILE' });
  };
  assert.throws(() => openBook(tmpFile('missing.json')), { code: 'BAD_FILE' });
  bad('{not json');
  bad({ version: 3, sheets: [] });
  bad({ v: 2 });
  bad({ v: 2, rev: 0, sheets: [{ name: 'Sheet1', cells: { A1: { input: '1', type: 'number', value: '1e3' } } }], names: {}, history: { revs: [], undo: [], redo: [] } });
  bad({ v: 2, rev: 0, sheets: [{ name: 'Sheet1', cells: { A1: { input: '=1+', type: 'error', value: '#VALUE!' } } }], names: {}, history: { revs: [], undo: [], redo: [] } });
  bad({ v: 2, rev: 0, sheets: [{ name: 'Sheet1', cells: { A1: { input: '1', type: 'number', value: '1000000000000000000' } } }], names: {}, history: { revs: [], undo: [], redo: [] } });
  bad({ v: 2, rev: 0, sheets: [{ name: 'Sheet1', cells: { A1: { input: '=1+1', type: 'empty', value: null } } }], names: {}, history: { revs: [], undo: [], redo: [] } });
  bad({ version: 1, sheets: [{ name: 'Sheet1', cells: { A1: null } }] });
  bad({ version: 1, sheets: [{ name: 'Sheet1', cells: { A1: 1e18 } }] });
  bad({ version: 1, sheets: [{ name: 'Sheet1', cells: {} }], names: { BAD: 'Sheet1!A0' } });
});

test('атомарная запись не портит старый файл', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-atomic-'));
  const file = path.join(dir, 'b.json');
  const book = createBook();
  book.apply(set('Sheet1!A1', '1'));
  book.save(file);
  const before = fs.readFileSync(file, 'utf8');
  // путь назначения — каталог: rename не удастся, временный файл должен исчезнуть
  const targetDir = path.join(dir, 'dir-target');
  fs.mkdirSync(targetDir);
  assert.throws(() => book.save(targetDir));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['b.json', 'dir-target']);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('CSV: запятые, кавычки и переводы строк', () => {
  const book = createBook();
  book.apply([
    set('Sheet1!A1', 'a,b'),
    set('Sheet1!B1', 'say "hi"'),
    set('Sheet1!A2', 'line1\nline2'),
  ]);
  assert.equal(toCsv(book, 'Sheet1'), '"a,b","say ""hi"""\n"line1\nline2",\n');
});

test('команда: apply, undo, redo, csv', () => {
  const file = tmpFile();
  assert.equal(cli(file, 'set', 'Sheet1!A1', '5').status, 0);
  assert.equal(cli(file, 'apply', JSON.stringify({ op: 'set', at: 'Sheet1!A2', input: '=A1*2' })).status, 0);
  assert.equal(cli(file, 'get', 'Sheet1!A2').stdout, '10\n');
  assert.equal(cli(file, 'undo').status, 0);
  assert.equal(cli(file, 'get', 'Sheet1!A2').stdout, '\n');
  assert.equal(cli(file, 'redo').status, 0);
  assert.equal(cli(file, 'get', 'Sheet1!A2').stdout, '10\n');
  assert.equal(cli(file, 'csv').stdout, '5\n10\n');
});
