import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';
import { set, countOf } from './spec-helpers.js';

test('цикл по себе: значение #CYCLE!', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '=A1'));
  assert.equal(b.display('Sheet1!A1'), '#CYCLE!');
  assert.equal(b.get('Sheet1!A1').type, 'error');
});

test('зависимости включают невыбранные ветки IF', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '=IF(TRUE,1,A1)'));
  assert.equal(b.display('Sheet1!A1'), '#CYCLE!');
});

test('IFERROR не скрывает цикл', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '=IFERROR(A1,5)'));
  assert.equal(b.display('Sheet1!A1'), '#CYCLE!');
});

test('цепочка из трёх ячеек — все участники #CYCLE!', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '=B1'),
    set('Sheet1', 'B1', '=C1'),
    set('Sheet1', 'C1', '=A1'),
  ]);
  assert.equal(b.display('Sheet1!A1'), '#CYCLE!');
  assert.equal(b.display('Sheet1!B1'), '#CYCLE!');
  assert.equal(b.display('Sheet1!C1'), '#CYCLE!');
});

test('цикл через диапазон и через имя', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '=SUM(A1:B1)'),
    { op: 'defineName', name: 'X', ref: 'Sheet1!D1' },
    set('Sheet1', 'D1', '=X'),
  ]);
  assert.equal(b.display('Sheet1!A1'), '#CYCLE!');
  assert.equal(b.display('Sheet1!D1'), '#CYCLE!');
});

test('невыбранная ветка через именованную ячейку тоже образует цикл', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '=IF(FALSE,B1,1)'),
    set('Sheet1', 'B1', '=A1'),
  ]);
  assert.equal(b.display('Sheet1!A1'), '#CYCLE!');
  assert.equal(b.display('Sheet1!B1'), '#CYCLE!');
});

test('ячейка вне цикла, ссылающаяся на участника, вычисляется обычным образом', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '=B1'),
    set('Sheet1', 'B1', '=A1'),
    set('Sheet1', 'C1', '=A1+1'),
    set('Sheet1', 'D1', '=IFERROR(A1,7)'),
  ]);
  assert.equal(b.display('Sheet1!C1'), '#CYCLE!');
  assert.equal(b.display('Sheet1!D1'), '7');
});

test('цикл разорвали — значения возвращаются', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '=B1+1'),
    set('Sheet1', 'B1', '=A1'),
  ]);
  assert.equal(b.display('Sheet1!A1'), '#CYCLE!');
  b.apply(set('Sheet1', 'B1', '5'));
  assert.equal(b.display('Sheet1!A1'), '6');
});

test('onEvaluate: сигнатура (sheet, addr) и не более одного вычисления на формулу', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply(set('Sheet1', 'A1', '=1+1'));
  assert.equal(b.display('Sheet1!A1'), '2');
  assert.equal(b.display('Sheet1!A1'), '2');
  assert.deepEqual(calls, [['Sheet1', 'A1']]);
});

test('onEvaluate не вызывается для участников цикла', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply([
    set('Sheet1', 'A1', '=B1'),
    set('Sheet1', 'B1', '=A1'),
  ]);
  assert.equal(b.display('Sheet1!A1'), '#CYCLE!');
  assert.equal(b.display('Sheet1!B1'), '#CYCLE!');
  assert.equal(countOf(calls, 'Sheet1!A1'), 0);
  assert.equal(countOf(calls, 'Sheet1!B1'), 0);
});

test('пачка операций вычисляет каждую формулу не больше одного раза', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '=A1*2')]);
  b.display('Sheet1!A2');
  calls.length = 0;
  b.apply([set('Sheet1', 'A1', '2'), set('Sheet1', 'A1', '3'), set('Sheet1', 'A1', '4')]);
  assert.equal(b.display('Sheet1!A2'), '8');
  assert.equal(countOf(calls, 'Sheet1!A2'), 1);
});

test('пачка дважды задаёт одну формулу — вычисление один раз, побеждает последняя', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply([set('Sheet1', 'A1', '4'), set('Sheet1', 'A2', '=A1+1')]);
  b.display('Sheet1!A2');
  calls.length = 0;
  b.apply([set('Sheet1', 'A2', '=A1+10'), set('Sheet1', 'A2', '=A1*2')]);
  assert.equal(b.display('Sheet1!A2'), '8');
  assert.equal(b.get('Sheet1!A2').input, '=A1*2');
  assert.equal(countOf(calls, 'Sheet1!A2'), 1);
});

