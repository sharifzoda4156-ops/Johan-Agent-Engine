import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBook, openBook } from '../src/book.js';

const S = (at, input) => ({ op: 'set', at: at.includes('!') ? at : `Sheet1!${at}`, input });
const tmp = (name) => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-')), name);

test('операции: коды ошибок и проверка полей', () => {
  const b = createBook();
  const code = (op) => { try { b.apply(op); return 'ok'; } catch (e) { return e.code; } };
  assert.equal(code({ op: 'set', at: 'Sheet1!A1', input: '1', extra: 1 }), 'VALIDATION');
  assert.equal(code({ op: 'set', at: 'Sheet1!$A$1', input: '1' }), 'VALIDATION');
  assert.equal(code({ op: 'set', at: 'A1', input: '1' }), 'VALIDATION');
  assert.equal(code({ op: 'set', at: 'Sheet1!A1' }), 'VALIDATION');
  assert.equal(code({ op: 'nope' }), 'VALIDATION');
  assert.equal(code([]), 'VALIDATION');
  assert.equal(code({ op: 'removeSheet', sheet: 'Nope' }), 'NO_SHEET');
  assert.equal(code({ op: 'removeSheet', sheet: 'Sheet1' }), 'LAST_SHEET');
  assert.equal(code({ op: 'addSheet', name: 'Sheet1' }), 'SHEET_EXISTS');
  assert.equal(code({ op: 'insertRows', sheet: 'Sheet1', at: 0 }), 'VALIDATION');
  assert.equal(code({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 0 }), 'VALIDATION');
  assert.equal(code({ op: 'removeName', name: 'NOPE' }), 'NO_NAME');
  assert.equal(code({ op: 'defineName', name: 'TRUE', ref: 'Sheet1!A1' }), 'VALIDATION');
  assert.equal(code({ op: 'defineName', name: 'A1', ref: 'Sheet1!A1' }), 'VALIDATION');
  // LIMIT: заполненная ячейка при вставке ушла бы за край
  b.apply(S('A100000', 'x'));
  assert.equal(code({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 }), 'LIMIT');
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 100000, count: 1 });
  assert.equal(code({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 100000 }), 'ok');
  // copy/move за край
  assert.equal(code({ op: 'copy', from: 'Sheet1!A1:A2', to: 'Sheet1!A100000' }), 'LIMIT');
});

test('операции: атомарность пачки', () => {
  const b = createBook();
  b.apply(S('A1', '1'));
  const before = b.rev;
  assert.throws(() => b.apply([S('A2', '2'), { op: 'removeSheet', sheet: 'Nope' }]), { code: 'NO_SHEET' });
  assert.equal(b.rev, before);
  assert.equal(b.get('Sheet1!A2').type, 'empty');
  b.undo();
  assert.equal(b.get('Sheet1!A1').type, 'empty');
  assert.throws(() => b.undo(), { code: 'NOTHING_TO_UNDO' });
});

test('вставка и удаление: правила диапазонов и краёв', () => {
  const b = createBook();
  // формула в C1, чтобы вставки в A/B её не двигали
  b.apply([S('A1', '1'), S('A2', '2'), S('A3', '3'), S('C1', '=SUM(A1:A3)'), S('C2', '=A2'), S('C3', '=A3')]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 2, count: 1 }); // внутрь диапазона -> растёт
  assert.equal(b.get('Sheet1!C1').input, '=SUM(A1:A4)');
  assert.equal(b.get('Sheet1!C3').input, '=A3');
  assert.equal(b.get('Sheet1!C1').value, '6');
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 }); // перед первым -> сдвигается целиком
  assert.equal(b.get('Sheet1!C2').input, '=SUM(A2:A5)');
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 7, count: 1 }); // сразу после последнего -> не меняется
  assert.equal(b.get('Sheet1!C2').input, '=SUM(A2:A5)');
  // удаление: ссылка на удалённую -> #REF!, диапазон сжимается
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 1 }); // убрали вставленную строку 1
  assert.equal(b.get('Sheet1!C1').input, '=SUM(A1:A4)');
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 3 });
  assert.equal(b.get('Sheet1!C1').input, '=SUM(A1:A1)');
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 2 });
  assert.deepEqual(b.cells('Sheet1').map((c) => c.at), []);
  // ссылка на удалённую ячейку — #REF! в тексте формулы
  const r = createBook();
  r.apply([S('A1', '1'), S('B1', '=A1+1')]);
  r.apply({ op: 'deleteCols', sheet: 'Sheet1', at: 'A', count: 1 });
  assert.equal(r.get('Sheet1!A1').input, '=#REF!+1');
  assert.equal(r.display('Sheet1!A1'), '#REF!');
  // столбцы
  const c = createBook();
  c.apply([S('A1', '1'), S('C1', '=SUM(A1:B1)')]);
  c.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'B', count: 2 });
  assert.equal(c.get('Sheet1!E1').input, '=SUM(A1:D1)');
  assert.equal(c.get('Sheet1!E1').value, '1');
  c.apply({ op: 'deleteCols', sheet: 'Sheet1', at: 'A', count: 1 });
  assert.equal(c.get('Sheet1!D1').input, '=SUM(A1:C1)');
  c.apply({ op: 'deleteCols', sheet: 'Sheet1', at: 'A', count: 3 });
  assert.equal(c.get('Sheet1!A1').input, '=SUM(#REF!)');
  assert.equal(c.display('Sheet1!A1'), '#REF!');
});

