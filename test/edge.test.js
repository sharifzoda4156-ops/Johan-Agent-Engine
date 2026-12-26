import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createBook, openBook } from '../src/book.js';
import { parse, renderFormula } from '../src/parser.js';

const set = (at, input) => ({ op: 'set', at, input });
const tmp = (name = 'book.json') => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-edge-')), name);

test('длинные дроби, левоассоциативные ошибки и не-BMP идентификаторы', () => {
  const book = createBook();
  const longFrac = '0.' + '1'.repeat(5001);
  book.apply([
    set('Sheet1!A1', longFrac),
    set('Sheet1!A2', `=${longFrac}`),
    set('Sheet1!A3', '=1+"x"+1/0'),
    set('Sheet1!A4', '="x"+1/0'),
    { op: 'defineName', name: '𐐀', ref: 'Sheet1!A1' },
    set('Sheet1!A5', '=𐐀+1'),
    { op: 'addSheet', name: '𐐀' },
    set('𐐀!A1', '7'),
    set('Sheet1!A6', '=𐐀!A1+1'),
  ]);
  assert.equal(book.display('Sheet1!A1'), '0.111111111111');
  assert.equal(book.display('Sheet1!A2'), '0.111111111111');
  assert.equal(book.display('Sheet1!A3'), '#VALUE!');
  assert.equal(book.display('Sheet1!A4'), '#DIV/0!');
  assert.equal(book.display('Sheet1!A5'), '1.111111111111');
  assert.equal(book.display('Sheet1!A6'), '8');
});

test('каноническая запись: $ при совпадающих строках и столбцах', () => {
  assert.equal(renderFormula(parse('=$A1:A$2')), '=$A1:A$2');
  assert.equal(renderFormula(parse('=A$1:B1')), '=A$1:B1');
  assert.equal(renderFormula(parse('=B$3:$A1')), '=$A1:B$3');
  assert.equal(renderFormula(parse("='a''b'!A1")), "='a''b'!A1");
  assert.equal(renderFormula(parse('=Лист!A1')), '=Лист!A1');
});

test('COUNT игнорирует ошибки, SUM их распространяет', () => {
  const book = createBook();
  book.apply([
    set('Sheet1!A1', '1'),
    set('Sheet1!A2', '=COUNT(Нет!A1,1/0,A1)'),
    set('Sheet1!A3', '=SUM(Нет!A1)'),
    set('Sheet1!A4', '=SUM(1/0,1)'),
  ]);
  assert.equal(book.display('Sheet1!A2'), '1');
  assert.equal(book.display('Sheet1!A3'), '#REF!');
  assert.equal(book.display('Sheet1!A4'), '#DIV/0!');
});

test('ссылка на отсутствующий лист и имя ждут появления листа', () => {
  const calls = [];
  const book = createBook({ onEvaluate: (s, a) => calls.push(`${s}!${a}`) });
  book.apply([
    set('Sheet1!A1', '=Будущий!A1+1'),
    set('Sheet1!A2', '=SUM(N)'),
    { op: 'defineName', name: 'N', ref: 'Будущий!A1:A2' },
  ]);
  assert.equal(book.get('Sheet1!A1').input, '=Будущий!A1+1');
  assert.equal(book.display('Sheet1!A1'), '#REF!');
  assert.equal(book.display('Sheet1!A2'), '#REF!');
  calls.length = 0;
  book.apply([{ op: 'addSheet', name: 'Будущий' }, set('Будущий!A1', '5'), set('Будущий!A2', '7')]);
  assert.equal(book.display('Sheet1!A1'), '6');
  assert.equal(book.display('Sheet1!A2'), '12');
  assert.ok(calls.includes('Sheet1!A1'));
  assert.ok(calls.includes('Sheet1!A2'));
});

test('цикл через диапазон и разрыв цикла', () => {
  const book = createBook();
  book.apply([set('Sheet1!A1', '=SUM(A1:A2)'), set('Sheet1!A2', '3')]);
  assert.equal(book.display('Sheet1!A1'), '#CYCLE!');
  book.apply(set('Sheet1!A1', '=SUM(A2:A3)'));
  assert.equal(book.display('Sheet1!A1'), '3');
});

