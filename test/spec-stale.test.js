import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';
import { set } from './spec-helpers.js';

const code = (expected) => (e) => e.code === expected;

test('base: по умолчанию текущая ревизия; не целое, меньше 0 или больше rev — BAD_BASE', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'), { base: 0 });
  assert.equal(b.rev, 1);
  b.apply(set('Sheet1', 'A1', '2'));
  assert.equal(b.rev, 2);
  assert.equal(b.get('Sheet1!A1').value, '2');
  for (const base of [-1, 3, 1.5, '1', null, true]) {
    assert.throws(() => b.apply(set('Sheet1', 'A1', '9'), { base }), code('BAD_BASE'), String(base));
  }
  assert.equal(b.rev, 2);
  assert.equal(b.get('Sheet1!A1').value, '2');
  b.apply(set('Sheet1', 'A1', '3'), { base: 2 });
  assert.equal(b.rev, 3);
  assert.equal(b.get('Sheet1!A1').value, '3');
});

test('устаревший set: адрес и формула переписываются через вставку строк', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'B2', '2'), set('Sheet1', 'A1', '1')]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  const r = b.apply({ op: 'set', at: 'Sheet1!A2', input: '=B2*2' }, { base: 1 });
  assert.equal(r.rev, 3);
  assert.deepEqual(r.ops, [{ op: 'set', at: 'Sheet1!A3', input: '=B3*2' }]);
  assert.equal(b.display('Sheet1!A3'), '4');
});

test('устаревший set: формула переписывается через вставку столбцов', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'B1', '5'));
  b.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'A', count: 1 });
  const r = b.apply(set('Sheet1', 'A1', '=B1'), { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'set', at: 'Sheet1!B1', input: '=C1' }]);
  assert.equal(b.display('Sheet1!B1'), '5');
});

test('устаревший set в удалённую строку — CONFLICT, книга не меняется', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A2', '7'));
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 });
  assert.throws(
    () => b.apply(set('Sheet1', 'A2', '9'), { base: 1 }),
    code('CONFLICT'),
  );
  assert.equal(b.rev, 2);
  assert.equal(b.get('Sheet1!A2').type, 'empty');
});

test('устаревшая формула со ссылкой на удалённую ячейку получает #REF! в тексте, не конфликт', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'B3', '5'));
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 3, count: 1 });
  const r = b.apply(set('Sheet1', 'A1', '=B3+1'), { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'set', at: 'Sheet1!A1', input: '=#REF!+1' }]);
  assert.equal(b.get('Sheet1!A1').input, '=#REF!+1');
  assert.equal(b.display('Sheet1!A1'), '#REF!');
});

test('устаревший set: имя листа в адресе и формуле следует за переименованием', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'B2', '2'));
  b.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'Main' });
  const r = b.apply(set('Sheet1', 'A2', '=Sheet1!B2+1'), { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'set', at: 'Main!A2', input: '=Main!B2+1' }]);
  assert.equal(b.display('Main!A2'), '3');
});

test('устаревшая правка удалённого листа — CONFLICT', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Second' },
    set('Sheet1', 'A1', '1'),
    set('Second', 'A1', '2'),
  ]);
  b.apply({ op: 'removeSheet', sheet: 'Sheet1' });
  assert.throws(() => b.apply(set('Sheet1', 'A1', '9'), { base: 1 }), code('CONFLICT'));
  assert.throws(() => b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1 }, { base: 1 }), code('CONFLICT'));
  assert.equal(b.rev, 2);
  assert.deepEqual(b.sheets(), ['Second']);
});

test('устаревшая формула со ссылкой на удалённый лист получает #REF! в тексте, не конфликт', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Second' },
    set('Second', 'B1', '5'),
  ]);
  b.apply({ op: 'removeSheet', sheet: 'Second' });
  const r = b.apply(set('Sheet1', 'A1', '=Second!B1+1'), { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'set', at: 'Sheet1!A1', input: '=#REF!+1' }]);
  assert.equal(b.display('Sheet1!A1'), '#REF!');
});

test('устаревший set: адрес следует за move', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '2')]);
  b.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!C1' });
  const r = b.apply(set('Sheet1', 'A1', '=B1'), { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'set', at: 'Sheet1!C1', input: '=B1' }]);
  assert.equal(b.display('Sheet1!C1'), '2');
});

