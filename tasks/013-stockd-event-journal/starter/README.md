# stockd

Складской сервис: приход партиями, резервы под заказы, отгрузка. Данные лежат в каталоге `STOCKD_DIR`
(по умолчанию `./data`), в файле `journal.jsonl`: одна строка на событие. При запуске журнал проигрывается заново.

```
npm start                               # HTTP-сервис на PORT (8080)
npm test                                # тесты Node.js и Python
cd python && python3 -m stockaudit DIR  # независимая сверка остатков по журналу
```

| Модуль | Что делает |
|---|---|
| `src/store.js` | открытие каталога, выполнение команд, ключи идемпотентности |
| `src/commands.js` | правила команд `receive`, `reserve`, `ship`, `cancel` |
| `src/state.js` | партии, заказы, применение записей журнала |
| `src/validate.js` | проверка тел команд |
| `src/reports.js` | остатки и заказ |
| `src/http.js` | HTTP |
| `src/io.js` | запись на диск |
| `python/stockaudit/` | сверка |