test('отмена удаления листа возвращает порядок, формулы и имена', () => {
  const book = createBook();
  book.apply([
    { op: 'addSheet', name: 'B' },
    { op: 'addSheet', name: 'C', index: 1 },
    set('Sheet1!A1', '1'), set('B!A1', '=Sheet1!A1+1'), set('C!A1', '3'),
    { op: 'defineName', name: 'X', ref: 'B!A1' },
    set('Sheet1!B1', '=SUM(X)'),
  ]);
  assert.deepEqual(book.sheets(), ['Sheet1', 'C', 'B']);
  book.apply({ op: 'removeSheet', sheet: 'B' });
  assert.equal(book.display('Sheet1!B1'), '#REF!');
  assert.deepEqual(book.names(), [{ name: 'X', ref: '#REF!' }]);
  book.undo();
  assert.deepEqual(book.sheets(), ['Sheet1', 'C', 'B']);
  assert.deepEqual(book.names(), [{ name: 'X', ref: 'B!$A$1' }]);
  assert.equal(book.get('Sheet1!B1').input, '=SUM(X)');
  assert.equal(book.display('Sheet1!B1'), '2');
  assert.equal(book.get('B!A1').input, '=Sheet1!A1+1');
});

test('отмена copy и move, атомарный откат пачки с удалением листа', () => {
  const book = createBook();
  book.apply([set('Sheet1!A1', '=B1'), set('Sheet1!B1', '1'), { op: 'addSheet', name: 'B' }]);
  book.apply({ op: 'copy', from: 'Sheet1!A1:B1', to: 'Sheet1!D1' });
  assert.equal(book.get('Sheet1!D1').input, '=E1');
  book.undo();
  assert.equal(book.get('Sheet1!D1').type, 'empty');
  book.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!C1' });
  assert.equal(book.get('Sheet1!C1').input, '=B1');
  book.undo();
  assert.equal(book.get('Sheet1!A1').input, '=B1');
  assert.equal(book.get('Sheet1!C1').type, 'empty');
  const rev = book.rev;
  assert.throws(() => book.apply([
    { op: 'removeSheet', sheet: 'B' },
    set('Sheet1!A1', 'x'),
    { op: 'removeSheet', sheet: 'Нет' },
  ]), { code: 'NO_SHEET' });
  assert.equal(book.rev, rev);
  assert.deepEqual(book.sheets(), ['Sheet1', 'B']);
  assert.equal(book.get('Sheet1!C1').type, 'empty');
});

test('устаревшие удаления строк и столбцов обрезаются по краю листа', () => {
  const book = createBook();
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 99995, count: 5 });
  const res = book.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 99990, count: 10 }, { base: 0 });
  assert.deepEqual(res.ops, [{ op: 'deleteRows', sheet: 'Sheet1', at: 99990, count: 11 }]);
  const cols = createBook();
  cols.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'ZW', count: 5 });
  const rc = cols.apply({ op: 'deleteCols', sheet: 'Sheet1', at: 'ZS', count: 6 }, { base: 0 });
  assert.deepEqual(rc.ops, [{ op: 'deleteCols', sheet: 'Sheet1', at: 'ZS', count: 8 }]);
});

test('устаревшие правки: формула через move, колонки и конфликты', () => {
  const book = createBook();
  book.apply([set('Sheet1!A1', '1'), set('Sheet1!B1', '2')]); // rev1
  book.apply({ op: 'addSheet', name: 'Two' }); // rev2
  book.apply({ op: 'move', from: 'Sheet1!A1', to: 'Two!A1' }); // rev3
  // set из rev1 в C1 с формулой =A1: ссылка переехала на Two!A1
  book.apply(set('Sheet1!C1', '=A1'), { base: 1 });
  assert.equal(book.get('Sheet1!C1').input, '=Two!A1');
  assert.equal(book.display('Sheet1!C1'), '1');
  // set из rev1 прямо в A1: адрес переехал на Two!A1, формула с неявной ссылкой на лист Two
  book.apply(set('Sheet1!A1', '=B1'), { base: 1 });
  assert.equal(book.get('Two!A1').input, '=Sheet1!B1');
  assert.equal(book.display('Two!A1'), '2');
  // колонки
  const b2 = createBook();
  b2.apply([set('Sheet1!A1', '1'), set('Sheet1!C1', '3')]); // rev1
  b2.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'B', count: 1 }); // rev2 C->D
  const res = b2.apply({ op: 'deleteCols', sheet: 'Sheet1', at: 'C', count: 1 }, { base: 1 });
  // из rev1 столбец C после вставки B стал D
  assert.deepEqual(res.ops, [{ op: 'deleteCols', sheet: 'Sheet1', at: 'D', count: 1 }]);
  assert.equal(b2.display('Sheet1!A1'), '1');
  assert.equal(b2.get('Sheet1!C1').type, 'empty');
  // удалённый лист -> конфликт
  const b3 = createBook();
  b3.apply([set('Sheet1!A1', '1'), { op: 'addSheet', name: 'Two' }]);
  b3.apply({ op: 'removeSheet', sheet: 'Sheet1' });
  assert.throws(() => b3.apply(set('Sheet1!A1', '2'), { base: 1 }), { code: 'CONFLICT' });
});

