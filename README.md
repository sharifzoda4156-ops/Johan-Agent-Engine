# gridbook

Электронная таблица без окна: книга с листами и формулами, точные десятичные числа,
операции со сдвигом ссылок, отмена и правки с устаревшей ревизии, библиотека и команда
на Node.js, независимая сверка на Python. Только стандартные библиотеки Node.js 22+ и Python 3.11+.

```
node src/cli.js budget.json set 'Sheet1!A1' 100
node src/cli.js budget.json set 'Sheet1!A2' '=A1*1.2'
node src/cli.js budget.json show
node src/cli.js budget.json csv
npm test                                   # тесты Node.js и Python
cd python && python3 -m gridcheck ФАЙЛ     # сверка файла версии 2
```

## Программный интерфейс

`src/book.js` экспортирует `createBook({ onEvaluate })` и `openBook(file, { onEvaluate })`.
Книга умеет `rev`, `apply(op | [op, …], { base })`, `undo()`, `redo()`, `get('Лист!A1')`,
`display('Лист!A1')`, `cells(лист)`, `sheets()`, `names()` и `save(file)`.
Операции: `set`, `insertRows`, `deleteRows`, `insertCols`, `deleteCols`, `copy`, `move`,
`addSheet`, `renameSheet`, `removeSheet`, `defineName`, `removeName`. Ошибки — `BookError`
с полем `code`. Пачка операций атомарна; `base` меньше `rev` проводит правку через
последующие ревизии.

## Файл и сверка

Файл книги — канонический JSON версии 2 (описание в `docs/format.md`); старые файлы версии 1
открываются и сохраняются как версия 2. Сохранение атомарное. `openBook` версии 2 не вычисляет
формулы и берёт значения из файла, но сохраняет ревизию, отмену, повтор и `base`.

`cd python && python3 -m gridcheck ФАЙЛ` читает только `sheets` и `names`, сама разбирает и
вычисляет формулы, ничего не пишет на диск и печатает одну строку канонического JSON:
код 0 — `{"cells":N,"formulas":M,"ok":true}`, код 1 — с `"ok":false` и `"mismatches"`,
код 2 — `{"error":"BAD_FILE"}`.

| Модуль | Что делает |
|---|---|
| `src/book.js` | книга: чтение, операции, пересчёт, отмена, устаревший `base` |
| `src/address.js`, `src/decimal.js`, `src/values.js` | адреса, точные числа, значения и ввод |
| `src/lexer.js`, `src/parser.js` | разбор и канонический вид формул |
| `src/evaluator.js`, `src/functions.js` | вычисление и функции из `docs/functions.md` |
| `src/shift.js` | перестройка ссылок в формулах и именах |
| `src/storage.js` | файл версии 2, перенос версии 1, канонический JSON |
| `src/csv.js`, `src/render.js`, `src/cli.js` | выгрузка, показ, команда |
| `python/gridcheck/` | сверка на Python |

Правила формул: `docs/functions.md`. Формат файла: `docs/format.md`. Пример книги: `examples/budget.json`.
