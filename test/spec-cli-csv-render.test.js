import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createBook, openBook } from '../src/book.js';
import { toCsv } from '../src/csv.js';
import { renderSheet } from '../src/render.js';
import { tmpDir, tmpFile, set } from './spec-helpers.js';

const root = path.resolve(import.meta.dirname, '..');
const cli = (...args) => spawnSync(process.execPath, [path.join(root, 'src/cli.js'), ...args], { encoding: 'utf8' });

test('CSV: запятая и кавычки экранируются (жалоба 6)', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', 'a,b'),
    set('Sheet1', 'B1', 'a"b'),
    set('Sheet1', 'A2', 'plain'),
    set('Sheet1', 'B2', 'x"y,z'),
  ]);
  assert.equal(toCsv(b, 'Sheet1'), '"a,b","a""b"\nplain,"x""y,z"\n');
});

test('CSV: перевод строки в тексте экранируется кавычками', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', 'line1\nline2'));
  assert.equal(toCsv(b, 'Sheet1'), '"line1\nline2"\n');
});

test('CSV: значения как display, ошибки своим кодом', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '1.5'),
    set('Sheet1', 'B1', '=1/0'),
    set('Sheet1', 'A2', 'TRUE'),
  ]);
  assert.equal(toCsv(b, 'Sheet1'), '1.5,#DIV/0!\nTRUE,\n');
});

test('CSV и показ: нет листа — NO_SHEET', () => {
  const b = createBook();
  assert.throws(() => toCsv(b, 'Нет'), (e) => e.code === 'NO_SHEET');
  assert.throws(() => renderSheet(b, 'Нет'), (e) => e.code === 'NO_SHEET');
});

test('renderSheet: пустой лист', () => {
  const b = createBook();
  assert.equal(renderSheet(b, 'Sheet1'), '(пусто)\n');
});

test('команда без аргументов печатает подсказку', () => {
  const r = cli();
  assert.equal(r.status, 0);
  assert.match(r.stdout, /gridbook/);
  assert.match(r.stdout, /show/);
});

test('команда: set, get, apply, show, csv, undo', () => {
  const file = path.join(tmpDir(), 'cli.json');
  assert.equal(cli(file, 'set', 'Sheet1!A1', '5').status, 0);
  assert.equal(cli(file, 'set', 'Sheet1!A2', '=A1*3').status, 0);
  assert.equal(cli(file, 'get', 'Sheet1!A1').stdout, '5\n');
  assert.equal(cli(file, 'get', 'Sheet1!A2').stdout, '15\n');
  const applyRes = cli(file, 'apply', JSON.stringify([
    { op: 'addSheet', name: 'Мой лист', index: 1 },
    { op: 'set', at: "'Мой лист'!B2", input: '7' },
  ]));
  assert.equal(applyRes.status, 0);
  assert.equal(cli(file, 'get', "'Мой лист'!B2").stdout, '7\n');
  assert.equal(cli(file, 'csv', 'Sheet1').stdout, '5\n15\n');
  assert.match(cli(file, 'show', 'Sheet1').stdout, /15/);
  assert.equal(cli(file, 'undo').status, 0);
  assert.equal(cli(file, 'get', "'Мой лист'!B2").stderr.startsWith('NO_SHEET: '), true);
  assert.equal(cli(file, 'set', 'Sheet1!A3', 'текст, с запятой').status, 0);
  assert.equal(cli(file, 'csv', 'Sheet1').stdout, '5\n15\n"текст, с запятой"\n');
  const b = openBook(file);
  assert.equal(b.display('Sheet1!A2'), '15');
});

test('команда: ошибки печатают <CODE>: <MESSAGE> и код выхода 1', () => {
  const file = path.join(tmpDir(), 'cli.json');
  const bad = cli(file, 'get', 'Sheet1!');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^VALIDATION: .+\n$/);
  const noSheet = cli(file, 'get', 'Нет!A1');
  assert.equal(noSheet.status, 1);
  assert.match(noSheet.stderr, /^NO_SHEET: .+\n$/);
  const nothing = cli(file, 'undo');
  assert.equal(nothing.status, 1);
  assert.match(nothing.stderr, /^NOTHING_TO_UNDO: .+\n$/);
});

test('команда не меняет файл версии 1 при чтении', () => {
  const file = path.join(tmpDir(), 'v1.json');
  const original = JSON.stringify({
    version: 1,
    sheets: [{ name: 'Sheet1', cells: { A1: 2, A2: '=A1*3' } }],
    names: {},
  });
  fs.writeFileSync(file, original);
  assert.equal(cli(file, 'get', 'Sheet1!A2').stdout, '6\n');
  assert.equal(cli(file, 'csv').stdout, '2\n6\n');
  assert.equal(cli(file, 'show').status, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});
