import { BookError } from './errors.js';

export const MAX_ROW = 100000;
export const MAX_COL = 702; // ZZ

export function colName(col) {
  let s = '';
  while (col > 0) {
    s = String.fromCharCode(65 + ((col - 1) % 26)) + s;
    col = Math.floor((col - 1) / 26);
  }
  return s;
}

export function colNumber(name) {
  let n = 0;
  for (const ch of name) n = n * 26 + ch.charCodeAt(0) - 64;
  return n;
}

/** 'B7' -> { row: 7, col: 2 } */
export function parseCell(addr) {
  const m = /^\$?([A-Z]+)\$?([0-9]+)$/.exec(addr.toUpperCase());
  if (!m) throw new BookError('VALIDATION', `неверный адрес: ${addr}`);
  const cell = { row: Number(m[2]), col: colNumber(m[1]) };
  if (cell.row < 1 || cell.row > MAX_ROW || cell.col > MAX_COL) throw new BookError('VALIDATION', `адрес за краем листа: ${addr}`);
  return cell;
}

export const cellName = ({ row, col }) => colName(col) + row;

/** "Sheet1!B7" -> { sheet: 'Sheet1', addr: 'B7' }; лист может быть в апострофах. */
export function parseAddress(s) {
  if (typeof s !== 'string') throw new BookError('VALIDATION', 'адрес должен быть строкой');
  const i = s.lastIndexOf('!');
  if (i < 1) throw new BookError('VALIDATION', `неверный адрес: ${s}`);
  let sheet = s.slice(0, i);
  if (sheet[0] === "'") sheet = sheet.slice(1, -1).replaceAll("''", "'");
  return { sheet, addr: cellName(parseCell(s.slice(i + 1))) };
}

/** Все адреса прямоугольника построчно. */
export function expandRange(from, to) {
  const a = parseCell(from);
  const b = parseCell(to);
  const out = [];
  for (let row = Math.min(a.row, b.row); row <= Math.max(a.row, b.row); row++) {
    for (let col = Math.min(a.col, b.col); col <= Math.max(a.col, b.col); col++) out.push(cellName({ row, col }));
  }
  return out;
}

export function compareCells(a, b) {
  const x = parseCell(a);
  const y = parseCell(b);
  return x.row - y.row || x.col - y.col;
}

export const identifier = (name) => /^[\p{L}_][\p{L}\p{Nd}_]*$/u.test(name)
  && !/^[A-Za-z]{1,3}[0-9]+$/u.test(name);
export const validSheet = (name) => typeof name === 'string' && name.length > 0
  && [...name].length <= 64 && !/[\u0000-\u001f]/u.test(name);
export const validName = (name) => typeof name === 'string' && identifier(name) && !/^(?:TRUE|FALSE)$/i.test(name);
export const sheetText = (sheet) => identifier(sheet) ? sheet : "'" + sheet.replaceAll("'", "''") + "'";

export function referenceCell(text) {
  const match = /^(\$?)([A-Za-z]{1,3})(\$?)([0-9]+)$/u.exec(text);
  if (!match) throw new BookError('VALIDATION');
  return { ...parseCell(text), lockCol: Boolean(match[1]), lockRow: Boolean(match[3]) };
}

export function normalize(ref) {
  if (!ref.end) return ref;
  const { start, end } = ref;
  const firstRow = start.row <= end.row ? start : end;
  const lastRow = firstRow === start ? end : start;
  const firstCol = start.col <= end.col ? start : end;
  const lastCol = firstCol === start ? end : start;
  return {
    ...ref,
    start: { row: firstRow.row, lockRow: firstRow.lockRow, col: firstCol.col, lockCol: firstCol.lockCol },
    end: { row: lastRow.row, lockRow: lastRow.lockRow, col: lastCol.col, lockCol: lastCol.lockCol },
  };
}

export function referenceText({ sheet, start, end }, lock = false) {
  function cell({ row, col, lockRow, lockCol }) {
    return `${lock || lockCol ? '$' : ''}${colName(col)}${lock || lockRow ? '$' : ''}${row}`;
  }
  return (sheet === null ? '' : sheetText(sheet) + '!') + cell(start) + (end ? ':' + cell(end) : '');
}

export function qualified(text, { range = false, locks = false, legacy = false } = {}) {
  if (typeof text !== 'string') throw new BookError('VALIDATION');
  const separator = text.lastIndexOf('!');
  const label = text.slice(0, separator);
  let sheet = label;
  if (/^'(?:[^']|'')+'$/u.test(label)) sheet = label.slice(1, -1).replaceAll("''", "'");
  else if (!identifier(label) && !legacy) throw new BookError('VALIDATION');
  if (separator <= 0 || !validSheet(sheet)) throw new BookError('VALIDATION');
  const coordinates = text.slice(separator + 1);
  const [first, last, extra] = coordinates.split(':');
  if ((!range && last !== undefined) || extra !== undefined || (!locks && coordinates.includes('$'))) {
    throw new BookError('VALIDATION');
  }
  return normalize({ sheet, start: referenceCell(first), end: last === undefined ? null : referenceCell(last) });
}
