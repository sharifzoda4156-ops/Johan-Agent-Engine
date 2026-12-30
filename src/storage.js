// Файл книги, версия 1. Формат описан в docs/format.md.
import { toText } from './values.js';
import fs from 'node:fs';
import { BookError } from './errors.js';

export function writeFile(file, { sheets, names }) {
  fs.writeFileSync(file, `${JSON.stringify({ version: 1, sheets, names }, (_, value) => typeof value === 'bigint' ? JSON.rawJSON(toText(value)) : value, 2)}\n`);
}

export function readFile(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data.version !== 1) throw new BookError('BAD_FILE', 'неизвестная версия файла');
  return { sheets: data.sheets, names: data.names ?? {} };
}