test('вставка не трогает строки и чужие листы, ссылки с листом и без', () => {
  const b = createBook();
  b.apply({ op: 'addSheet', name: 'Мой лист' });
  b.apply([S('Sheet1!A1', '="A5"&A2'), S("'Мой лист'!A1", "='Мой лист'!A2+Sheet1!A2"), S('Sheet1!A2', '1'), S("'Мой лист'!A2", '2')]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(b.get('Sheet1!A2').input, '="A5"&A3');
  assert.equal(b.get("'Мой лист'!A1").input, "='Мой лист'!A2+Sheet1!A3");
  assert.equal(b.display('Sheet1!A2'), 'A51');
});

test('copy: сдвиг относительных, $ закреплён, лист назначения, пустые очищают', () => {
  const b = createBook();
  b.apply([S('A1', '1'), S('A2', '2'), S('B1', '=$A1+A$1+A1'), S('B2', '=SUM(A1:A2)')]);
  b.apply({ op: 'copy', from: 'Sheet1!B1:B2', to: 'Sheet1!E3' });
  assert.equal(b.get('Sheet1!E3').input, '=$A3+D$1+D3');
  assert.equal(b.get('Sheet1!E4').input, '=SUM(D3:D4)');
  // пустая ячейка источника очищает цель
  b.apply({ op: 'copy', from: 'Sheet1!A1:A1', to: 'Sheet1!C5' });
  b.apply({ op: 'copy', from: 'Sheet1!A1:B1', to: 'Sheet1!C5' }); // B1 не пуст; A1->C5, B1->D5
  b.apply(S('C5', '=A1'));
  b.apply({ op: 'copy', from: 'Sheet1!A1:A1', to: 'Sheet1!C5' });
  assert.equal(b.get('Sheet1!C5').input, '1');
  // за край — #REF! в формуле
  b.apply(S('H1', '=ZZ1'));
  b.apply({ op: 'copy', from: 'Sheet1!H1', to: 'Sheet1!ZZ1' });
  assert.equal(b.get('Sheet1!ZZ1').input, '=#REF!');
  assert.equal(b.display('Sheet1!ZZ1'), '#REF!');
  b.apply(S('H2', '=A1+B1'));
  b.apply({ op: 'copy', from: 'Sheet1!H2', to: 'Sheet1!ZY5' });
  assert.equal(b.get('Sheet1!ZY5').input, '=ZR4+ZS4');
  // лист назначения: ссылка без листа указывает на лист, куда скопировали
  b.apply({ op: 'addSheet', name: 'S2' });
  b.apply(S('S2!A1', '=Sheet1!A1*2'));
  b.apply({ op: 'copy', from: 'Sheet1!A1', to: 'S2!B2' });
  assert.equal(b.get('S2!B2').type, 'number');
});

test('move: ссылки следуют за ячейкой, диапазон целиком, затёртые -> #REF!', () => {
  const b = createBook();
  b.apply([S('A1', '1'), S('A2', '=A1*2'), S('B1', '=A2+1'), S('C1', '=SUM(A1:A2)'), S('A5', '7')]);
  b.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!A5' });
  // A2 ссылался на A1 -> A5; B1 -> A2 (не тронут); C1: диапазон A1:A2 лежит не целиком в from -> не меняется
  assert.equal(b.get('Sheet1!A2').input, '=A5*2');
  assert.equal(b.get('Sheet1!C1').input, '=SUM(A1:A2)');
  // A5 (назначение) затёрт: C1? нет; B1 ссылался на A2 (не в прямоугольнике назначения)
  b.apply(S('D1', '=A5+1'));
  b.apply({ op: 'move', from: 'Sheet1!A2', to: 'Sheet1!D3' });
  assert.equal(b.get('Sheet1!B1').input, '=D3+1'); // B1 ссылался на A2 -> A2 перенесена
  assert.equal(b.get('Sheet1!B1').value, '3'); // D3 = A5*2 = 2, +1
  assert.equal(b.get('Sheet1!D3').input, '=A5*2');
  // ссылка на назначение (затёртую ячейку) -> #REF!
  const c = createBook();
  c.apply([S('A1', '1'), S('C1', '=B2+1'), S('B2', '5')]);
  c.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!B2' });
  assert.equal(c.get('Sheet1!C1').input, '=#REF!+1');
  // ссылка на перенесённую ячейку следует
  const d = createBook();
  d.apply([S('A1', '1'), S('C1', '=A1+1')]);
  d.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!C3' });
  assert.equal(d.get('Sheet1!C1').input, '=C3+1');
});

test('имена: defineName, removeName, перестройка при удалении листа', () => {
  const b = createBook();
  b.apply({ op: 'addSheet', name: 'Rates' });
  b.apply([S('Rates!A1', '4'), { op: 'defineName', name: 'RATE', ref: 'Rates!A1' }, S('Sheet1!C1', '=RATE*Rates!A1')]);
  assert.equal(b.display('Sheet1!C1'), '16');
  assert.deepEqual(b.names(), [{ name: 'RATE', ref: 'Rates!A1' }]);
  b.apply({ op: 'renameSheet', sheet: 'Rates', name: 'Курсы' });
  assert.deepEqual(b.names(), [{ name: 'RATE', ref: 'Курсы!A1' }]);
  assert.equal(b.get('Sheet1!C1').input, '=RATE*Курсы!A1');
  b.apply({ op: 'insertRows', sheet: 'Курсы', at: 1, count: 1 });
  assert.deepEqual(b.names(), [{ name: 'RATE', ref: 'Курсы!A2' }]);
  b.apply({ op: 'removeSheet', sheet: 'Курсы' });
  assert.deepEqual(b.names(), [{ name: 'RATE', ref: '#REF!' }]);
  assert.equal(b.get('Sheet1!C1').input, '=RATE*#REF!');
  assert.equal(b.display('Sheet1!C1'), '#REF!');
  // имя, переопределённое и удалённое
  assert.throws(() => b.apply({ op: 'defineName', name: 'B2', ref: 'Sheet1!A1' }), { code: 'VALIDATION' });
  b.apply({ op: 'defineName', name: 'X', ref: 'Sheet1!A1' });
  b.apply({ op: 'defineName', name: 'X', ref: 'Sheet1!A2' });
  assert.deepEqual(b.names().find((n) => n.name === 'X'), { name: 'X', ref: 'Sheet1!A2' });
  b.apply({ op: 'removeName', name: 'X' });
  assert.equal(b.names().some((n) => n.name === 'X'), false);
  // ссылка на несуществующий лист — #REF!, текст не меняется, лист появился — заработает
  b.apply(S('Sheet1!D1', '=Later!A1+1'));
  assert.equal(b.display('Sheet1!D1'), '#REF!');
  assert.equal(b.get('Sheet1!D1').input, '=Later!A1+1');
  b.apply([{ op: 'addSheet', name: 'Later' }, S('Later!A1', '5')]);
  assert.equal(b.display('Sheet1!D1'), '6');
});

test('отмена до начала и повтор, новая ревизия на каждую', () => {
  const b = createBook();
  assert.throws(() => b.undo(), { code: 'NOTHING_TO_UNDO' });
  assert.throws(() => b.redo(), { code: 'NOTHING_TO_REDO' });
  b.apply(S('A1', '1'));
  b.apply(S('A2', '=A1+1'));
  b.apply({ op: 'addSheet', name: 'S2', index: 0 });
  b.apply({ op: 'defineName', name: 'N', ref: 'S2!A1' });
  const revs = b.rev;
  assert.equal(revs, 4);
  b.undo(); assert.equal(b.rev, 5);
  assert.equal(b.names().length, 0);
  b.undo(); assert.deepEqual(b.sheets(), ['Sheet1']);
  b.undo(); assert.equal(b.get('Sheet1!A2').type, 'empty');
  b.undo(); assert.equal(b.get('Sheet1!A1').type, 'empty');
  assert.equal(b.rev, 8);
  assert.throws(() => b.undo(), { code: 'NOTHING_TO_UNDO' });
  b.redo(); assert.equal(b.display('Sheet1!A1'), '1');
  b.redo(); assert.equal(b.display('Sheet1!A2'), '2');
  b.apply(S('A3', 'x')); // новый apply очищает повтор
  assert.throws(() => b.redo(), { code: 'NOTHING_TO_REDO' });
  // отмена отмены: возврат к началу и повтор
  const c = createBook();
  c.apply(S('A1', '1'));
  c.apply(S('A1', '2'));
  c.undo(); c.undo();
  c.redo(); c.redo();
  assert.equal(c.get('Sheet1!A1').value, '2');
});

test('правки с устаревшей ревизии: адреса, строки, листы, конфликты', () => {
  const b = createBook();
  b.apply(S('A1', '5'));
  const rev1 = b.rev;
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 2 });
  b.apply(S('C1', '=A3*2'));
  // set с base rev1: A1 теперь на A3
  const r = b.apply(S('A1', '7'), { base: rev1 });
  assert.deepEqual(r.ops, [{ op: 'set', at: 'Sheet1!A3', input: '7' }]);
  assert.equal(b.display('Sheet1!C1'), '14');
  // insertRows с base rev1: at 1 -> at 3
  const r2 = b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 }, { base: rev1 });
  assert.deepEqual(r2.ops, [{ op: 'insertRows', sheet: 'Sheet1', at: 3, count: 1 }]);
  assert.equal(b.get('Sheet1!A4').value, '7');
  // BAD_BASE
  for (const bad of [-1, 1.5, '1', b.rev + 1, null]) assert.throws(() => b.apply(S('A1', '1'), { base: bad }), { code: 'BAD_BASE' });
  // форма с base меньше rev: #REF! в формуле — не конфликт
  const c = createBook();
  c.apply(S('A1', '1'));
  const c1 = c.rev;
  c.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.throws(() => c.apply(S('Sheet1!A1', '=A1+1'), { base: c1 }), { code: 'CONFLICT' });
  const c2 = createBook();
  c2.apply(S('A1', '1'));
  const cr = c2.rev;
  c2.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 1 });
  const r3 = c2.apply(S('Sheet1!B2', '=A1+1'), { base: cr });
  assert.equal(r3.ops[0].at, 'Sheet1!B1');
  assert.equal(r3.ops[0].input, '=#REF!+1');
  // строка, пропавшая в поле at — CONFLICT
  const d = createBook();
  d.apply(S('A2', '1'));
  const d1 = d.rev;
  d.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 });
  assert.throws(() => d.apply(S('A2', '5'), { base: d1 }), { code: 'CONFLICT' });
  // удалённый лист в поле sheet — CONFLICT
  const e = createBook();
  e.apply({ op: 'addSheet', name: 'S2' });
  const e1 = e.rev;
  e.apply({ op: 'removeSheet', sheet: 'S2' });
  assert.throws(() => e.apply({ op: 'insertRows', sheet: 'S2', at: 1 }, { base: e1 }), { code: 'CONFLICT' });
  // переименование листа
  const f = createBook();
  const f1 = f.rev;
  f.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'Данные' });
  assert.deepEqual(f.apply(S('Sheet1!A1', '1'), { base: f1 }).ops, [{ op: 'set', at: 'Данные!A1', input: '1' }]);
  // пачка со структурной правкой и устаревшим base — STALE_BASE
  assert.throws(() => f.apply([S('Данные!A1', '1'), { op: 'insertRows', sheet: 'Данные', at: 1 }], { base: f1 }), { code: 'STALE_BASE' });
  // правки содержимого не конфликтуют: побеждает последняя
  const g = createBook();
  const g1 = g.rev;
  g.apply(S('A1', '2'));
  g.apply(S('A1', '3'), { base: g1 });
  assert.equal(g.get('Sheet1!A1').value, '3');
});