test('несвязанная правка не вычисляет формулу', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply([set('Sheet1', 'A1', '=B1+1'), set('Sheet1', 'B1', '2')]);
  b.display('Sheet1!A1');
  calls.length = 0;
  b.apply(set('Sheet1', 'C1', '9'));
  assert.equal(b.display('Sheet1!A1'), '3');
  assert.equal(countOf(calls, 'Sheet1!A1'), 0);
});

test('изменение зависимости пересчитывает; прежний результат промежуточной формулы останавливает цепь', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply([
    set('Sheet1', 'A1', '1'),
    set('Sheet1', 'B1', '=IF(A1>0,1,0)'),
    set('Sheet1', 'C1', '=B1+1'),
  ]);
  b.display('Sheet1!B1');
  b.display('Sheet1!C1');
  calls.length = 0;
  b.apply(set('Sheet1', 'A1', '2'));
  assert.equal(b.display('Sheet1!B1'), '1');
  assert.equal(b.display('Sheet1!C1'), '2');
  assert.equal(countOf(calls, 'Sheet1!B1'), 1);
  assert.equal(countOf(calls, 'Sheet1!C1'), 0);
});

test('изменение зависимости пересчитывает цепочку формул', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply([
    set('Sheet1', 'A1', '1'),
    set('Sheet1', 'B1', '=A1+1'),
    set('Sheet1', 'C1', '=B1*2'),
    set('Sheet1', 'D1', '=C1+1'),
  ]);
  b.display('Sheet1!D1');
  calls.length = 0;
  b.apply(set('Sheet1', 'A1', '2'));
  assert.equal(b.display('Sheet1!D1'), '7');
  assert.equal(countOf(calls, 'Sheet1!B1'), 1);
  assert.equal(countOf(calls, 'Sheet1!C1'), 1);
  assert.equal(countOf(calls, 'Sheet1!D1'), 1);
});

test('промежуточные изменения пачки сравнили до и после: итог тот же — пересчёта нет', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '=A1+1')]);
  b.display('Sheet1!B1');
  calls.length = 0;
  b.apply([set('Sheet1', 'A1', '2'), set('Sheet1', 'A1', '1')]);
  assert.equal(b.display('Sheet1!B1'), '2');
  assert.equal(countOf(calls, 'Sheet1!B1'), 0);
});

test('изменение текста формулы вычисляет даже при прежнем значении', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply(set('Sheet1', 'A1', '=1+1'));
  b.display('Sheet1!A1');
  calls.length = 0;
  b.apply(set('Sheet1', 'A1', '=2+0'));
  assert.equal(b.display('Sheet1!A1'), '2');
  assert.equal(countOf(calls, 'Sheet1!A1'), 1);
});

test('структурная правка, превратившая ссылку в #REF!, вычисляет формулу', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply([set('Sheet1', 'B2', '5'), set('Sheet1', 'A1', '=B2+1')]);
  b.display('Sheet1!A1');
  calls.length = 0;
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 });
  assert.equal(b.display('Sheet1!A1'), '#REF!');
  assert.equal(countOf(calls, 'Sheet1!A1'), 1);
});

test('структурная правка, изменившая размер диапазона, вычисляет даже при том же значении', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply([
    set('Sheet1', 'B1', '0'), set('Sheet1', 'B2', '0'), set('Sheet1', 'B3', '5'),
    set('Sheet1', 'A1', '=SUM(B1:B3)'),
  ]);
  assert.equal(b.display('Sheet1!A1'), '5');
  calls.length = 0;
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 });
  assert.equal(b.display('Sheet1!A1'), '5');
  assert.equal(b.get('Sheet1!A1').input, '=SUM(B1:B2)');
  assert.equal(countOf(calls, 'Sheet1!A1'), 1);
});

test('сам по себе сдвиг ссылок при вставке не требует вычисления', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply([set('Sheet1', 'B2', '5'), set('Sheet1', 'A1', '=B2+1')]);
  b.display('Sheet1!A1');
  calls.length = 0;
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  assert.equal(b.display('Sheet1!A2'), '6');
  assert.equal(b.get('Sheet1!A2').input, '=B3+1');
  assert.equal(countOf(calls, 'Sheet1!A2'), 0);
  assert.equal(countOf(calls, 'Sheet1!A1'), 0);
});

