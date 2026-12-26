import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createBook, openBook } from '../src/book.js';
import { canonical, cell, set, tmpFile, tmpDir, writeV2 } from './spec-helpers.js';

test('возвращённые apply ops принадлежат вызывающему и не меняют историю', () => {
  const b = createBook();
  const r = b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1 });
  r.ops[0].at = 5;
  b.apply(set('Sheet1', 'A1', '2'), { base: 0 });
  assert.equal(b.get('Sheet1!A2').value, '2');

  const c = createBook();
  const r2 = c.apply({ op: 'insertRows', sheet: 'Sheet1', at: 2, count: 1 });
  r2.ops[0].count = 5;
  c.apply(set('Sheet1', 'A3', '1'), { base: 0 });
  assert.equal(c.get('Sheet1!A4').value, '1');
});

test('астральная буква Unicode в имени листа — допустимый идентификатор', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: '𐐀' },
    set('𐐀', 'A1', '5'),
    set('Sheet1', 'A1', "='𐐀'!A1"),
  ]);
  assert.equal(b.get('Sheet1!A1').input, '=𐐀!A1');
  assert.equal(b.display('Sheet1!A1'), '5');
  const file = tmpFile();
  b.save(file);
  const opened = openBook(file);
  assert.equal(opened.display('Sheet1!A1'), '5');
  fs.unlinkSync(file);
  assert.ok(path.isAbsolute(file));
});

test('set формулы и структурная правка в одной пачке вычисляют новую формулу один раз', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push(`${sheet}!${addr}`) });
  b.apply(set('Sheet1', 'A1', '5'));
  calls.length = 0;
  b.apply([
    set('Sheet1', 'B1', '=A1'),
    { op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 },
  ]);
  assert.deepEqual(calls, ['Sheet1!B2']);
  assert.equal(b.get('Sheet1!B2').input, '=A2');
  assert.equal(b.display('Sheet1!B2'), '5');
});

test('undo переименования с именем не пересчитывает формулу, если значение то же', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push(`${sheet}!${addr}`) });
  b.apply([
    set('Sheet1', 'A1', '5'),
    { op: 'defineName', name: 'X', ref: 'Sheet1!A1' },
    set('Sheet1', 'B1', '=X'),
  ]);
  b.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'Data' });
  calls.length = 0;
  b.undo();
  assert.deepEqual(calls, []);
  assert.equal(b.display('Sheet1!B1'), '5');
});

test('renameSheet с новым именем включает ранее #REF! ссылку на этот лист', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Data2' },
    set('Data2', 'B1', '=X!A1'),
  ]);
  assert.equal(b.display('Data2!B1'), '#REF!');
  b.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'X' });
  assert.equal(b.get('Data2!B1').input, '=X!A1');
  assert.equal(b.display('Data2!B1'), '0');
});

test('устаревший deleteRows на границе вставки сдвигает удаляемый диапазон', () => {
  const b = createBook();
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 2, count: 1 });
  const r = b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 }, { base: 0 });
  assert.deepEqual(r.ops, [{ op: 'deleteRows', sheet: 'Sheet1', at: 3, count: 1 }]);
});

test('undo и redo пересчитывают формулу, когда зависимая ячейка исчезает', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push(`${sheet}!${addr}`) });
  b.apply(set('Sheet1', 'B1', '=A1+1'));
  b.apply(set('Sheet1', 'A1', '5'));
  calls.length = 0;
  b.undo();
  assert.deepEqual(calls, ['Sheet1!B1']);
  assert.equal(b.display('Sheet1!B1'), '1');
  calls.length = 0;
  b.redo();
  assert.deepEqual(calls, ['Sheet1!B1']);
  assert.equal(b.display('Sheet1!B1'), '6');

  const c = createBook({ onEvaluate: (sheet, addr) => calls.push(`${sheet}!${addr}`) });
  c.apply(set('Sheet1', 'B1', '=A1+1'));
  c.apply(set('Sheet1', 'A1', '5'));
  c.apply(set('Sheet1', 'A1', ''));
  assert.equal(c.display('Sheet1!B1'), '1');
  calls.length = 0;
  c.undo();
  assert.deepEqual(calls, ['Sheet1!B1']);
  assert.equal(c.display('Sheet1!B1'), '6');
  calls.length = 0;
  c.redo();
  assert.deepEqual(calls, ['Sheet1!B1']);
  assert.equal(c.display('Sheet1!B1'), '1');
});

