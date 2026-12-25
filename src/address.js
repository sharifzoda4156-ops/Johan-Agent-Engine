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

export const cellName = ({ row, col }) => colName(col) + row;

/** 'B7' или '$B$7' -> { row, col, absRow, absCol } (допускается регистр; вне края — ошибка code). */
export function parseCellParts(addr, code = 'VALIDATION') {
  const m = /^(\$?)([A-Za-z]{1,3})(\$?)([0-9]+)$/.exec(String(addr));
  if (!m) throw new BookError(code, `неверный адрес: ${addr}`);
  const row = Number(m[4]);
  const col = colNumber(m[2].toUpperCase());
  if (!/^[1-9][0-9]{0,5}$/.test(m[4]) || row > MAX_ROW || col > MAX_COL) throw new BookError(code, `адрес за краем листа: ${addr}`);
  return { row, col, absRow: m[3] === '$', absCol: m[1] === '$' };
}

/** 'B7' -> { row: 7, col: 2 } */
export function parseCell(addr, code = 'VALIDATION') {
  const { row, col } = parseCellParts(addr, code);
  return { row, col };
}

/** 'Лист!B7' -> { sheet: 'Лист', addr: 'B7' }; имя листа без апострофов, если их нет. */
export function parseAddress(s) {
  if (typeof s !== 'string') throw new BookError('VALIDATION', 'адрес должен быть строкой');
  const i = s.lastIndexOf('!');
  if (i < 1) throw new BookError('VALIDATION', `неверный адрес: ${s}`);
  let sheet = s.slice(0, i);
  if (sheet[0] === "'" && sheet.length > 1 && sheet.at(-1) === "'") sheet = sheet.slice(1, -1).replaceAll("''", "'");
  const { row, col } = parseCell(s.slice(i + 1));
  return { sheet, addr: cellName({ row, col }) };
}

export const isIdent = (s) => /^[\p{L}_][\p{L}\p{N}_]*$/u.test(s);
export const isCellLike = (s) => /^[A-Za-z]{1,3}[0-9]+$/.test(s);

/** Можно ли писать имя листа без апострофов. */
export const sheetNeedsQuotes = (name) => !isIdent(name) || isCellLike(name) || /^(true|false)$/i.test(name);

/** Имя листа как в тексте: в апострофах, только если без них нельзя (апостроф удваивается). */
export function sheetText(name) {
  if (!sheetNeedsQuotes(name)) return name;
  return `'${name.replaceAll("'", "''")}'`;
}

export function compareCells(a, b) {
  const x = typeof a === 'string' ? parseCell(a) : a;
  const y = typeof b === 'string' ? parseCell(b) : b;
  return x.row - y.row || x.col - y.col;
}

/** Нормализация прямоугольника из двух углов. */
export function rectangle(a, b) {
  return {
    r1: Math.min(a.row, b.row), r2: Math.max(a.row, b.row),
    c1: Math.min(a.col, b.col), c2: Math.max(a.col, b.col),
  };
}

export const inRect = (cell, rect) => cell.row >= rect.r1 && cell.row <= rect.r2 && cell.col >= rect.c1 && cell.col <= rect.c2;

/** Все адреса прямоугольника построчно (для маленьких прямоугольников). */
export function expandRange(from, to) {
  const a = parseCell(from);
  const b = parseCell(to);
  const out = [];
  for (let row = Math.min(a.row, b.row); row <= Math.max(a.row, b.row); row++) {
    for (let col = Math.min(a.col, b.col); col <= Math.max(a.col, b.col); col++) out.push(cellName({ row, col }));
  }
  return out;
}