test('переименование листа не требует вычисления', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply([
    { op: 'addSheet', name: 'Old' },
    set('Old', 'A1', '5'),
    set('Sheet1', 'B1', '=Old!A1'),
  ]);
  b.display('Sheet1!B1');
  calls.length = 0;
  b.apply({ op: 'renameSheet', sheet: 'Old', name: 'New' });
  assert.equal(b.display('Sheet1!B1'), '5');
  assert.equal(b.get('Sheet1!B1').input, '=New!A1');
  assert.equal(countOf(calls, 'Sheet1!B1'), 0);
});

test('изменение используемого имени вычисляет формулу', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply([
    set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '1'),
    { op: 'defineName', name: 'X', ref: 'Sheet1!A1' },
    set('Sheet1', 'B1', '=X'),
  ]);
  b.display('Sheet1!B1');
  calls.length = 0;
  b.apply({ op: 'defineName', name: 'X', ref: 'Sheet1!A2' });
  assert.equal(b.display('Sheet1!B1'), '1');
  assert.equal(countOf(calls, 'Sheet1!B1'), 1);
});

test('пропажа используемого имени вычисляет формулу', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply([
    set('Sheet1', 'A1', '1'),
    { op: 'defineName', name: 'X', ref: 'Sheet1!A1' },
    set('Sheet1', 'B1', '=X'),
  ]);
  b.display('Sheet1!B1');
  calls.length = 0;
  b.apply({ op: 'removeName', name: 'X' });
  assert.equal(b.display('Sheet1!B1'), '#NAME?');
  assert.equal(countOf(calls, 'Sheet1!B1'), 1);
});

test('появление листа, на который ссылались, вычисляет формулу', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply(set('Sheet1', 'A1', '=Новый!B1'));
  assert.equal(b.display('Sheet1!A1'), '#REF!');
  calls.length = 0;
  b.apply({ op: 'addSheet', name: 'Новый' });
  assert.equal(b.display('Sheet1!A1'), '0');
  assert.equal(countOf(calls, 'Sheet1!A1'), 1);
});

test('выход из цикла вычисляет формулу', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply([set('Sheet1', 'A1', '=B1'), set('Sheet1', 'B1', '=A1')]);
  assert.equal(b.display('Sheet1!A1'), '#CYCLE!');
  calls.length = 0;
  b.apply(set('Sheet1', 'B1', '5'));
  assert.equal(b.display('Sheet1!A1'), '5');
  assert.equal(countOf(calls, 'Sheet1!A1'), 1);
});

test('ссылка на ячейку, затронутую copy, вычисляет формулу даже при том же значении', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'C1', '1'), set('Sheet1', 'B1', '=A1+1')]);
  b.display('Sheet1!B1');
  calls.length = 0;
  b.apply({ op: 'copy', from: 'Sheet1!C1', to: 'Sheet1!A1' });
  assert.equal(b.display('Sheet1!B1'), '2');
  assert.equal(countOf(calls, 'Sheet1!B1'), 1);
});

test('ссылка на ячейку, затронутую move, вычисляет формулу', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '=A1+1')]);
  b.display('Sheet1!B1');
  calls.length = 0;
  b.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!C1' });
  assert.equal(b.get('Sheet1!B1').input, '=C1+1');
  assert.equal(b.display('Sheet1!B1'), '2');
  assert.equal(countOf(calls, 'Sheet1!B1'), 1);
});

test('undo и redo вычисляют затронутую формулу не больше одного раза', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '=A1*2')]);
  b.display('Sheet1!B1');
  b.apply(set('Sheet1', 'A1', '5'));
  b.display('Sheet1!B1');
  calls.length = 0;
  b.undo();
  assert.equal(b.display('Sheet1!B1'), '2');
  assert.equal(countOf(calls, 'Sheet1!B1'), 1);
  calls.length = 0;
  b.redo();
  assert.equal(b.display('Sheet1!B1'), '10');
  assert.equal(countOf(calls, 'Sheet1!B1'), 1);
});

test('redo возвращает текст формулы и вычисляет его', () => {
  const calls = [];
  const b = createBook({ onEvaluate: (sheet, addr) => calls.push([sheet, addr]) });
  b.apply(set('Sheet1', 'A1', '=1+1'));
  b.display('Sheet1!A1');
  b.undo();
  calls.length = 0;
  b.redo();
  assert.equal(b.display('Sheet1!A1'), '2');
  assert.equal(countOf(calls, 'Sheet1!A1'), 1);
});
