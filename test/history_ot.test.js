import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';

const set = (at, input, sheet = 'Sheet1') => ({ op: 'set', at: `${sheet}!${at}`, input });

function snapshotBook(b) {
  return {
    sheets: b.sheets(),
    names: b.names(),
    cells: Object.fromEntries(b.sheets().map((s) => [s, b.cells(s)])),
  };
}

test('жалоба 3 и раздел 5: полная отмена и повтор до начала книги по всем операциям', () => {
  const b = createBook();
  const states = [snapshotBook(b)];

  const steps = [
    [set('A1', '10'), set('A2', '20'), set('A3', '=SUM(A1:A2)'), { op: 'defineName', name: 'TOTAL', ref: 'Sheet1!A3' }],
    [{ op: 'addSheet', name: 'Extra', index: 0 }, set('B1', '=TOTAL*2', 'Extra')],
    [{ op: 'insertRows', sheet: 'Sheet1', at: 2, count: 1 }, set('A2', '5')],
    [{ op: 'deleteRows', sheet: 'Sheet1', at: 1, count: 1 }], // удаляет A1 и сжимает SUM!
    [{ op: 'insertCols', sheet: 'Sheet1', at: 'A', count: 1 }],
    [{ op: 'deleteCols', sheet: 'Sheet1', at: 'A', count: 1 }],
    [{ op: 'copy', from: 'Sheet1!A1:A3', to: 'Sheet1!C1' }],
    [{ op: 'move', from: 'Sheet1!A1:A3', to: 'Extra!A1' }],
    [{ op: 'renameSheet', sheet: 'Extra', name: 'Мой лист' }],
    [{ op: 'removeSheet', sheet: 'Мой лист' }],
    [{ op: 'removeName', name: 'TOTAL' }],
  ];

  for (const batch of steps) {
    b.apply(batch);
    states.push(snapshotBook(b));
  }

  assert.equal(b.rev, steps.length);

  // Откатываем все шаги до самого начала и сравниваем состояние на каждом шаге
  for (let i = steps.length - 1; i >= 0; i--) {
    const res = b.undo();
    assert.equal(res.rev, b.rev);
    assert.deepEqual(snapshotBook(b), states[i]);
  }
  assert.throws(() => b.undo(), { code: 'NOTHING_TO_UNDO' });

  // Повторяем все шаги вперёд и сравниваем состояние на каждом шаге
  for (let i = 1; i <= steps.length; i++) {
    const res = b.redo();
    assert.equal(res.rev, b.rev);
    assert.deepEqual(snapshotBook(b), states[i]);
  }
  assert.throws(() => b.redo(), { code: 'NOTHING_TO_REDO' });

  // Новый apply очищает redo
  b.undo();
  b.apply(set('A1', '777'));
  assert.throws(() => b.redo(), { code: 'NOTHING_TO_REDO' });
});

test('undo чистого сдвига не вызывает лишних вычислений', () => {
  const evals = [];
  const b = createBook({ onEvaluate: (s, a) => evals.push(`${s}!${a}`) });
  b.apply([set('A1', '3'), set('A2', '=A1*2')]);
  evals.length = 0;

  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 2 });
  assert.deepEqual(evals, []);

  b.undo();
  assert.deepEqual(evals, []);
  assert.equal(b.display('Sheet1!A2'), '6');
});

test('жалоба 5 и раздел 6: правки с устаревшей ревизии (insertRows, формула, rename, move)', () => {
  const b = createBook();
  b.apply([
    set('A1', '10'),
    set('A2', '20'),
    set('B1', '=A1+A2'),
  ]);
  const r1 = b.rev;

  // Пользователь 1 вставил 2 строки перед строкой 1
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 2 });

  // Пользователь 2 видел ревизию r1 и меняет A2 на формулу =A1*5
  const res = b.apply(set('A2', '=A1*5'), { base: r1 });
  assert.deepEqual(res.ops, [{ op: 'set', at: 'Sheet1!A4', input: '=A3*5' }]);
  assert.equal(b.display('Sheet1!A4'), '50');
  assert.equal(b.display('Sheet1!B3'), '60');

  // Пользователь 1 переименовал лист и перенёс A3 на другой лист
  const rBeforeMove = b.rev;
  b.apply([
    { op: 'addSheet', name: 'Sheet2' },
    { op: 'renameSheet', sheet: 'Sheet1', name: 'Data' },
    { op: 'move', from: 'Data!A3', to: 'Sheet2!C3' },
  ]);

  // Пользователь 2 видел rBeforeMove: ставит в Sheet1!A3 формулу =A4+1
  // A3 переехала в Sheet2!C3, а A4 осталась на Data (и ссылалась на A3 -> Sheet2!C3),
  // поэтому формула стала =Data!A4+1 и образовала цикл Sheet2!C3 <-> Data!A4!
  const res2 = b.apply(set('A3', '=A4+1'), { base: rBeforeMove });
  assert.deepEqual(res2.ops, [{ op: 'set', at: 'Sheet2!C3', input: '=Data!A4+1' }]);
  assert.equal(b.display('Sheet2!C3'), '#CYCLE!');
  assert.equal(b.display('Data!A4'), '#CYCLE!');

  // А если поставить в A3 формулу =B1+1 (B1 пустая на Data -> 0+1 = 1), цикл разрывается!
  const res3 = b.apply(set('A3', '=B1+1'), { base: rBeforeMove });
  assert.deepEqual(res3.ops, [{ op: 'set', at: 'Sheet2!C3', input: '=Data!B1+1' }]);
  assert.equal(b.display('Sheet2!C3'), '1');
  assert.equal(b.display('Data!A4'), '5');
});