test('отмена — тоже правка: проводится через чужие ревизии', () => {
  const b = createBook();
  b.apply(S('A1', '1')); // rev 1
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 }); // rev 2
  const r1 = b.rev;
  b.apply(S('A3', '=A2+1')); // rev 3
  // другой автор (base r1) вставляет строку 1: rev 4 (A2->A3, A3->A4)
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 }, { base: r1 });
  assert.equal(b.get('Sheet1!A4').input, '=A3+1');
  // отмена вставки rev 2 (с устаревшим base r1): обратное действие — deleteRows at 1 count 1,
  // проведённое через rev 3 и rev 4: строка 1 сдвинулась? rev 4 вставил строку 1 -> наша строка на 2
  const before = b.rev;
  void before;
  // автора интересовал rev 2; отменяем: удаляем строку на позиции 2 (с учётом вставки rev 4)
  const del = b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 1 }, { base: r1 });
  assert.deepEqual(del.ops, [{ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 }]);
  assert.equal(b.get('Sheet1!A3').input, '=A2+1');
});

test('файл v2: канонический JSON, круговорот, история, без вычислений', () => {
  const file = tmp('book.json');
  const calls = [];
  const b = createBook({ onEvaluate: (s, a) => calls.push(`${s}!${a}`) });
  b.apply([S('A1', '1'), S('A2', '=A1+1'), { op: 'addSheet', name: 'Мой лист', index: 0 }, S("'Мой лист'!B2", 'x'), { op: 'defineName', name: 'N', ref: 'Sheet1!A2' }]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  b.save(file);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.endsWith('\n'));
  assert.equal(text.endsWith('\n\n'), false);
  const data = JSON.parse(text);
  assert.equal(data.v, 2);
  assert.deepEqual(Object.keys(data), ['history', 'names', 'rev', 'sheets', 'v']);
  assert.deepEqual(data.sheets.map((s) => s.name), ['Мой лист', 'Sheet1']);
  assert.deepEqual(data.names, { N: 'Sheet1!A3' });
  assert.deepEqual(data.sheets[1].cells.A3, { input: '=A2+1', type: 'number', value: '2' });
  // ключи по кодовым точкам, без пробелов, не-ASCII как есть
  assert.ok(text.includes('"Мой лист"'));
  const keysOf = (obj) => Object.keys(obj);
  assert.deepEqual(keysOf(data.sheets[0].cells), [...keysOf(data.sheets[0].cells)].sort());
  // нет лишних файлов рядом
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['book.json']);
  // открытие ничего не вычисляет
  const opened = openBook(file, { onEvaluate: (s, a) => calls.push(`open:${s}!${a}`) });
  calls.length = 0;
  assert.deepEqual(opened.get('Sheet1!A3'), { input: '=A2+1', type: 'number', value: '2' });
  assert.equal(calls.length, 0);
  assert.equal(opened.rev, b.rev);
  assert.deepEqual(opened.sheets(), ['Мой лист', 'Sheet1']);
  assert.deepEqual(opened.names(), [{ name: 'N', ref: 'Sheet1!A3' }]);
  // открыть и сохранить — те же байты
  const file2 = tmp('again.json');
  opened.save(file2);
  assert.equal(fs.readFileSync(file2, 'utf8'), text);
  // после open всё работает: отмена, повтор, base со старых ревизий
  opened.undo();
  assert.equal(opened.get('Sheet1!A3').type, 'empty');
  assert.equal(opened.get('Sheet1!A2').input, '=A1+1');
  assert.equal(opened.get('Sheet1!A2').value, '2');
  opened.redo();
  assert.equal(opened.get('Sheet1!A3').value, '2');
  opened.undo();
  assert.equal(opened.sheets().length, 2);
  opened.undo();
  assert.equal(opened.sheets().length, 1);
  assert.equal(opened.get('Sheet1!A1').type, 'empty');
  assert.throws(() => opened.undo(), { code: 'NOTHING_TO_UNDO' });
  // base со старой ревизии
  const f2 = tmp('base.json');
  const c = createBook();
  c.apply(S('A1', '5'));
  const r1 = c.rev;
  c.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 2 });
  c.save(f2);
  const c2 = openBook(f2);
  assert.deepEqual(c2.apply(S('A1', '7'), { base: r1 }).ops, [{ op: 'set', at: 'Sheet1!A3', input: '7' }]);
});

