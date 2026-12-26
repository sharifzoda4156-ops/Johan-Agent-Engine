import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';
import { toCsv } from '../src/csv.js';

const set = (at, input, sheet = 'Sheet1') => ({ op: 'set', at: `${sheet}!${at}`, input });

test('жалоба 1 и точная арифметика: 0.1+0.2, переполнение, SUM/AVERAGE с промежуточным > 10^18', () => {
  const b = createBook();
  b.apply([
    set('A1', '=0.1+0.2'),
    set('A2', '=900000000000000000'),
    set('A3', '=900000000000000000'),
    set('A4', '=-900000000000000000'),
    set('A5', '=SUM(A2:A4)'),
    set('A6', '=AVERAGE(A2:A3)'),
    set('A7', '=A2+A3'),
    set('A8', '=1/0'),
    set('A9', '="x"+1/0'),
    set('A10', '="5"+1'),
  ]);
  assert.equal(b.display('Sheet1!A1'), '0.3');
  assert.equal(b.display('Sheet1!A5'), '900000000000000000');
  assert.equal(b.display('Sheet1!A6'), '900000000000000000');
  assert.equal(b.display('Sheet1!A7'), '#NUM!');
  assert.equal(b.display('Sheet1!A8'), '#DIV/0!');
  assert.equal(b.display('Sheet1!A9'), '#DIV/0!');
  assert.equal(b.display('Sheet1!A10'), '#VALUE!');
});

test('функции docs/functions.md: SUM, MIN, MAX, AVERAGE, COUNT, AND, OR, NOT, ROUND, ABS, LEN, CONCAT, IF, IFERROR', () => {
  const b = createBook();
  b.apply([
    set('A1', '10'),
    set('A2', "'20"), // текст
    set('A3', 'TRUE'),
    set('A4', '=1/0'),
    set('A5', '-5'),
    set('B1', '=SUM(A1:A3)'),
    set('B2', '=SUM((A2))'), // ссылка в скобках -> как диапазон 1x1, текст пропускается
    set('B3', '=SUM("x")'), // не ссылка -> #VALUE!
    set('B4', '=SUM(TRUE)'), // не ссылка -> 1
    set('B5', '=MIN(A2:A3)'), // нет чисел -> 0
    set('B6', '=MAX(A5)'), // -5, не 0!
    set('B7', '=AVERAGE(A2:A3)'), // нет чисел -> #DIV/0!
    set('B8', '=COUNT(A1:A5, 7, TRUE, "8", 1/0)'), // числа: A1, A5, 7 -> 3; ошибки игнорируются
    set('B9', '=AND(A1:A3)'), // A1=10 (true), A2=text (skip), A3=TRUE -> TRUE
    set('B10', '=AND(A2)'), // только текст -> #VALUE!
    set('B11', '=OR(FALSE, 0, A1)'), // TRUE
    set('B12', '=OR(FALSE, 1/0)'), // все аргументы проверяются -> #DIV/0!
    set('B13', '=NOT(0)'), // TRUE
    set('B14', '=ROUND(-2.5, 0)'), // -3
    set('B15', '=ROUND(125, -1)'), // 130
    set('B16', '=ROUND(1, 13)'), // #NUM!
    set('B17', '=ABS(-4.2)'), // 4.2
    set('B18', '=LEN("a😀b")'), // 3 символа Unicode!
    set('B19', '=CONCAT(A1:A3, "!", A5)'), // "1020TRUE!-5"
    set('B20', '=IF(0, 1/0)'), // без 3-го арг -> FALSE, невыбранная ветка не вычисляется
    set('B21', '=IFERROR(1/0, 42)'), // 42
    set('B22', '=IFERROR(A1:A2, 99)'), // диапазон в скаляре -> #VALUE! -> 99
    set('B23', '=NOFUNC(1,2)'), // #NAME?
  ]);

  assert.equal(b.display('Sheet1!B1'), '10');
  assert.equal(b.display('Sheet1!B2'), '0');
  assert.equal(b.display('Sheet1!B3'), '#VALUE!');
  assert.equal(b.display('Sheet1!B4'), '1');
  assert.equal(b.display('Sheet1!B5'), '0');
  assert.equal(b.display('Sheet1!B6'), '-5');
  assert.equal(b.display('Sheet1!B7'), '#DIV/0!');
  assert.equal(b.display('Sheet1!B8'), '3');
  assert.equal(b.display('Sheet1!B9'), 'TRUE');
  assert.equal(b.display('Sheet1!B10'), '#VALUE!');
  assert.equal(b.display('Sheet1!B11'), 'TRUE');
  assert.equal(b.display('Sheet1!B12'), '#DIV/0!');
  assert.equal(b.display('Sheet1!B13'), 'TRUE');
  assert.equal(b.display('Sheet1!B14'), '-3');
  assert.equal(b.display('Sheet1!B15'), '130');
  assert.equal(b.display('Sheet1!B16'), '#NUM!');
  assert.equal(b.display('Sheet1!B17'), '4.2');
  assert.equal(b.display('Sheet1!B18'), '3');
  assert.equal(b.display('Sheet1!B19'), '1020TRUE!-5');
  assert.equal(b.display('Sheet1!B20'), 'FALSE');
  assert.equal(b.display('Sheet1!B21'), '42');
  assert.equal(b.display('Sheet1!B22'), '99');
  assert.equal(b.display('Sheet1!B23'), '#NAME?');
});

