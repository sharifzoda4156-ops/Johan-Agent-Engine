import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';
import { set } from './spec-helpers.js';

test('copy сдвигает относительные координаты, закреплённые $ не меняет', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'C1', '=$A1+A$1+$A$1+A1'));
  const r = b.apply({ op: 'copy', from: 'Sheet1!C1', to: 'Sheet1!D2' });
  assert.deepEqual(r.ops, [{ op: 'copy', from: 'Sheet1!C1', to: 'Sheet1!D2' }]);
  assert.equal(b.get('Sheet1!D2').input, '=$A2+B$1+$A$1+B2');
});

test('copy заново приводит диапазон к каноническому виду', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'C1', '=SUM($B2:A$1)'));
  assert.equal(b.get('Sheet1!C1').input, '=SUM(A$1:$B2)');
  b.apply({ op: 'copy', from: 'Sheet1!C1', to: 'Sheet1!D2' });
  assert.equal(b.get('Sheet1!D2').input, '=SUM(B$1:$B3)');
});

test('copy: ссылка за край листа — #REF!', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'B1', '=A1'));
  b.apply({ op: 'copy', from: 'Sheet1!B1', to: 'Sheet1!A1' });
  assert.equal(b.get('Sheet1!A1').input, '=#REF!');
  assert.equal(b.display('Sheet1!A1'), '#REF!');

  const c = createBook();
  c.apply(set('Sheet1', 'A1', '=ZZ1'));
  c.apply({ op: 'copy', from: 'Sheet1!A1', to: 'Sheet1!B1' });
  assert.equal(c.get('Sheet1!B1').input, '=#REF!');
});

test('copy: ссылка без листа указывает на лист, куда скопировали', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Sheet2' },
    set('Sheet1', 'A1', '10'),
    set('Sheet1', 'B1', '=A1'),
    set('Sheet1', 'C1', '=Sheet1!A1'),
    set('Sheet2', 'A1', '20'),
  ]);
  b.apply({ op: 'copy', from: 'Sheet1!B1', to: 'Sheet2!B1' });
  assert.equal(b.get('Sheet2!B1').input, '=A1');
  assert.equal(b.display('Sheet2!B1'), '20');
  b.apply({ op: 'copy', from: 'Sheet1!C1', to: 'Sheet2!C1' });
  assert.equal(b.get('Sheet2!C1').input, '=Sheet1!A1');
  assert.equal(b.display('Sheet2!C1'), '10');
});

test('copy между листами сдвигает координаты на расстояние копирования', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Sheet2' },
    set('Sheet1', 'B1', '=A1'),
    set('Sheet2', 'B2', '99'),
  ]);
  b.apply({ op: 'copy', from: 'Sheet1!B1', to: 'Sheet2!C2' });
  assert.equal(b.get('Sheet2!C2').input, '=B2');
  assert.equal(b.display('Sheet2!C2'), '99');
});

test('copy: пустые ячейки источника очищают цель', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '1'),
    set('Sheet1', 'B1', '9'),
    set('Sheet1', 'B2', '9'),
  ]);
  b.apply({ op: 'copy', from: 'Sheet1!A2', to: 'Sheet1!B1' });
  assert.equal(b.get('Sheet1!B1').type, 'empty');

  const c = createBook();
  c.apply([
    set('Sheet1', 'A1', '1'),
    set('Sheet1', 'B1', '8'),
    set('Sheet1', 'B2', '9'),
  ]);
  c.apply({ op: 'copy', from: 'Sheet1!A1:A2', to: 'Sheet1!B1' });
  assert.equal(c.get('Sheet1!B1').value, '1');
  assert.equal(c.get('Sheet1!B2').type, 'empty');
});

test('copy читает источник целиком до записи (перекрытие)', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '1'),
    set('Sheet1', 'A2', '2'),
    set('Sheet1', 'A3', '3'),
  ]);
  b.apply({ op: 'copy', from: 'Sheet1!A1:A3', to: 'Sheet1!A2' });
  assert.equal(b.get('Sheet1!A1').value, '1');
  assert.equal(b.get('Sheet1!A2').value, '1');
  assert.equal(b.get('Sheet1!A3').value, '2');
  assert.equal(b.get('Sheet1!A4').value, '3');
});

test('copy: прямоугольник за краем листа — LIMIT, книга не меняется', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '2')]);
  const rev = b.rev;
  assert.throws(
    () => b.apply({ op: 'copy', from: 'Sheet1!A1:A2', to: 'Sheet1!A100000' }),
    (e) => e.code === 'LIMIT',
  );
  assert.equal(b.rev, rev);
  assert.equal(b.get('Sheet1!A1').value, '1');
});

