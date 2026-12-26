/** Лист таблицей для терминала: числа вправо, остальное влево. */
import { colName, colNumber } from './coords.js';

const width = (s) => [...s].length;

function pad(s, size, right) {
  const gap = ' '.repeat(size - width(s));
  return right ? gap + s : s + gap;
}

export function renderSheet(book, sheet) {
  const cells = book.cells(sheet);
  if (!cells.length) return '(пусто)\n';
  const byAddr = new Map();
  const rows = [];
  let cols = 0;
  for (const { at, type, text } of cells) {
    const [, letters, digits] = /^([A-Z]+)([0-9]+)$/.exec(at);
    const row = Number(digits);
    const col = colNumber(letters);
    byAddr.set(at, { text: text.replaceAll('\n', '↵'), right: type === 'number' });
    if (rows.at(-1) !== row) rows.push(row);
    cols = Math.max(cols, col);
  }
  const columns = [];
  for (let col = 1; col <= cols; col++) {
    const column = [{ text: colName(col) }];
    for (const row of rows) column.push(byAddr.get(colName(col) + row) ?? { text: '' });
    columns.push({ column, size: column.reduce((max, c) => Math.max(max, width(c.text)), 0) });
  }
  const label = String(rows.at(-1)).length;
  const lines = [];
  for (let i = 0; i <= rows.length; i++) {
    const head = pad(i ? String(rows[i - 1]) : '', label, true);
    lines.push([head, ...columns.map(({ column, size }) => pad(column[i].text, size, column[i].right))].join(' | ').trimEnd());
  }
  return `${lines.join('\n')}\n`;
}