test('undo повторного set той же формулы не вызывает вычисление', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push(`${sheet}!${addr}`) });
  b.apply(set('Sheet1', 'A1', '=1+1'));
  b.apply(set('Sheet1', 'A1', '=1+1'));
  calls.length = 0;
  b.undo();
  assert.deepEqual(calls, []);
  assert.equal(b.display('Sheet1!A1'), '2');
});

test('redo renameSheet, открывающий ранее отсутствующий лист, пересчитывает ссылавшиеся формулы', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push(`${sheet}!${addr}`) });
  b.apply([
    { op: 'addSheet', name: 'Data2' },
    set('Data2', 'B1', '=X!A1'),
  ]);
  assert.equal(b.display('Data2!B1'), '#REF!');
  b.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'X' });
  b.undo();
  assert.equal(b.display('Data2!B1'), '#REF!');
  calls.length = 0;
  b.redo();
  assert.deepEqual(calls, ['Data2!B1']);
  assert.equal(b.display('Data2!B1'), '0');
});

test('переопределение имени и возврат к прежнему в одной пачке не пересчитывает формулу', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push(`${sheet}!${addr}`) });
  b.apply([
    set('Sheet1', 'A1', '1'),
    set('Sheet1', 'A2', '2'),
    { op: 'defineName', name: 'X', ref: 'Sheet1!A1' },
    set('Sheet1', 'B1', '=X'),
  ]);
  calls.length = 0;
  b.apply([
    { op: 'defineName', name: 'X', ref: 'Sheet1!A2' },
    { op: 'defineName', name: 'X', ref: 'Sheet1!A1' },
  ]);
  assert.deepEqual(calls, []);
  assert.equal(b.display('Sheet1!B1'), '1');
});

test('имя диапазона __proto__ сохраняется и открывается', () => {
  const b = createBook();
  b.apply([{ op: 'defineName', name: '__proto__', ref: 'Sheet1!A1' }]);
  assert.deepEqual(b.names(), [{ name: '__proto__', ref: 'Sheet1!$A$1' }]);
  const file = tmpFile();
  b.save(file);
  const raw = fs.readFileSync(file, 'utf8');
  assert.match(raw, /"__proto__":"Sheet1!\$A\$1"/);
  const o = openBook(file);
  assert.deepEqual(o.names(), [{ name: '__proto__', ref: 'Sheet1!$A$1' }]);
  const file2 = tmpFile();
  o.save(file2);
  assert.equal(fs.readFileSync(file2, 'utf8'), raw);
});

test('версия 1: имя с листом без апострофов и без идентификатора, ключи names проверяются', () => {
  const file = tmpFile('v1.json');
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    sheets: [{ name: 'Мой лист', cells: { A1: 5 } }],
    names: { X: 'Мой лист!A1' },
  }));
  const b = openBook(file);
  assert.deepEqual(b.names(), [{ name: 'X', ref: "'Мой лист'!$A$1" }]);
  assert.equal(b.display("'Мой лист'!A1"), '5');

  const bad = tmpFile('v1bad.json');
  fs.writeFileSync(bad, JSON.stringify({
    version: 1,
    sheets: [{ name: 'Sheet1', cells: {} }],
    names: { A1: 'Sheet1!A1' },
  }));
  assert.throws(() => openBook(bad), (e) => e.code === 'BAD_FILE');
});

test('устаревший addSheet: index перестраивается через removeSheet', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'A', index: 1 },
    { op: 'addSheet', name: 'B', index: 2 },
    { op: 'addSheet', name: 'C', index: 3 },
  ]);
  assert.deepEqual(b.sheets(), ['Sheet1', 'A', 'B', 'C']);
  b.apply({ op: 'removeSheet', sheet: 'A' });
  assert.deepEqual(b.sheets(), ['Sheet1', 'B', 'C']);
  const r = b.apply({ op: 'addSheet', name: 'X', index: 2 }, { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'addSheet', name: 'X', index: 1 }]);
  assert.deepEqual(b.sheets(), ['Sheet1', 'X', 'B', 'C']);
});

