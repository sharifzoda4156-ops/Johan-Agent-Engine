/** Лист в CSV: значения так, как их видит человек, от A1 до последней заполненной строки и столбца. */
import { cellName, parseCell } from './address.js';

function escapeCsv(text) {
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(book, sheet) {
  const texts = new Map();
  let rows = 0;
  let cols = 0;
  for (const { at, text } of book.cells(sheet)) {
    const { row, col } = parseCell(at);
    texts.set(at, text);
    rows = Math.max(rows, row);
    cols = Math.max(cols, col);
  }
  let out = '';
  for (let row = 1; row <= rows; row++) {
    const line = [];
    for (let col = 1; col <= cols; col++) {
      const text = texts.get(cellName({ row, col })) ?? '';
      line.push(escapeCsv(text));
    }
    out += `${line.join(',')}\n`;
  }
  return out;
}