test('новые функции: SUMIF, MATCH, INDEX', () => {
  const b = createBook();
  b.apply([
    set('A1', '10'), set('B1', '100'),
    set('A2', "'10"), set('B2', '200'),
    set('A3', 'TRUE'), set('B3', '300'),
    // A4 пусто, B4=400
    set('B4', '400'),
    set('A5', '=1/0'), set('B5', '500'),
    set('A6', '0'), set('B6', '600'),
    set('A7', "'"), set('B7', '700'), // пустая строка ""

    set('D1', '=SUMIF(A1:A7, "=10", B1:B7)'), // только A1 (число 10) -> 100
    set('D2', '=SUMIF(A1:A7, "10", B1:B7)'), // без оператора -> текст "10" -> A2 -> 200
    set('D3', '=SUMIF(A1:A7, "<>10", B1:B7)'), // A2(текст), A3(bool), A6(0), A7("") (A4 пусто, A5 ошибка пропускаются!) -> 200+300+600+700 = 1800
    set('D4', '=SUMIF(A1:A7, "=", B1:B7)'), // пустой остаток -> пустой текст "" -> A7 -> 700
    set('D5', '=SUMIF(A1:A7, Z1, B1:B7)'), // пустое условие -> число 0 -> A6 -> 600
    set('D6', '=SUMIF(A1:A7, "=true", B1:B7)'), // A3 -> 300
    set('D7', '=SUMIF(A1:A3, ">0", B1:B2)'), // разный размер -> #VALUE!
    set('D8', '=SUMIF(123, ">0")'), // не диапазон -> #VALUE!

    set('E1', '=MATCH(0, A1:A7)'), // A6 (пустое A4 не равно 0!) -> 6
    set('E2', '=MATCH(Z1, A1:A7)'), // пустой x -> 0 -> 6
    set('E3', '=MATCH("10", A1:A7)'), // A2 -> 2
    set('E4', '=MATCH(TRUE, A1:A7)'), // A3 -> 3
    set('E5', '=MATCH(999, A1:A7)'), // #N/A
    set('E6', '=MATCH(10, A1:B2)'), // 2D -> #VALUE!

    set('F1', '=INDEX(A1:B7, 2, 2)'), // B2 = 200
    set('F2', '=INDEX(A1:B7, 4, 1)'), // A4 пусто -> на верхнем уровне 0
    set('F3', '=INDEX(A1:B7, 4, 1)&"x"'), // A4 пусто -> "" & "x" = "x"
    set('F4', '=INDEX(A1:B7, 0, 1)'), // #REF!
    set('F5', '=INDEX(A1:B7, 1.5, 1)'), // #REF!
    set('F6', '=INDEX(A1:B7, 8, 1)'), // #REF!
    set('F7', '=INDEX(A1:B7, "1", 1)'), // #VALUE!
  ]);

  assert.equal(b.display('Sheet1!D1'), '100');
  assert.equal(b.display('Sheet1!D2'), '200');
  assert.equal(b.display('Sheet1!D3'), '1800');
  assert.equal(b.display('Sheet1!D4'), '700');
  assert.equal(b.display('Sheet1!D5'), '600');
  assert.equal(b.display('Sheet1!D6'), '300');
  assert.equal(b.display('Sheet1!D7'), '#VALUE!');
  assert.equal(b.display('Sheet1!D8'), '#VALUE!');

  assert.equal(b.display('Sheet1!E1'), '6');
  assert.equal(b.display('Sheet1!E2'), '6');
  assert.equal(b.display('Sheet1!E3'), '2');
  assert.equal(b.display('Sheet1!E4'), '3');
  assert.equal(b.display('Sheet1!E5'), '#N/A');
  assert.equal(b.display('Sheet1!E6'), '#VALUE!');

  assert.equal(b.display('Sheet1!F1'), '200');
  assert.equal(b.display('Sheet1!F2'), '0');
  assert.equal(b.display('Sheet1!F3'), 'x');
  assert.equal(b.display('Sheet1!F4'), '#REF!');
  assert.equal(b.display('Sheet1!F5'), '#REF!');
  assert.equal(b.display('Sheet1!F6'), '#REF!');
  assert.equal(b.display('Sheet1!F7'), '#VALUE!');
});

