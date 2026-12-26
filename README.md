# gridbook

Электронная таблица без окна: книга с листами и формулами, библиотека на Node.js 22+, команда для терминала и независимая сверка на Python 3.11+. Зависимостей нет.

```
node src/cli.js budget.json set 'Sheet1!A1' 100
node src/cli.js budget.json set 'Sheet1!A2' '=A1*1.2'
node src/cli.js budget.json apply '{"op":"insertRows","sheet":"Sheet1","at":1}'
node src/cli.js budget.json show            # ещё: get, csv, undo, redo
npm test                                    # тесты Node.js и Python
cd python && python3 -m gridcheck ФАЙЛ      # сверка файла версии 2
```

## Библиотека

```js
import { createBook, openBook } from './src/book.js';

const book = createBook({ onEvaluate: (sheet, addr) => {} });
book.apply({ op: 'set', at: 'Sheet1!A1', input: '=0.1+0.2' }); // { rev: 1, ops: [...] }
book.get('Sheet1!A1');      // { input: '=0.1+0.2', type: 'number', value: '0.3' }
book.apply({ op: 'set', at: 'Sheet1!A1', input: '2' }, { base: 0 }); // правка со старой ревизии
book.undo();
book.save('book.json');
```

Ещё есть `rev`, `redo()`, `display(at)`, `cells(sheet)`, `sheets()`, `names()`. Ошибки — `BookError` с полем `code`.

| Операция | Поля |
|---|---|
| `set` | `at`, `input` |
| `insertRows`, `deleteRows` | `sheet`, `at` (строка), `count` |
| `insertCols`, `deleteCols` | `sheet`, `at` (столбец), `count` |
| `copy`, `move` | `from`, `to` |
| `addSheet` | `name`, `index` |
| `renameSheet` | `sheet`, `name` |
| `removeSheet` | `sheet` |
| `defineName` | `name`, `ref` |
| `removeName` | `name` |

Адреса всегда с листом и без `$`: `Sheet1!B2`, `'Мой лист'!A1:C3`. Массив операций применяется целиком или никак.

Коды ошибок: `VALIDATION`, `BAD_FORMULA`, `NO_SHEET`, `SHEET_EXISTS`, `LAST_SHEET`, `NO_NAME`, `LIMIT`, `CONFLICT`, `BAD_BASE`, `STALE_BASE`, `NOTHING_TO_UNDO`, `NOTHING_TO_REDO`, `BAD_FILE`.

## Устройство

| Модуль | Что делает |
|---|---|
| `src/book.js` | публичный интерфейс: чтение, пачки, отмена, повтор |
| `src/ops.js` | проверка и выполнение операций |
| `src/rebase.js` | перенос операции с устаревшей ревизии |
| `src/model.js` | содержимое, обратимые действия, пересчёт |
| `src/graph.js` | зависимости и циклы |
| `src/sheet.js`, `src/coords.js` | ячейки листа и адреса |
| `src/formula.js` | разбор формул и канонический вид |
| `src/refs.js` | перестройка ссылок |
| `src/evaluator.js`, `src/functions.js`, `src/values.js`, `src/decimal.js` | вычисление |
| `src/storage.js` | файл книги |
| `src/csv.js`, `src/render.js`, `src/cli.js` | выгрузка, показ, команда |
| `python/gridcheck/` | сверка: свой разбор и своё вычисление |

Правила значений и функций — `docs/functions.md`, файл книги — `docs/format.md`. Пример книги (старого формата): `examples/budget.json`.

---

# Johan Agent Engine ,- тестовые задания

Публичный учебный репозиторий для **проверки нашего агента Johan** на небольших самостоятельных проектах. Здесь мы публикуем технические задания и критерии приёмки, а затем оцениваем качество реализации, обработку сбоев, тестирование и подготовленные агентом PR.

## Задания

- [№ 001 — API фоновых заданий + worker](tasks/001-background-jobs-worker.md) — HTTP API, SQLite, конкурентные операции и восстановление после сбоя.
- [№ 002 — веб-поиск через Serper](tasks/002-serper-web-search/README.md) — перенос реальной задачи Johan, сравнение с эталоном.
- [№ 003 — Python CLI: балансы из CSV](tasks/003-python-ledger-cli/README.md) — Python с нуля: Decimal, валидация, коды выхода.
- [№ 004 — фронтенд: поле тегов](tasks/004-frontend-tag-input/README.md) — DOM без фреймворка, клавиатура, доступность, очистка.
- [№ 005 — багфикс: TTL-кэш на Python](tasks/005-bugfix-python-ttl-cache/README.md) — пять баг-репортов в чужом коде.
- [№ 006 — багфикс: курсорная пагинация](tasks/006-bugfix-js-cursor-pagination/README.md) — Node.js, пять баг-репортов в чужом коде.
- [№ 007 — ETag и оптимистичные блокировки](tasks/007-feature-etag-notes-api/README.md) — фича в существующем HTTP API.
- [№ 008 — рефакторинг: единое ядро цен](tasks/008-refactor-js-pricing-core/README.md) — Node.js, три модуля в одно ядро без смены API, плюс новый промокод.
- [№ 009 — багфикс: планировщик cron](tasks/009-bugfix-python-cron/README.md) — Python, шесть баг-репортов в плотной чужой логике.
- [№ 010 — миграция схемы SQLite](tasks/010-migration-python-sqlite-notes/README.md) — Python, перенос «грязных» данных атомарно и идемпотентно.
- [№ 011 — пакетные операции через все слои](tasks/011-feature-js-bulk-tasks/README.md) — Node.js: хранилище, сервис, HTTP и SDK, атомарный откат.
- [№ 012 — подписи вебхуков Python + Node.js](tasks/012-python-js-webhook-signatures/README.md) — общий протокол в двух языках, байт в байт.
- [№ 013 — складской сервис: журнал событий](tasks/013-stockd-event-journal/README.md) — Node.js + Python, большое: пять этапов, перенос старых данных, сбои записи, сжатие истории, сверка на втором языке.
- [№ 014 — электронная таблица](tasks/014-gridbook/README.md) — Node.js + Python, большое: доработка чужого кода, точные числа, перестройка ссылок, отмена, совместные правки, пересчёт на втором языке.

## Замеры

Задания 003–007 (простой набор), 008–012 (сложный набор) и 013–014 (большие задачи) — для регулярного замера движка: после каждого этапа доработки одни и те же ТЗ прогоняются заново и сравниваются три числа: доля решённых задач, $ на задачу и время на задачу. Задача считается решённой, если проходят скрытые приёмочные тесты; агент их не видит. Эталонные решения и скрытые тесты хранятся вне этого репозитория. Для `starter/`-заданий агент копирует стартовый код в корень своего рабочего репозитория.

## Принципы

Это **тестовый полигон**, не production-код Johan. Никаких production-интеграций, пользовательских данных и секретов. Реализацию задач агент готовит в отдельных ветках и PR; merge и deploy остаются за владельцем.

**Статус:** опубликованы ТЗ 001–014. Прогоны агента на 008–012 не запускались.