test('устаревший set в ячейку, затёртую move, — CONFLICT', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '1')]);
  b.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!C1' });
  assert.throws(
    () => b.apply(set('Sheet1', 'C1', '7'), { base: 1 }),
    code('CONFLICT'),
  );
  assert.equal(b.rev, 2);
  assert.equal(b.get('Sheet1!C1').value, '1');
});

test('устаревшая формула со ссылкой в прямоугольник назначения move получает #REF! в тексте', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '1')]);
  b.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!C1' });
  const r = b.apply(set('Sheet1', 'B1', '=C1'), { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'set', at: 'Sheet1!B1', input: '=#REF!' }]);
  assert.equal(b.display('Sheet1!B1'), '#REF!');
});

test('устаревший insertRows: место сдвигается вставкой, удалённая строка — CONFLICT', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 2, count: 1 });
  const r = b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 3, count: 1 }, { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'insertRows', sheet: 'Sheet1', at: 4, count: 1 }]);

  const c = createBook();
  c.apply(set('Sheet1', 'A1', '1'));
  c.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 });
  assert.throws(
    () => c.apply({ op: 'insertRows', sheet: 'Sheet1', at: 2, count: 1 }, { base: 1 }),
    code('CONFLICT'),
  );
});

test('устаревший deleteRows: count растёт и сжимается вместе с диапазоном, исчезновение — CONFLICT', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 3, count: 1 });
  const grown = b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 2 }, { base: 1 });
  assert.deepEqual(grown.ops, [{ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 3 }]);

  const c = createBook();
  c.apply(set('Sheet1', 'A1', '1'));
  c.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 3, count: 1 });
  const shrunk = c.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 3 }, { base: 1 });
  assert.deepEqual(shrunk.ops, [{ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 2 }]);

  const d = createBook();
  d.apply(set('Sheet1', 'A1', '1'));
  d.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 10 });
  assert.throws(
    () => d.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 2 }, { base: 1 }),
    code('CONFLICT'),
  );
});

test('устаревшие столбцы: место insertCols сдвигается, удалённый столбец — CONFLICT', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  b.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'C', count: 1 });
  const r = b.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'C', count: 1 }, { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'insertCols', sheet: 'Sheet1', at: 'D', count: 1 }]);

  const c = createBook();
  c.apply(set('Sheet1', 'A1', '1'));
  c.apply({ op: 'deleteCols', sheet: 'Sheet1', at: 'B', count: 1 });
  const r2 = c.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'C', count: 1 }, { base: 1 });
  assert.deepEqual(r2.ops, [{ op: 'insertCols', sheet: 'Sheet1', at: 'B', count: 1 }]);

  const d = createBook();
  d.apply(set('Sheet1', 'A1', '1'));
  d.apply({ op: 'deleteCols', sheet: 'Sheet1', at: 'B', count: 1 });
  assert.throws(
    () => d.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'B', count: 1 }, { base: 1 }),
    code('CONFLICT'),
  );
});

test('move не двигает целые строки и столбцы в устаревших insert…', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  b.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!B1' });
  const r = b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 }, { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 }]);

  const c = createBook();
  c.apply(set('Sheet1', 'A1', '1'));
  c.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!B1' });
  const r2 = c.apply({ op: 'insertCols', sheet: 'Sheet1', at: 'A', count: 1 }, { base: 1 });
  assert.deepEqual(r2.ops, [{ op: 'insertCols', sheet: 'Sheet1', at: 'A', count: 1 }]);
});

test('устаревшие copy и move: from и to переписываются как ссылки', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '2')]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 2 });
  const r = b.apply({ op: 'copy', from: 'Sheet1!A1:A2', to: 'Sheet1!C1' }, { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'copy', from: 'Sheet1!A3:A4', to: 'Sheet1!C3' }]);
  assert.equal(b.get('Sheet1!C3').value, '1');
  assert.equal(b.get('Sheet1!C4').value, '2');

  const c = createBook();
  c.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'A2', '2')]);
  c.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  const r2 = c.apply({ op: 'move', from: 'Sheet1!A1:A2', to: 'Sheet1!D1' }, { base: 1 });
  assert.deepEqual(r2.ops, [{ op: 'move', from: 'Sheet1!A2:A3', to: 'Sheet1!D2' }]);
  assert.equal(c.get('Sheet1!D2').value, '1');
  assert.equal(c.get('Sheet1!D3').value, '2');
});