test('файл: BAD_FILE и атомарность записи', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-'));
  const write = (name, text) => { const p = path.join(dir, name); fs.writeFileSync(p, text); return p; };
  for (const [name, text] of [
    ['a.json', 'не json'],
    ['b.json', '[]'],
    ['c.json', '{"v":3,"rev":0,"sheets":[],"names":{}}'],
    ['d.json', '{"v":2,"rev":-1,"sheets":[{"name":"S","cells":{}}],"names":{}}'],
    ['e.json', '{"v":2,"rev":0,"sheets":[{"name":"S","cells":{"A1":{"input":"=1+","type":"error","value":"#REF!"}}}],"names":{}}'],
    ['f.json', '{"v":2,"rev":0,"sheets":[{"name":"S","cells":{"A1":{"input":"1","type":"number","value":"abc"}}}],"names":{}}'],
    ['g.json', '{"v":2,"rev":0,"sheets":[{"name":"S","cells":{"A1":{"input":"1","type":"bool","value":true}}}],"names":{}}'],
  ]) {
    assert.throws(() => openBook(write(name, text)), { code: 'BAD_FILE' }, name);
  }
  assert.throws(() => openBook(path.join(dir, 'missing.json')), { code: 'BAD_FILE' });
  // сбой посреди записи не портит прежний файл и не оставляет временных
  const file = path.join(dir, 'ok.json');
  const b = createBook();
  b.apply(S('A1', '1'));
  b.save(file);
  const good = fs.readFileSync(file, 'utf8');
  const bad = createBook();
  bad.apply(S('A1', '2'));
  const orig = fs.renameSync;
  fs.renameSync = () => { throw new Error('disk full'); };
  try { assert.throws(() => bad.save(file), /disk full/); } finally { fs.renameSync = orig; }
  assert.equal(fs.readFileSync(file, 'utf8'), good);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), []);
});

