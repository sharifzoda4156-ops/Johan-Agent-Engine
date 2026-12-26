// Файл книги, версия 1. Формат описан в docs/format.md.
import fs from 'node:fs';
import { BookError } from './errors.js';

export function writeFile(file, { sheets, names }) {
  fs.writeFileSync(file, `${JSON.stringify({ version: 1, sheets, names }, null, 2)}\n`);
}

export function readFile(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data.version !== 1) throw new BookError('BAD_FILE', 'неизвестная версия файла');
  return { sheets: data.sheets, names: data.names ?? {} };
}
