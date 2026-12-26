/** Лист таблицей для терминала: числа вправо, остальное влево. */
import { cellName, colName, parseCell } from './address.js';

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
    const { row, col } = parseCell(at);
    byAddr.set(at, { text: text.replaceAll('\n', '↵'), right: type === 'number' });
    if (rows.at(-1) !== row) rows.push(row);
    cols = Math.max(cols, col);
  }
  const columns = [];
  for (let col = 1; col <= cols; col++) {
    const column = [{ text: colName(col) }];
    for (const row of rows) column.push(byAddr.get(cellName({ row, col })) ?? { text: '' });
    columns.push({ column, size: Math.max(...column.map((c) => width(c.text))) });
  }
  const label = String(rows.at(-1)).length;
  const lines = [];
  for (let i = 0; i <= rows.length; i++) {
    const head = pad(i ? String(rows[i - 1]) : '', label, true);
    lines.push([head, ...columns.map(({ column, size }) => pad(column[i].text, size, column[i].right))].join(' | ').trimEnd());
  }
  return `${lines.join('\n')}\n`;
}
