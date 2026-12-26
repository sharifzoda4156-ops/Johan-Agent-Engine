#!/usr/bin/env node
// gridbook ФАЙЛ команда [аргументы]; файл создаётся при первом set.
import fs from 'node:fs';
import { createBook, openBook } from './book.js';
import { toCsv } from './csv.js';
import { BookError } from './errors.js';
import { renderSheet } from './render.js';

const USAGE = `gridbook ФАЙЛ show [ЛИСТ]        показать лист
gridbook ФАЙЛ get ЛИСТ!A1        значение ячейки
gridbook ФАЙЛ set ЛИСТ!A1 ВВОД   записать число, текст или формулу
gridbook ФАЙЛ apply JSON         применить операцию или массив операций
gridbook ФАЙЛ undo               отменить последнюю правку
gridbook ФАЙЛ redo               повторить отменённую правку
gridbook ФАЙЛ csv [ЛИСТ]         выгрузить лист в CSV
`;

function run([file, command, ...args]) {
  if (!file || !command) return process.stdout.write(USAGE);
  const book = fs.existsSync(file) ? openBook(file) : createBook();
  const change = (fn) => { fn(); book.save(file); };
  switch (command) {
    case 'show': return process.stdout.write(renderSheet(book, args[0] ?? book.sheets()[0]));
    case 'csv': return process.stdout.write(toCsv(book, args[0] ?? book.sheets()[0]));
    case 'get': return process.stdout.write(`${book.display(args[0])}\n`);
    case 'set': return change(() => book.apply({ op: 'set', at: args[0], input: args[1] ?? '' }));
    case 'apply': {
      let ops;
      try {
        ops = JSON.parse(args[0]);
      } catch {
        throw new BookError('VALIDATION', 'неверный JSON операции');
      }
      return change(() => book.apply(ops));
    }
    case 'undo': return change(() => book.undo());
    case 'redo': return change(() => book.redo());
    default: throw new BookError('VALIDATION', `неизвестная команда ${command}`);
  }
}

try {
  run(process.argv.slice(2));
} catch (e) {
  if (!(e instanceof BookError)) throw e;
  process.stderr.write(`${e.code}: ${e.message}\n`);
  process.exitCode = 1;
}
