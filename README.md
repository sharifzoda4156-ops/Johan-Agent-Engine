# gridbook

Электронная таблица без окна: книга с листами и формулами, библиотека на Node.js (22+, без зависимостей), команда для терминала и независимая сверка на Python (3.11+, только стандартная библиотека).

```
node src/cli.js budget.json set 'Sheet1!A1' 100
node src/cli.js budget.json set 'Sheet1!A2' '=A1*1.2'
node src/cli.js budget.json show
node src/cli.js budget.json get 'Sheet1!A2'
npm test                                   # тесты Node.js и Python
cd python && python3 -m gridcheck ФАЙЛ     # сверка файла версии 2
```

## Библиотека

`src/book.js` экспортирует `createBook({ onEvaluate })` и `openBook(file, { onEvaluate })`.
Методы синхронные: `rev`, `apply(ops, { base })`, `undo()`, `redo()`, `get(at)`,
`display(at)`, `cells(sheet)`, `sheets()`, `names()`, `save(file)`.
Ошибки — `BookError` с полем `code`. Полное описание — в `tasks/014-gridbook/README.md` (ТЗ);
правила значений и функций — `docs/functions.md`, формат файла — `docs/format.md`,
план этапов — `docs/PLAN.md`.

| Модуль | Что делает |
|---|---|
| `src/book.js` | книга: правки, отмена/повтор, пересчёт, правки с устаревшей ревизии |
| `src/address.js` | адреса ячеек и листов |
| `src/decimal.js` | точные десятичные числа (12 знаков, половина от нуля, предел 10^18) |
| `src/lexer.js`, `src/parser.js` | разбор и каноническая запись формул |
| `src/values.js` | значения: «как число», «как текст», «как условие», сравнения |
| `src/functions.js` | функции (`SUM`, `IF`, `SUMIF`, `MATCH`, `INDEX`, …) |
| `src/ranges.js`, `src/engine.js` | граф зависимостей, циклы, вычисление на явном стеке, memo и пересчёт |
| `src/refs.js`, `src/rewrite.js` | перестройка ссылок: вставка/удаление, перенос, копия, листы |
| `src/ops.js`, `src/base.js` | операции и проведение правки через чужие ревизии |
| `src/storage.js` | файл версии 2 (канонический JSON, атомарная запись), перенос версии 1 |
| `src/csv.js`, `src/render.js`, `src/cli.js` | выгрузка CSV, показ, команда |
| `python/gridcheck/` | сверка файла версии 2 на Python: свой разбор и вычисление |

## Сверка на Python

`cd python && python3 -m gridcheck ФАЙЛ` читает только `sheets` и `names` файла версии 2,
сам разбирает и вычисляет формулы (не использует `history` и сохранённые значения) и печатает
одну строку канонического JSON:

- всё сошлось — `{"cells":N,"formulas":M,"ok":true}`, код 0;
- расхождение — то же с `"ok":false` и `"mismatches"`, код 1;
- файла нет, не JSON, версия не 2 или формулу нельзя разобрать — `{"error":"BAD_FILE"}`, код 2.

Пример книги: `examples/budget.json`.
