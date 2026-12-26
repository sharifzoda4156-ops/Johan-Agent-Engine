import { BookError } from './errors.js';

export const MAX_ROW = 100000;
export const MAX_COL = 702; // ZZ

const IDENT = /^[\p{L}_][\p{L}\p{Nd}_]*$/u;
const ADDRESS_LIKE = /^[A-Za-z]{1,3}[0-9]+$/;
const LETTER = /^\p{L}$/u;
const DIGIT = /^\p{Nd}$/u;

export const isLetter = (ch) => LETTER.test(ch);
export const isDigit = (ch) => DIGIT.test(ch);
export const isIdentChar = (ch) => ch === '_' || LETTER.test(ch) || DIGIT.test(ch);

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
  const up = name.toUpperCase();
  let n = 0;
  for (const ch of up) {
    if (ch < 'A' || ch > 'Z') return NaN;
    n = n * 26 + ch.charCodeAt(0) - 64;
  }
  return n;
}

/** Строгое имя ячейки без $: A1..ZZ100000. */
export function parseCell(addr) {
  if (typeof addr !== 'string') throw new BookError('VALIDATION', 'адрес должен быть строкой');
  const m = /^([A-Za-z]{1,3})([1-9][0-9]*)$/.exec(addr);
  if (!m) throw new BookError('VALIDATION', `неверный адрес: ${addr}`);
  const col = colNumber(m[1]);
  const row = Number(m[2]);
  if (!(row >= 1 && row <= MAX_ROW) || !(col >= 1 && col <= MAX_COL)) {
    throw new BookError('VALIDATION', `адрес за краем листа: ${addr}`);
  }
  return { row, col };
}

export const cellName = ({ row, col }) => colName(col) + row;
export const cellNameAbs = ({ row, col }) => `$${colName(col)}$${row}`;

export function validSheetName(name) {
  if (typeof name !== 'string') return false;
  const chars = [...name];
  if (chars.length < 1 || chars.length > 64) return false;
  for (const ch of chars) {
    if (ch.codePointAt(0) <= 0x1f) return false;
  }
  return true;
}

/** Идентификатор по ТЗ: не похож на адрес. */
export function isIdentifier(name) {
  if (typeof name !== 'string' || !IDENT.test(name)) return false;
  return !ADDRESS_LIKE.test(name);
}

export function isRangeName(name) {
  if (!isIdentifier(name)) return false;
  const up = name.toUpperCase();
  return up !== 'TRUE' && up !== 'FALSE';
}

export function formatSheetName(name) {
  if (isIdentifier(name)) return name;
  return `'${name.replaceAll("'", "''")}'`;
}

/** 'Лист!A1', "'Мой лист'!A1:B3" -> { sheet, from, to?, isRange } без $. */
export function parseOpAddress(s) {
  if (typeof s !== 'string') throw new BookError('VALIDATION', 'адрес должен быть строкой');
  let sheet;
  let rest;
  if (s[0] === "'") {
    let i = 1;
    let name = '';
    let closed = false;
    while (i < s.length) {
      if (s[i] === "'") {
        if (s[i + 1] === "'") {
          name += "'";
          i += 2;
          continue;
        }
        closed = true;
        i++;
        break;
      }
      name += s[i];
      i++;
    }
    if (!closed || s[i] !== '!') throw new BookError('VALIDATION', `неверный адрес: ${s}`);
    sheet = name;
    rest = s.slice(i + 1);
  } else {
    const i = s.indexOf('!');
    if (i < 1) throw new BookError('VALIDATION', `неверный адрес: ${s}`);
    sheet = s.slice(0, i);
    if (!isIdentifier(sheet)) throw new BookError('VALIDATION', `имя листа нужно взять в апострофы: ${sheet}`);
    rest = s.slice(i + 1);
  }
  if (!validSheetName(sheet)) throw new BookError('VALIDATION', `неверное имя листа: ${sheet}`);
  if (rest.includes('$')) throw new BookError('VALIDATION', 'в адресе операции не бывает $');
  const parts = rest.split(':');
  if (parts.length > 2 || parts.some((p) => !p)) throw new BookError('VALIDATION', `неверный адрес: ${s}`);
  const a = parseCell(parts[0]);
  if (parts.length === 1) return { sheet, from: a, to: a, isRange: false };
  const b = parseCell(parts[1]);
  return {
    sheet,
    from: { row: Math.min(a.row, b.row), col: Math.min(a.col, b.col) },
    to: { row: Math.max(a.row, b.row), col: Math.max(a.col, b.col) },
    isRange: true,
  };
}

export function formatOpAddress(sheet, from, to, isRange = false) {
  const head = `${formatSheetName(sheet)}!`;
  if (!isRange || (from.row === to.row && from.col === to.col)) return `${head}${cellName(from)}`;
  return `${head}${cellName(from)}:${cellName(to)}`;
}

export function formatNameRef(sheet, from, to, isRange = false) {
  if (!sheet) return '#REF!';
  const head = `${formatSheetName(sheet)}!`;
  const a = { row: Math.min(from.row, to.row), col: Math.min(from.col, to.col) };
  const b = { row: Math.max(from.row, to.row), col: Math.max(from.col, to.col) };
  if (!isRange || (a.row === b.row && a.col === b.col)) return `${head}${cellNameAbs(a)}`;
  return `${head}${cellNameAbs(a)}:${cellNameAbs(b)}`;
}

export function compareCells(a, b) {
  const x = parseCell(a);
  const y = parseCell(b);
  return x.row - y.row || x.col - y.col;
}
