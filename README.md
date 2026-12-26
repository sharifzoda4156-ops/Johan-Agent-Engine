# gridbook

Электронная таблица без окна: книга с листами, точными десятичными формулами, перестройкой ссылок, полной отменой/повтором, совместными правками с устаревшей ревизии, форматом файла v2 (с переносом v1) и независимой сверкой на Python. Только стандартные библиотеки Node.js 22+ и Python 3.11+.

## Команды

```bash
node src/cli.js budget.json set 'Sheet1!A1' 100
node src/cli.js budget.json set 'Sheet1!A2' '=A1*1.2'
node src/cli.js budget.json show
node src/cli.js budget.json undo
node src/cli.js budget.json redo
node src/cli.js budget.json csv
npm test                                   # тесты Node.js и Python
cd python && python3 -m gridcheck ФАЙЛ     # независимая сверка файла v2
```

## Возможности

- **Точные числа:** десятичная арифметика на `BigInt` (12 знаков после запятой, `|x| < 10^18`, округление «половина от нуля», обычная запись без экспоненты и `-0`).
- **Формулы и функции:** канонический вид, Unicode-идентификаторы, лимиты 8192 символа / 64 уровня вложенности, 17 функций (`SUM`, `MIN`, `MAX`, `AVERAGE`, `COUNT`, `IF`, `IFERROR`, `AND`, `OR`, `NOT`, `ROUND`, `ABS`, `LEN`, `CONCAT`, `SUMIF`, `MATCH`, `INDEX`).
- **Большие книги и пересчёт:** разреженные индексы строк/столбцов, обратный граф зависимостей, итеративный алгоритм Тарьяна для циклов (цепочки 50 000+ формул без переполнения стека, диапазоны `A1:ZZ100000`), инкрементальный пересчёт с ранней остановкой и `onEvaluate`.
- **Операции и история:** 12 операций (`set`, `insertRows`, `deleteRows`, `insertCols`, `deleteCols`, `copy`, `move`, `addSheet`, `renameSheet`, `removeSheet`, `defineName`, `removeName`), атомарные пачки, AST-перестройка ссылок, полная отмена/повтор до начала книги и перенос правок с устаревшей ревизии (`base < rev`).
- **Формат файла и сверка:** канонический JSON версии 2 с атомарной записью (`temp + fsync + rename`), перенос файлов версии 1 и независимый пересчёт на Python (`python/gridcheck/`).

## Структура

| Модуль | Что делает |
|---|---|
| `src/book.js` | API книги (`createBook`, `openBook`, `apply`, `undo`, `redo`, `get`, `display`, `cells`, `sheets`, `names`, `save`) |
| `src/decimal.js` | точная десятичная арифметика на `BigInt` и сравнение строк по кодовым точкам Unicode |
| `src/address.js` | валидация идентификаторов, имён листов и канонические ссылки |
| `src/values.js` | строгие типы значений, разбор ввода и сравнения по `docs/functions.md` |
| `src/lexer.js`, `src/parser.js` | разбор формул, плоские бинарные цепочки, каноническая печать, статические зависимости |
| `src/rewrite.js` | единый AST-переписчик ссылок для формул, имён и трансформаций OT |
| `src/sheet.js`, `src/evaluator.js`, `src/functions.js` | разреженное хранение, итеративный Тарьян, инкрементальный пересчёт и 17 функций |
| `src/ops.js`, `src/history.js` | валидация операций, журнал трансформаций и перенос правок с устаревшей ревизии |
| `src/storage.js` | канонический JSON v2, атомарная запись и перенос v1 (`docs/format.md`) |
| `src/csv.js`, `src/render.js`, `src/cli.js` | выгрузка CSV (RFC 4180), табличный показ, CLI |
| `python/gridcheck/` | независимый пересчёт и сверка файлов версии 2 на Python |

Правила формул: `docs/functions.md`. Формат файлов: `docs/format.md`. План разработки: `docs/PLAN.md`. Пример книги v1: `examples/budget.json`.
