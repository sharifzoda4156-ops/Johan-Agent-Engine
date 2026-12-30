# gridbook

Электронная таблица без окна. Библиотека и команда работают на Node.js 22+, независимая сверка работает на Python 3.11+. Достаточно стандартных библиотек.

```sh
node src/cli.js budget.json set 'Sheet1!A1' 0.1
node src/cli.js budget.json set 'Sheet1!A2' '=A1+0.2'
node src/cli.js budget.json show
node src/cli.js budget.json csv
node src/cli.js budget.json undo
node src/cli.js budget.json redo
(cd python && python3 -m gridcheck ../budget.json)
npm test
```

Команда `apply` принимает JSON-объект операции или массив операций. `show` и `csv` принимают необязательное имя листа. `get` печатает отображаемое значение ячейки.

## Библиотека

```js
import { createBook, openBook } from './src/book.js';

const book = createBook();
const first = book.apply([
  { op: 'set', at: 'Sheet1!A1', input: '0.1' },
  { op: 'set', at: 'Sheet1!A2', input: '=A1+0.2' },
]);
book.apply({ op: 'insertRows', sheet: 'Sheet1', at: 1 });
book.apply({ op: 'set', at: 'Sheet1!A1', input: '0.2' }, { base: first.rev });

book.get('Sheet1!A3'); // { input: '=A2+0.2', type: 'number', value: '0.4' }
book.save('budget.json');
openBook('budget.json').undo();
```

`apply` принимает пачку атомарно и возвращает ревизию и применённые операции. `base` указывает ревизию, с которой начал автор правки. `undo` и `redo` восстанавливают целые пачки и создают новые ревизии. `get`, `display`, `cells`, `sheets` и `names` возвращают значения и содержимое книги. Для наблюдения за пересчётом передайте `{ onEvaluate(sheet, at) { … } }` в `createBook` или вторым аргументом в `openBook`.

Числа округляются до 12 десятичных знаков, половина от нуля. Доступны перестройка строк и столбцов, перенос и копирование прямоугольников, операции с листами и именами. Правила значений и функций описаны в [docs/functions.md](docs/functions.md), формат книги и перенос старых файлов в [docs/format.md](docs/format.md).

`python3 -m gridcheck ФАЙЛ` печатает одну строку JSON. Код 0 означает совпадение, код 1 сопровождается списком расхождений, код 2 означает ошибку файла. Пример для переноса версии 1 находится в [examples/budget.json](examples/budget.json).
