import { BookError } from './errors.js';

export const MAX_ROW = 100000;
export const MAX_COL = 702; // ZZ

export function colName(col) {
  let s = '';
  let n = col;
  while (n > 0) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function colNumber(name) {
  let n = 0;
  for (const ch of name.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64;
  return n;
}

export function validRow(row) {
  return Number.isInteger(row) && row >= 1 && row <= MAX_ROW;
}

export function validCol(col) {
  return Number.isInteger(col) && col >= 1 && col <= MAX_COL;
}

/** 'B7' или '$B$7' -> { row, col, colAbs, rowAbs } */
export function parseCell(addr, { allowAbs = false, code = 'VALIDATION' } = {}) {
  if (typeof addr !== 'string') throw new BookError(code, 'адрес должен быть строкой');
  const m = /^(\$?)([A-Za-z]+)(\$?)([0-9]+)$/.exec(addr);
  if (!m) throw new BookError(code, `неверный адрес: ${addr}`);
  if (!allowAbs && (m[1] || m[3])) throw new BookError(code, `знак $ недопустим: ${addr}`);
  const letters = m[2].toUpperCase();
  if (letters.length > 2) throw new BookError(code, `адрес за краем листа: ${addr}`);
  const col = colNumber(letters);
  const row = Number(m[4]);
  if (row < 1 || row > MAX_ROW || col < 1 || col > MAX_COL) {
    throw new BookError(code, `адрес за краем листа: ${addr}`);
  }
  return { row, col, colAbs: m[1] === '$', rowAbs: m[3] === '$' };
}

export const cellName = ({ row, col }) => colName(col) + row;

export function formatCoord(c) {
  return `${c.colAbs ? '$' : ''}${colName(c.col)}${c.rowAbs ? '$' : ''}${c.row}`;
}

/** Идентификатор из раздела 3 (буквы Unicode или _, затем буквы/цифры/_). */
export function isIdentifier(s) {
  if (!/^[\p{L}_][\p{L}\p{N}_]*$/u.test(s)) return false;
  if (/^[A-Za-z]{1,3}[0-9]+$/.test(s)) return false;
  return true;
}

export function isSheetName(s) {
  if (typeof s !== 'string') return false;
  const chars = [...s];
  if (chars.length < 1 || chars.length > 64) return false;
  for (const ch of chars) {
    const cp = ch.codePointAt(0);
    if (cp <= 0x1f) return false;
  }
  return true;
}

export function isSortableSheetIdentifier(s) {
  return isIdentifier(s);
}

export function quoteSheet(name) {
  return isIdentifier(name) ? name : `'${name.replaceAll("'", "''")}'`;
}

function decodeSheetText(s, { allowQuote = true } = {}) {
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2 && allowQuote) {
    return s.slice(1, -1).replaceAll("''", "'");
  }
  return s;
}

/** 'Sheet1!B7' / "'Мой лист'!A1:B3" -> { sheet, from, to? }; адреса без $ (если allowAbs false). */
export function parseRefString(s, { allowAbs = false, code = 'VALIDATION', allowRange = true } = {}) {
  if (typeof s !== 'string') throw new BookError(code, 'адрес должен быть строкой');
  const i = s.lastIndexOf('!');
  if (i < 1) throw new BookError(code, `неверный адрес: ${s}`);
  const rawSheet = s.slice(0, i);
  let sheet;
  if (rawSheet.startsWith("'")) {
    if (!rawSheet.endsWith("'") || rawSheet.length < 2) throw new BookError(code, `неверное имя листа: ${rawSheet}`);
    sheet = decodeSheetText(rawSheet);
  } else {
    sheet = rawSheet;
    if (!isIdentifier(sheet)) throw new BookError(code, `имя листа нужно писать в апострофах: ${rawSheet}`);
  }
  if (!isSheetName(sheet)) throw new BookError(code, `неверное имя листа: ${sheet}`);
  const rest = s.slice(i + 1);
  const parts = rest.split(':');
  if (parts.length > 2 || (parts.length === 2 && !allowRange)) {
    throw new BookError(code, `неверный адрес: ${s}`);
  }
  const a = parseCell(parts[0], { allowAbs, code });
  if (parts.length === 1) {
    return { sheet, from: { col: a.col, row: a.row }, to: null };
  }
  const b = parseCell(parts[1], { allowAbs, code });
  const { from, to } = normalizeRangeEndpoints(a, b);
  return { sheet, from, to };
}

export function normalizeRangeEndpoints(a, b) {
  const minCol = a.col <= b.col ? a : b;
  const minRow = a.row <= b.row ? a : b;
  const maxCol = a.col >= b.col ? a : b;
  const maxRow = a.row >= b.row ? a : b;
  return {
    from: { col: minCol.col, row: minRow.row, colAbs: minCol.colAbs, rowAbs: minRow.rowAbs },
    to: { col: maxCol.col, row: maxRow.row, colAbs: maxCol.colAbs, rowAbs: maxRow.rowAbs },
  };
}

/** "Sheet1!B7" -> { sheet: 'Sheet1', addr: 'B7' } (одна ячейка). */
export function parseAddress(s, opts = {}) {
  const ref = parseRefString(s, { ...opts, allowRange: false });
  return { sheet: ref.sheet, addr: cellName(ref.from) };
}

export function compareCells(a, b) {
  const x = typeof a === 'string' ? parseCell(a) : a;
  const y = typeof b === 'string' ? parseCell(b) : b;
  return x.row - y.row || x.col - y.col;
}

export function compareCodePoints(a, b) {
  const x = [...a];
  const y = [...b];
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const cx = x[i].codePointAt(0);
    const cy = y[i].codePointAt(0);
    if (cx !== cy) return cx - cy;
  }
  return x.length - y.length;
}

export function formatRefString(sheet, from, to, { abs = false, quote = true } = {}) {
  const sh = quote ? quoteSheet(sheet) : sheet;
  const coord = (c) => `${abs || c.colAbs ? '$' : ''}${colName(c.col)}${abs || c.rowAbs ? '$' : ''}${c.row}`;
  const body = to ? `${coord(from)}:${coord(to)}` : coord(from);
  return `${sh}!${body}`;
}