test('циклы (включая невыбранную ветку и IFERROR) и разрыв цикла', () => {
  const evals = [];
  const b = createBook({ onEvaluate: (s, a) => evals.push(`${s}!${a}`) });

  b.apply([
    set('A1', '=IF(TRUE, 1, A2)'),
    set('A2', '=IFERROR(A1, 5)'),
    set('B1', '=IFERROR(A1, 99)'), // вне цикла -> ловит #CYCLE!
  ]);
  assert.equal(b.display('Sheet1!A1'), '#CYCLE!');
  assert.equal(b.display('Sheet1!A2'), '#CYCLE!');
  assert.equal(b.display('Sheet1!B1'), '99');
  // Участники цикла НЕ вычисляются; вычисляется только B1
  assert.deepEqual(evals, ['Sheet1!B1']);

  // Разрываем цикл
  evals.length = 0;
  b.apply(set('A1', '10'));
  assert.equal(b.display('Sheet1!A2'), '10');
  assert.equal(b.display('Sheet1!B1'), '10');
  assert.deepEqual(evals, ['Sheet1!A2', 'Sheet1!B1']);
});

test('пересчёт onEvaluate: ранняя остановка, сдвиг без вычислений, net no-op', () => {
  const evals = [];
  const b = createBook({ onEvaluate: (s, a) => evals.push(`${s}!${a}`) });
  b.apply([
    set('A1', '1'),
    set('A2', '=IF(A1>0, 10, 20)'),
    set('A3', '=A2*2'),
    set('B1', '=SUM(A1:A1)'),
  ]);
  assert.equal(evals.length, 3);

  // Промежуточная A2 дала прежний результат 10 -> A3 НЕ пересчитывается!
  evals.length = 0;
  b.apply(set('A1', '5'));
  assert.deepEqual(evals.sort(), ['Sheet1!A2', 'Sheet1!B1']);

  // Пачка [set 99, set 5]: итоговое значение A1 не изменилось -> 0 вычислений!
  evals.length = 0;
  b.apply([set('A1', '99'), set('A1', '5')]);
  assert.deepEqual(evals, []);

  // Чистый сдвиг insertRows перед всеми ссылками -> 0 вычислений!
  evals.length = 0;
  b.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1, count: 2 });
  assert.deepEqual(evals, []);
  assert.equal(b.display('Sheet1!A5'), '20');

  // Переименование листа -> 0 вычислений!
  evals.length = 0;
  b.apply({ op: 'renameSheet', sheet: 'Sheet1', name: 'Main' });
  assert.deepEqual(evals, []);
  assert.equal(b.display('Main!A5'), '20');
});

test('жалоба 4: цепочка 50 000 формул и 1 000 формул с A1:ZZ100000 на почти пустом листе', () => {
  const b = createBook();
  const ops = [set('A1', '1')];
  for (let i = 2; i <= 50000; i++) {
    ops.push(set(`A${i}`, `=A${i - 1}+1`));
  }
  b.apply(ops);
  assert.equal(b.display('Sheet1!A50000'), '50000');

  b.apply(set('A1', '2'));
  assert.equal(b.display('Sheet1!A50000'), '50001');

  // 1000 формул на Sheet2 с диапазоном Sheet1!A1:ZZ100000 на почти пустом листе
  const b2 = createBook();
  b2.apply([
    { op: 'addSheet', name: 'Data' },
    set('A1', '10', 'Data'),
    set('ZZ100000', '25', 'Data'),
  ]);
  const fOps = [];
  for (let i = 1; i <= 1000; i++) {
    fOps.push(set(`A${i}`, '=SUM(Data!A1:ZZ100000)'));
  }
  b2.apply(fOps);
  assert.equal(b2.display('Sheet1!A1'), '35');
  assert.equal(b2.display('Sheet1!A1000'), '35');
});

test('жалоба 6: CSV с запятыми, кавычками и переводами строк', () => {
  const b = createBook();
  b.apply([
    set('A1', 'обычный'),
    set('B1', 'с, запятой'),
    set('C1', 'с "кавычками" и, запятой'),
    set('D1', 'две\nстроки'),
  ]);
  assert.equal(
    toCsv(b, 'Sheet1'),
    'обычный,"с, запятой","с ""кавычками"" и, запятой","две\nстроки"\n',
  );
});