test('пересчёт при copy/move ссылающихся формул', () => {
  const calls = [];
  const book = createBook({ onEvaluate: (s, a) => calls.push(a) });
  book.apply([
    set('Sheet1!A1', '1'), set('Sheet1!B1', '=A1+1'),
    set('Sheet1!D1', '=5+5'),
  ]);
  calls.length = 0;
  book.apply(set('Sheet1!A1', '2'));
  assert.deepEqual(calls, ['B1']);
  calls.length = 0;
  book.apply({ op: 'copy', from: 'Sheet1!D1', to: 'Sheet1!E1' });
  // новая формула E1 пересчитывается; B1 не ссылается на D1/E1
  assert.ok(calls.includes('E1'));
  assert.ok(!calls.includes('B1'));
  calls.length = 0;
  book.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!A2' });
  // B1 ссылался на A1, который переехал -> пересчёт
  assert.ok(calls.includes('B1'));
  assert.equal(book.get('Sheet1!B1').input, '=A2+1');
});

test('обмен через Python: случайная книга и одна испорченная ячейка', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-cross-'));
  const file = path.join(dir, 'book.json');
  const book = createBook();
  const ops = [
    set('Sheet1!A1', '1'), set('Sheet1!A2', '2'), set('Sheet1!A3', '=A1+A2'),
    set('Sheet1!B1', '=SUM(A1:A3)'), set('Sheet1!B2', '=IF(A3=3,"ok","no")'),
    set('Sheet1!B3', '=SUMIF(A1:A2,">1",A2:A2)'), set('Sheet1!B4', '=MATCH(2,A1:A2)'),
    set('Sheet1!B5', '=INDEX(A1:A2,2)'), set('Sheet1!C1', '=C2+1'), set('Sheet1!C2', '=C1+1'),
    { op: 'addSheet', name: 'Данные' }, set('Данные!A1', '10'),
    { op: 'defineName', name: 'X', ref: 'Данные!A1' },
    set('Sheet1!C3', '=X*2'),
  ];
  book.apply(ops);
  book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  book.apply({ op: 'renameSheet', sheet: 'Данные', name: 'Данные 2' });
  book.save(file);
  const run = () => spawnSync('python3', ['-m', 'gridcheck', file], {
    cwd: path.resolve(import.meta.dirname, '../python'), encoding: 'utf8',
  });
  let r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).ok, true);
  assert.equal(JSON.parse(r.stdout).cells, book.cells('Sheet1').length + book.cells('Данные 2').length);
  // портим сохранённое значение одной формулы
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const target = data.sheets[0].cells.B2;
  const was = target.value;
  target.value = was === '999' ? '888' : '999';
  fs.writeFileSync(file, JSON.stringify(data));
  r = run();
  assert.equal(r.status, 1);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, false);
  assert.equal(out.mismatches.length, 1);
  assert.equal(out.mismatches[0].sheet, data.sheets[0].name);
  // BAD_FILE
  fs.writeFileSync(file, '{"v":2');
  r = run();
  assert.equal(r.status, 2);
  assert.deepEqual(JSON.parse(r.stdout), { error: 'BAD_FILE' });
});

test('Python считает длинную цепочку после Node', () => {
  const file = tmp();
  const book = createBook();
  const ops = [set('Sheet1!A1', '1')];
  for (let i = 2; i <= 2000; i++) ops.push(set(`Sheet1!A${i}`, `=A${i - 1}+1`));
  book.apply(ops);
  book.save(file);
  const r = spawnSync('python3', ['-m', 'gridcheck', file], {
    cwd: path.resolve(import.meta.dirname, '../python'), encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).cells, 2000);
});