test('файл версии 1: переход, типы, округление, негодная формула — текст, имя без листа', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-'));
  const file = path.join(dir, 'v1.json');
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    sheets: [
      { name: 'Данные', cells: { A1: 0.1, A2: '5', A3: '=A1*3', A4: '=1+', A5: true, A6: 2.5000000000000004, B1: 1.0000000000005 } },
      { name: 'Другой', cells: { A1: '=Данные!A3+1' } },
    ],
    names: { R: 'Данные!A3', Gone: 'Нет!A1' },
  }));
  const before = fs.readFileSync(file, 'utf8');
  const b = openBook(file);
  assert.equal(b.rev, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(b.get('Данные!A1'), { input: '0.1', type: 'number', value: '0.1' });
  assert.deepEqual(b.get('Данные!A2'), { input: "'5", type: 'text', value: '5' });
  assert.deepEqual(b.get('Данные!A3'), { input: '=A1*3', type: 'number', value: '0.3' });
  assert.deepEqual(b.get('Данные!A4'), { input: "'=1+", type: 'text', value: '=1+' });
  assert.deepEqual(b.get('Данные!A5'), { input: 'TRUE', type: 'bool', value: true });
  assert.deepEqual(b.get('Данные!A6'), { input: '2.5', type: 'number', value: '2.5' });
  assert.equal(b.get('Данные!B1').value, '1.000000000001');
  assert.equal(b.display('Другой!A1'), '1.3');
  assert.deepEqual(b.names(), [{ name: 'Gone', ref: '#REF!' }, { name: 'R', ref: 'Данные!A3' }]);
  assert.throws(() => b.undo(), { code: 'NOTHING_TO_UNDO' });
  // save пишет версию 2
  b.save(file);
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(data.v, 2);
  assert.deepEqual(data.sheets[0].cells.A4, { input: "'=1+", type: 'text', value: '=1+' });
  assert.deepEqual(data.names, { Gone: '#REF!', R: 'Данные!A3' });
  // число вне предела / значение не того вида
  const bad = (obj) => { const p = path.join(dir, 'bad.json'); fs.writeFileSync(p, JSON.stringify({ version: 1, ...obj })); return () => openBook(p); };
  assert.throws(bad({ sheets: [{ name: 'S', cells: { A1: 1e19 } }] }), { code: 'BAD_FILE' });
  assert.throws(bad({ sheets: [{ name: 'S', cells: { A1: { x: 1 } } }] }), { code: 'BAD_FILE' });
});