test('версия 2: сохранение тех же байтов для history {} / без history и явной пустой ячейки', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'a.json');
  writeV2(file, {
    rev: 0,
    names: {},
    history: {},
    sheets: [{
      name: 'Sheet1',
      cells: {
        A1: cell('1', 'number', '1'),
        B1: cell('', 'empty', null),
      },
    }],
  });
  const raw = fs.readFileSync(file, 'utf8');
  const b = openBook(file);
  assert.deepEqual(b.cells('Sheet1').map((c) => c.at), ['A1']);
  const out = path.join(dir, 'b.json');
  b.save(out);
  assert.equal(fs.readFileSync(out, 'utf8'), raw);

  const noHist = path.join(dir, 'c.json');
  writeV2(noHist, {
    rev: 0,
    names: {},
    sheets: [{ name: 'Sheet1', cells: { A1: cell('1', 'number', '1') } }],
  });
  const doc = JSON.parse(fs.readFileSync(noHist, 'utf8'));
  delete doc.history;
  fs.writeFileSync(noHist, `${canonical(doc)}\n`);
  const rawNoHist = fs.readFileSync(noHist, 'utf8');
  const o = openBook(noHist);
  const outNoHist = path.join(dir, 'd.json');
  o.save(outNoHist);
  assert.equal(fs.readFileSync(outNoHist, 'utf8'), rawNoHist);

  const bad = path.join(dir, 'bad.json');
  writeV2(bad, {
    rev: 0,
    names: {},
    history: {},
    sheets: [{ name: 'Sheet1', cells: { A1: cell('', 'number', '1') } }],
  });
  assert.throws(() => openBook(bad), (e) => e.code === 'BAD_FILE');
});

test('версия 2: неканоническая формула и неполная история при rev > 0 отклоняются как BAD_FILE', () => {
  const dir = tmpDir();
  const nonCanonical = path.join(dir, 'noncanonical.json');
  writeV2(nonCanonical, {
    rev: 0,
    names: {},
    history: {},
    sheets: [{ name: 'Sheet1', cells: { A1: cell('=1 + 1', 'number', '2') } }],
  });
  assert.throws(() => openBook(nonCanonical), (e) => e.code === 'BAD_FILE');

  const noLog = path.join(dir, 'nolog.json');
  writeV2(noLog, {
    rev: 1,
    names: {},
    history: {},
    sheets: [{ name: 'Sheet1', cells: {} }],
  });
  assert.throws(() => openBook(noLog), (e) => e.code === 'BAD_FILE');

  const shortLog = path.join(dir, 'shortlog.json');
  writeV2(shortLog, {
    rev: 2,
    names: {},
    history: { log: [{ actions: [] }, { actions: [{ op: 'noop' }] }] },
    sheets: [{ name: 'Sheet1', cells: {} }],
  });
  assert.throws(() => openBook(shortLog), (e) => e.code === 'BAD_FILE');

  const emptyAction = path.join(dir, 'emptyaction.json');
  writeV2(emptyAction, {
    rev: 1,
    names: {},
    history: { log: [{ actions: [] }, { actions: [] }] },
    sheets: [{ name: 'Sheet1', cells: {} }],
  });
  assert.throws(() => openBook(emptyAction), (e) => e.code === 'BAD_FILE');

  const nonCanonicalName = path.join(dir, 'name.json');
  writeV2(nonCanonicalName, {
    rev: 0,
    names: { X: 'Sheet1!A1' },
    history: {},
    sheets: [{ name: 'Sheet1', cells: {} }],
  });
  assert.throws(() => openBook(nonCanonicalName), (e) => e.code === 'BAD_FILE');

  const missingSheetName = path.join(dir, 'missingname.json');
  writeV2(missingSheetName, {
    rev: 0,
    names: { X: 'Нет!$A$1' },
    history: {},
    sheets: [{ name: 'Sheet1', cells: {} }],
  });
  assert.throws(() => openBook(missingSheetName), (e) => e.code === 'BAD_FILE');
});