test('устаревший copy из удалённой ячейки — CONFLICT', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A2', '5'));
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 });
  assert.throws(
    () => b.apply({ op: 'copy', from: 'Sheet1!A2', to: 'Sheet1!B2' }, { base: 1 }),
    code('CONFLICT'),
  );
});

test('устаревший defineName: ref переписывается, сжимается, исчезновение — CONFLICT', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  const r = b.apply({ op: 'defineName', name: 'R', ref: 'Sheet1!A1:B2' }, { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'defineName', name: 'R', ref: 'Sheet1!A2:B3' }]);
  assert.deepEqual(b.names(), [{ name: 'R', ref: 'Sheet1!$A$2:$B$3' }]);

  const c = createBook();
  c.apply(set('Sheet1', 'A1', '1'));
  c.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 });
  c.apply({ op: 'defineName', name: 'R', ref: 'Sheet1!A1:B2' }, { base: 1 });
  assert.deepEqual(c.names(), [{ name: 'R', ref: 'Sheet1!$A$1:$B$1' }]);

  const d = createBook();
  d.apply(set('Sheet1', 'A1', '1'));
  d.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 2 });
  assert.throws(
    () => d.apply({ op: 'defineName', name: 'R', ref: 'Sheet1!A1:B2' }, { base: 1 }),
    code('CONFLICT'),
  );
});

test('устаревшие операции со sheet следуют за переименованием', () => {
  const b = createBook();
  b.apply({ op: 'addSheet', name: 'Other' });
  b.apply({ op: 'renameSheet', sheet: 'Other', name: 'Renamed' });
  const r = b.apply({ op: 'insertRows', sheet: 'Other', at: 1, count: 1 }, { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'insertRows', sheet: 'Renamed', at: 1, count: 1 }]);

  const c = createBook();
  c.apply({ op: 'addSheet', name: 'Other' });
  c.apply({ op: 'renameSheet', sheet: 'Other', name: 'Renamed' });
  const r2 = c.apply({ op: 'removeSheet', sheet: 'Other' }, { base: 1 });
  assert.deepEqual(r2.ops, [{ op: 'removeSheet', sheet: 'Renamed' }]);
  assert.deepEqual(c.sheets(), ['Sheet1']);

  const d = createBook();
  d.apply({ op: 'addSheet', name: 'Other' });
  d.apply({ op: 'renameSheet', sheet: 'Other', name: 'Renamed' });
  const r3 = d.apply({ op: 'renameSheet', sheet: 'Other', name: 'Final' }, { base: 1 });
  assert.deepEqual(r3.ops, [{ op: 'renameSheet', sheet: 'Renamed', name: 'Final' }]);
  assert.deepEqual(d.sheets(), ['Sheet1', 'Final']);
});

test('устаревшая правка через несколько ревизий и операций внутри ревизии', () => {
  const b = createBook();
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  b.apply([
    { op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 },
    { op: 'insertCols', sheet: 'Sheet1', at: 'A', count: 1 },
  ]);
  assert.equal(b.rev, 2);
  const r = b.apply(set('Sheet1', 'A1', '=B1'), { base: 0 });
  assert.deepEqual(r.ops, [{ op: 'set', at: 'Sheet1!B3', input: '=C3' }]);
});

test('устаревшая правка через отмену: обратные действия применяются в обратном порядке', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'B1', '2'), set('Sheet1', 'A1', '1')]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  b.undo();
  const r = b.apply(set('Sheet1', 'A2', '=B2+1'), { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'set', at: 'Sheet1!A2', input: '=B2+1' }]);
  assert.equal(b.display('Sheet1!A2'), '1');
});

test('устаревшая правка через отмену move', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '1'), set('Sheet1', 'B1', '2')]);
  b.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!C1' });
  b.undo();
  const r = b.apply(set('Sheet1', 'A1', '=B1'), { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'set', at: 'Sheet1!A1', input: '=B1' }]);
  assert.equal(b.display('Sheet1!A1'), '2');
});

test('устаревшая правка через отмену renameSheet', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Old' },
    set('Old', 'A1', '5'),
  ]);
  b.apply({ op: 'renameSheet', sheet: 'Old', name: 'New' });
  b.undo();
  const r = b.apply(set('Old', 'B1', '=Old!A1+1'), { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'set', at: 'Old!B1', input: '=Old!A1+1' }]);
  assert.equal(b.display('Old!B1'), '6');
});