test('move: ссылки на перенесённую ячейку следуют за ней, источник очищается', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '5'),
    set('Sheet1', 'B1', '7'),
    set('Sheet1', 'C1', '=A1+1'),
  ]);
  b.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!B1' });
  assert.equal(b.get('Sheet1!A1').type, 'empty');
  assert.equal(b.get('Sheet1!B1').value, '5');
  assert.equal(b.get('Sheet1!C1').input, '=B1+1');
  assert.equal(b.display('Sheet1!C1'), '6');
});

test('move: сами перенесённые формулы продолжают указывать на те же ячейки', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '1'),
    set('Sheet1', 'B1', '=A1+1'),
  ]);
  b.apply({ op: 'move', from: 'Sheet1!B1', to: 'Sheet1!D1' });
  assert.equal(b.get('Sheet1!B1').type, 'empty');
  assert.equal(b.get('Sheet1!D1').input, '=A1+1');
  assert.equal(b.display('Sheet1!D1'), '2');
});

test('move: диапазон следует только целиком внутри from, прочие ссылки в прямоугольнике назначения — #REF!', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '2'), set('Sheet1', 'A3', '3'),
    set('Sheet1', 'B1', '9'), set('Sheet1', 'B2', '9'), set('Sheet1', 'B3', '9'),
    set('Sheet1', 'C1', '=SUM(A1:A2)'),
    set('Sheet1', 'D1', '=SUM(A1:A4)'),
    set('Sheet1', 'E1', '=A1'),
    set('Sheet1', 'F1', '=B1'),
    set('Sheet1', 'G1', '=SUM(B1:B2)'),
  ]);
  b.apply({ op: 'move', from: 'Sheet1!A1:A3', to: 'Sheet1!B1' });
  assert.equal(b.get('Sheet1!C1').input, '=SUM(B1:B2)');
  assert.equal(b.display('Sheet1!C1'), '3');
  assert.equal(b.get('Sheet1!D1').input, '=SUM(A1:A4)');
  assert.equal(b.display('Sheet1!D1'), '0');
  assert.equal(b.get('Sheet1!E1').input, '=B1');
  assert.equal(b.display('Sheet1!E1'), '1');
  assert.equal(b.get('Sheet1!F1').input, '=#REF!');
  assert.equal(b.get('Sheet1!G1').input, '=SUM(#REF!)');
  assert.equal(b.get('Sheet1!A1').type, 'empty');
  assert.equal(b.get('Sheet1!B1').value, '1');
  assert.equal(b.get('Sheet1!B2').value, '2');
  assert.equal(b.get('Sheet1!B3').value, '3');
});

test('move ячейки на другой лист: перенесённая формула получает имя листа, чтобы указывать туда же', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Sheet2' },
    set('Sheet1', 'A1', '5'),
    set('Sheet1', 'B1', '=A1'),
    set('Sheet2', 'A1', '99'),
  ]);
  b.apply({ op: 'move', from: 'Sheet1!B1', to: 'Sheet2!B1' });
  assert.equal(b.get('Sheet2!B1').input, '=Sheet1!A1');
  assert.equal(b.display('Sheet2!B1'), '5');
});

test('move ячейки на другой лист: чужие ссылки на неё получают имя листа', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Sheet2' },
    set('Sheet1', 'A1', '5'),
    set('Sheet1', 'C1', '=A1'),
    set('Sheet2', 'A1', '99'),
  ]);
  b.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet2!A1' });
  assert.equal(b.get('Sheet1!C1').input, '=Sheet2!A1');
  assert.equal(b.display('Sheet1!C1'), '5');
  assert.equal(b.get('Sheet1!A1').type, 'empty');
  assert.equal(b.get('Sheet2!A1').value, '5');
});

test('move обновляет имена, чьи ячейки и диапазоны лежат в from', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '5'), set('Sheet1', 'A2', '6'),
    { op: 'defineName', name: 'X', ref: 'Sheet1!A1' },
    { op: 'defineName', name: 'R', ref: 'Sheet1!A1:A2' },
    set('Sheet1', 'B1', '=X'),
    set('Sheet1', 'B2', '=SUM(R)'),
  ]);
  b.apply({ op: 'move', from: 'Sheet1!A1:A2', to: 'Sheet1!C1' });
  assert.deepEqual(b.names(), [
    { name: 'R', ref: 'Sheet1!$C$1:$C$2' },
    { name: 'X', ref: 'Sheet1!$C$1' },
  ]);
  assert.equal(b.display('Sheet1!B1'), '5');
  assert.equal(b.display('Sheet1!B2'), '11');
});

test('move: прямоугольник назначения за краем листа — LIMIT', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '2')]);
  const rev = b.rev;
  assert.throws(
    () => b.apply({ op: 'move', from: 'Sheet1!A1:A2', to: 'Sheet1!A100000' }),
    (e) => e.code === 'LIMIT',
  );
  assert.equal(b.rev, rev);
  assert.equal(b.get('Sheet1!A1').value, '1');
});
