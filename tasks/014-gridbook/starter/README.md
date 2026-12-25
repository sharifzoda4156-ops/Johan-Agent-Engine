# gridbook

Электронная таблица без окна: книга с листами и формулами, библиотека на Node.js, команда для терминала и сверка на Python.

```
node src/cli.js budget.json set 'Sheet1!A1' 100
node src/cli.js budget.json set 'Sheet1!A2' '=A1*1.2'
node src/cli.js budget.json show
npm test                                   # тесты Node.js и Python
cd python && python3 -m gridcheck ФАЙЛ     # сверка файла
```

| Модуль | Что делает |
|---|---|
| `src/book.js` | книга: чтение, правки, отмена |
| `src/address.js` | адреса ячеек |
| `src/lexer.js`, `src/parser.js` | разбор формул |
| `src/evaluator.js`, `src/functions.js`, `src/values.js` | вычисление |
| `src/shift.js` | поправка формул при вставке строк и переименовании листа |
| `src/storage.js` | файл книги, формат в `docs/format.md` |
| `src/csv.js`, `src/render.js`, `src/cli.js` | выгрузка, показ, команда |
| `python/gridcheck/` | сверка |

Правила формул: `docs/functions.md`. Пример книги: `examples/budget.json`.