test('устаревшая правка через повтор: повтор проводит через исходные операции', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'B1', '2'), set('Sheet1', 'A1', '1')]);
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  b.undo();
  b.redo();
  const r = b.apply(set('Sheet1', 'A1', '=B1'), { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'set', at: 'Sheet1!A2', input: '=B2' }]);
  assert.equal(b.display('Sheet1!A2'), '2');
});

test('правки содержимого не конфликтуют: побеждает последняя', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  b.apply(set('Sheet1', 'A1', '5'));
  const r = b.apply(set('Sheet1', 'A1', '9'), { base: 1 });
  assert.equal(r.rev, 3);
  assert.deepEqual(r.ops, [{ op: 'set', at: 'Sheet1!A1', input: '9' }]);
  assert.equal(b.get('Sheet1!A1').value, '9');
});

test('STALE_BASE: пачка с >1 операцией и структурной операцией при base < rev', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  const cases = [
    [set('Sheet1', 'A1', '2'), { op: 'insertRows', sheet: 'Sheet1', at: 1 }],
    [set('Sheet1', 'A1', '2'), { op: 'deleteRows', sheet: 'Sheet1', at: 1 }],
    [set('Sheet1', 'A1', '2'), { op: 'insertCols', sheet: 'Sheet1', at: 'A' }],
    [set('Sheet1', 'A1', '2'), { op: 'deleteCols', sheet: 'Sheet1', at: 'A' }],
    [set('Sheet1', 'A1', '2'), { op: 'move', from: 'Sheet1!A1', to: 'Sheet1!B1' }],
    [set('Sheet1', 'A1', '2'), { op: 'addSheet', name: 'New' }],
    [set('Sheet1', 'A1', '2'), { op: 'renameSheet', sheet: 'Sheet1', name: 'Main' }],
    [set('Sheet1', 'A1', '2'), { op: 'removeSheet', sheet: 'Sheet1' }],
  ];
  for (const ops of cases) {
    assert.throws(() => b.apply(ops, { base: 0 }), code('STALE_BASE'));
  }
  assert.equal(b.rev, 1);
  assert.equal(b.get('Sheet1!A1').value, '1');
});

test('пачка без структурных операций с устаревшей base допускается', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  const r = b.apply([
    set('Sheet1', 'A2', '9'),
    { op: 'copy', from: 'Sheet1!A1', to: 'Sheet1!B2' },
  ], { base: 1 });
  assert.deepEqual(r.ops, [
    { op: 'set', at: 'Sheet1!A3', input: '9' },
    { op: 'copy', from: 'Sheet1!A2', to: 'Sheet1!B3' },
  ]);
  assert.equal(b.get('Sheet1!B3').value, '1');
});

test('одна структурная операция в массиве с base < rev допускается', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  const r = b.apply([{ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 }], { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'insertRows', sheet: 'Sheet1', at: 2, count: 1 }]);
});

test('структурная пачка с base = rev допускается', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  const r = b.apply([
    set('Sheet1', 'A2', '9'),
    { op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 },
  ], { base: 1 });
  assert.equal(r.rev, 2);
  assert.equal(b.display('Sheet1!A3'), '9');
});


test('отмена и повтор устаревшей правки возвращают ревизии и состояние', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'B2', '2'));
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 1 });
  const r = b.apply(set('Sheet1', 'A2', '=B2*3'), { base: 1 });
  assert.deepEqual(r.ops, [{ op: 'set', at: 'Sheet1!A3', input: '=B3*3' }]);
  assert.equal(b.display('Sheet1!A3'), '6');
  b.undo();
  assert.equal(b.get('Sheet1!A3').type, 'empty');
  assert.equal(b.get('Sheet1!B3').value, '2');
  b.redo();
  assert.equal(b.get('Sheet1!A3').input, '=B3*3');
  assert.equal(b.display('Sheet1!A3'), '6');
});

test('устаревший copy в удалённую ячейку назначения — CONFLICT', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '1'));
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 });
  assert.throws(
    () => b.apply({ op: 'copy', from: 'Sheet1!A1', to: 'Sheet1!B2' }, { base: 1 }),
    code('CONFLICT'),
  );
  assert.equal(b.rev, 2);
  assert.equal(b.get('Sheet1!A1').value, '1');
});
