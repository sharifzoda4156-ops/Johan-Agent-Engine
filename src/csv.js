/** Лист в CSV: значения так, как их видит человек, от A1 до последней заполненной строки и столбца. */
import { colNumber } from './coords.js';

const quote = (text) => (/[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

export function toCsv(book, sheet) {
  const rows = new Map(); // строка -> столбец -> текст
  let height = 0;
  let width = 0;
  for (const { at, text } of book.cells(sheet)) {
    const [, column, number] = /^([A-Z]+)([0-9]+)$/.exec(at);
    const row = Number(number);
    const col = colNumber(column);
    if (!rows.has(row)) rows.set(row, new Map());
    rows.get(row).set(col, quote(text));
    height = Math.max(height, row);
    width = Math.max(width, col);
  }
  const empty = ','.repeat(Math.max(width - 1, 0));
  const lines = [];
  for (let row = 1; row <= height; row++) {
    const cells = rows.get(row);
    lines.push(cells ? Array.from({ length: width }, (_, i) => cells.get(i + 1) ?? '').join(',') : empty);
  }
  return lines.map((line) => `${line}\n`).join('');
}
