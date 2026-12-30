import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBook, openBook } from '../src/book.js';

function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gridbook-storage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const set = (at, input) => ({ op: 'set', at, input });
const read = (file) => fs.readFileSync(file, 'utf8');

test('version 2 round-trips bytes, revisions, names and the two history stacks', (t) => {
  const dir = directory(t);
  const file = path.join(dir, 'book.json');
  const next = path.join(dir, 'copy.json');
  const book = createBook();
  book.apply([set('Sheet1!A1', '0.1'), set('Sheet1!B1', '=A1+0.2'),
    { op: 'defineName', name: '𐐀', ref: 'Sheet1!B1' }, { op: 'defineName', name: 'Ｃ', ref: 'Sheet1!A1' }]);
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1 });
  book.apply(set('Sheet1!A2', '4'));
  book.undo();
  book.save(file);
  const reopened = openBook(file, { onEvaluate: () => assert.fail('v2 open evaluated a formula') });
  assert.equal(reopened.rev, 4);
  assert.equal(reopened.display('Sheet1!B2'), '0.3');
  assert.match(read(file), /"names":\{"Ｃ":"Sheet1!\$A\$2","𐐀":"Sheet1!\$B\$2"\},"rev":4/u);
  reopened.save(next);
  assert.equal(read(next), read(file));
  const editing = openBook(next);
  assert.deepEqual(editing.redo(), { rev: 5 });
  assert.equal(editing.display('Sheet1!B2'), '4.2');
  editing.undo();
  assert.deepEqual(editing.apply(set('Sheet1!A1', '8'), { base: 1 }).ops, [set('Sheet1!A2', '8')]);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['book.json', 'copy.json']);
});

test('legacy migration preserves text types and reports malformed files', (t) => {
  const dir = directory(t);
  const file = path.join(dir, 'legacy.json');
  const source = '{"version":1,"sheets":[{"name":"Sheet1","cells":{"A1":"5","A2":"=1+","A3":5e-13,"A4":true,"A5":""}}],"names":{"gone":"NoSheet!A1"}}';
  fs.writeFileSync(file, source);
  const book = openBook(file);
  assert.equal(book.rev, 0);
  assert.equal(read(file), source);
  assert.deepEqual(book.cells('Sheet1').map(({ type, value }) => [type, value]), [
    ['text', '5'], ['text', '=1+'], ['number', '0.000000000001'], ['bool', true], ['text', ''],
  ]);
  assert.deepEqual(book.names(), [{ name: 'gone', ref: '#REF!' }]);
  book.save(file);
  assert.equal(JSON.parse(read(file)).v, 2);
  assert.deepEqual(openBook(file).cells('Sheet1'), book.cells('Sheet1'));
  for (const invalid of ['?', '{"v":9}', source.replace('5e-13', '1e18'), source.replace('true', 'null')]) {
    fs.writeFileSync(file, invalid);
    assert.throws(() => openBook(file), { code: 'BAD_FILE' });
  }
});

test('a failed replacement keeps the old file and removes its temporary file', (t) => {
  const dir = directory(t);
  const file = path.join(dir, 'book.json');
  const book = createBook();
  book.save(file);
  const old = read(file);
  book.apply(set('Sheet1!A1', '100'));
  const original = fs.renameSync;
  fs.renameSync = () => { throw new Error('injected rename failure'); };
  try { assert.throws(() => book.save(file), /injected rename failure/u); }
  finally { fs.renameSync = original; }
  assert.equal(read(file), old);
  assert.deepEqual(fs.readdirSync(dir), ['book.json']);
});

test('sheet indices past the end append and survive history serialization', (t) => {
  const file = path.join(directory(t), 'index.json');
  const book = createBook();
  book.apply({ op: 'addSheet', name: 'Last', index: 1e21 });
  assert.deepEqual(book.sheets(), ['Sheet1', 'Last']);
  book.save(file);
  const reopened = openBook(file);
  reopened.undo();
  assert.deepEqual(reopened.sheets(), ['Sheet1']);
  reopened.redo();
  assert.deepEqual(reopened.sheets(), ['Sheet1', 'Last']);
});