test('раздел 6: BAD_BASE, STALE_BASE, CONFLICT и #REF! внутри формулы без конфликта', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Sheet2' },
    set('A1', '1'),
    set('A2', '2'),
    set('A3', '3'),
  ]);
  const r1 = b.rev;

  // BAD_BASE
  assert.throws(() => b.apply(set('A1', '5'), { base: -1 }), { code: 'BAD_BASE' });
  assert.throws(() => b.apply(set('A1', '5'), { base: 99 }), { code: 'BAD_BASE' });
  assert.throws(() => b.apply(set('A1', '5'), { base: 0.5 }), { code: 'BAD_BASE' });
  assert.throws(() => b.apply(set('A1', '5'), { base: '0' }), { code: 'BAD_BASE' });

  // Удаляем строку 2 и лист Sheet2
  b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 1 });
  b.apply({ op: 'removeSheet', sheet: 'Sheet2' });

  // STALE_BASE для пачки > 1 со структурной операцией
  assert.throws(
    () => b.apply([set('A1', '9'), { op: 'insertRows', sheet: 'Sheet1', at: 1 }], { base: r1 }),
    { code: 'STALE_BASE' },
  );

  // Одиночная структурная операция с base < rev разрешена
  const singleRes = b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 3, count: 1 }, { base: r1 });
  assert.deepEqual(singleRes.ops, [{ op: 'insertRows', sheet: 'Sheet1', at: 2, count: 1 }]);

  // CONFLICT когда целевая ячейка удалена
  assert.throws(() => b.apply(set('A2', '99'), { base: r1 }), { code: 'CONFLICT' });
  // CONFLICT когда целевой лист удалён
  assert.throws(() => b.apply(set('A1', '99', 'Sheet2'), { base: r1 }), { code: 'CONFLICT' });

  // Пропавшая ссылка внутри формулы input — НЕ конфликт, а #REF! в тексте!
  const okRef = b.apply(set('A1', '=Sheet2!A1+A2+10'), { base: r1 });
  assert.deepEqual(okRef.ops, [{ op: 'set', at: 'Sheet1!A1', input: '=#REF!+#REF!+10' }]);
  assert.equal(b.display('Sheet1!A1'), '#REF!');
});

test('раздел 6: deleteRows/insertRows OT (рост/сжатие count, move не двигает строки) и OT через undo/redo', () => {
  const b = createBook();
  b.apply([set('A1', '1'), set('A5', '5')]);
  const r1 = b.rev;

  // Вставка внутрь диапазона строк 2..4 (перед 3) + перенос ячеек
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 3, count: 2 });
  b.apply({ op: 'move', from: 'Sheet1!A1', to: 'Sheet1!B2' });

  // deleteRows(2, count=3) (строки 2..4) с base=r1: count должен вырасти до 5, move не влияет!
  const delRes = b.apply({ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 3 }, { base: r1 });
  assert.deepEqual(delRes.ops, [{ op: 'deleteRows', sheet: 'Sheet1', at: 2, count: 5 }]);

  // OT через undo и redo:
  const b2 = createBook();
  b2.apply({ op: 'addSheet', name: 'Tmp' });
  const rWithTmp = b2.rev;
  b2.undo(); // обратная к addSheet — removeSheet('Tmp')!
  // Правка на Tmp с base=rWithTmp -> CONFLICT!
  assert.throws(() => b2.apply(set('A1', '1', 'Tmp'), { base: rWithTmp }), { code: 'CONFLICT' });

  // Undo insertRows -> deleteRows, redo -> insertRows
  const b3 = createBook();
  b3.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 2 });
  const rAfterIns = b3.rev;
  b3.undo(); // удаляет строки 1..2 -> строка 3 становится строкой 1
  const rAfterUndo = b3.rev;
  // С base=rAfterIns правка A3 -> попадает в A1!
  const resUndo = b3.apply(set('A3', '11'), { base: rAfterIns });
  assert.deepEqual(resUndo.ops, [{ op: 'set', at: 'Sheet1!A1', input: '11' }]);
  // С base=rAfterIns правка A1 (была во вставленной строке, которую undo удалил) -> CONFLICT!
  assert.throws(() => b3.apply(set('A1', '22'), { base: rAfterIns }), { code: 'CONFLICT' });

  // Проверка redo в OT
  const b4 = createBook();
  b4.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 3 });
  b4.undo();
  const rBeforeRedo = b4.rev;
  b4.redo(); // снова вставил 3 строки
  const resRedo = b4.apply(set('A1', '7'), { base: rBeforeRedo });
  assert.deepEqual(resRedo.ops, [{ op: 'set', at: 'Sheet1!A4', input: '7' }]);
});

test('undo renameSheet восстанавливает ссылку на ранее отсутствовавший лист без подмены', () => {
  const b = createBook();
  b.apply([
    { op: 'addSheet', name: 'Other' },
    set('A1', '42', 'Other'),
    set('B1', '=Ghost!A1'),
    set('B2', '=Other!A1'),
  ]);
  assert.equal(b.display('Sheet1!B1'), '#REF!');
  assert.equal(b.display('Sheet1!B2'), '42');

  b.apply({ op: 'renameSheet', sheet: 'Other', name: 'Ghost' });
  assert.equal(b.get('Sheet1!B1').input, '=Ghost!A1');
  assert.equal(b.display('Sheet1!B1'), '42');
  assert.equal(b.get('Sheet1!B2').input, '=Ghost!A1');
  assert.equal(b.display('Sheet1!B2'), '42');

  b.undo();
  assert.equal(b.get('Sheet1!B1').input, '=Ghost!A1');
  assert.equal(b.display('Sheet1!B1'), '#REF!');
  assert.equal(b.get('Sheet1!B2').input, '=Other!A1');
  assert.equal(b.display('Sheet1!B2'), '42');
});
