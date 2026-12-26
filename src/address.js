import { BookError } from './errors.js';

export const MAX_ROW = 100000;
export const MAX_COL = 702; // ZZ

const ID_START = /^[\p{L}_]$/u;
const ID_PART = /^[\p{L}\p{Nd}_]$/u;

export function cpLength(s) {
  return [...s].length;
}

export function colName(col) {
  let s = '';
  let c = col;
  while (c > 0) {
    s = String.fromCharCode(65 + ((c - 1) % 26)) + s;
    c = Math.floor((c - 1) / 26);
  }
  return s;
}

export function colNumber(name) {
  if (!/^[A-Za-z]{1,3}$/.test(name)) return null;
  let n = 0;
  for (const ch of name.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64;
  if (n < 1 || n > MAX_COL) return null;
  return n;
}

export function isIdentifier(s) {
  if (typeof s !== 'string' || s.length === 0) return false;
  const cps = [...s];
  if (!ID_START.test(cps[0])) return false;
  for (let i = 1; i < cps.length; i++) if (!ID_PART.test(cps[i])) return false;
  if (/^[A-Za-z]{1,3}[0-9]+$/.test(s)) return false;
  return true;
}

export function isSheetName(s) {
  if (typeof s !== 'string') return false;
  const cps = [...s];
  if (cps.length < 1 || cps.length > 64) return false;
  for (const ch of cps) {
    const cp = ch.codePointAt(0);
    if (cp <= 0x1f) return false;
  }
  return true;
}

export function quoteSheet(name) {
  if (isIdentifier(name)) return name;
  return `'${name.replaceAll("'", "''")}'`;
}

export function makeCell(row, col, rowAbs = false, colAbs = false) {
  return { row, col, rowAbs, colAbs };
}

export function formatCellObj(a) {
  return `${a.colAbs ? '$' : ''}${colName(a.col)}${a.rowAbs ? '$' : ''}${a.row}`;
}

export function formatCellNoAbs(a) {
  return `${colName(a.col)}${a.row}`;
}

export function cellName(a) {
  if (typeof a === 'string') return a;
  return `${colName(a.col)}${a.row}`;
}

export function parseCell(addr) {
  if (typeof addr !== 'string' || addr.includes('$')) {
    throw new BookError('VALIDATION', `неверный адрес: ${addr}`);
  }
  const m = /^([A-Za-z]{1,3})([0-9]+)$/.exec(addr);
  if (!m) throw new BookError('VALIDATION', `неверный адрес: ${addr}`);
  const col = colNumber(m[1]);
  const row = Number(m[2]);
  if (col === null || !Number.isInteger(row) || row < 1 || row > MAX_ROW) {
    throw new BookError('VALIDATION', `адрес за краем листа: ${addr}`);
  }
  return { row, col };
}

export function parseCellSpec(text) {
  const m = /^(\$?)([A-Za-z]{1,3})(\$?)([0-9]+)$/.exec(text);
  if (!m) return null;
  const col = colNumber(m[2]);
  const row = Number(m[4]);
  if (col === null || !Number.isInteger(row) || row < 1 || row > MAX_ROW) return { outOfBounds: true };
  return { cell: makeCell(row, col, m[3] === '$', m[1] === '$') };
}

export function canonicalRange(from, to) {
  // Левый верхний : правый нижний. Каждая координата сохраняет свой $.
  const minRow = Math.min(from.row, to.row);
  const maxRow = Math.max(from.row, to.row);
  const minCol = Math.min(from.col, to.col);
  const maxCol = Math.max(from.col, to.col);
  let rowAbsMin;
  let rowAbsMax;
  let colAbsMin;
  let colAbsMax;
  if (from.row < to.row) {
    rowAbsMin = from.rowAbs;
    rowAbsMax = to.rowAbs;
  } else if (to.row < from.row) {
    rowAbsMin = to.rowAbs;
    rowAbsMax = from.rowAbs;
  } else if (from.col <= to.col) {
    rowAbsMin = from.rowAbs;
    rowAbsMax = to.rowAbs;
  } else {
    rowAbsMin = to.rowAbs;
    rowAbsMax = from.rowAbs;
  }
  if (from.col < to.col) {
    colAbsMin = from.colAbs;
    colAbsMax = to.colAbs;
  } else if (to.col < from.col) {
    colAbsMin = to.colAbs;
    colAbsMax = from.colAbs;
  } else if (from.row <= to.row) {
    colAbsMin = from.colAbs;
    colAbsMax = to.colAbs;
  } else {
    colAbsMin = to.colAbs;
    colAbsMax = from.colAbs;
  }
  return {
    from: { row: minRow, col: minCol, rowAbs: !!rowAbsMin, colAbs: !!colAbsMin },
    to: { row: maxRow, col: maxCol, rowAbs: !!rowAbsMax, colAbs: !!colAbsMax },
  };
}

export function compareAddrObj(a, b) {
  return a.row - b.row || a.col - b.col;
}

export function compareCells(a, b) {
  const x = parseCell(a);
  const y = parseCell(b);
  return x.row - y.row || x.col - y.col;
}

/** Адрес операции: Лист!A1, 'Мой лист'!A1:C3, без $. */
export function parseOpAddress(text, { range = true } = {}) {
  if (typeof text !== 'string' || text.length === 0) {
    throw new BookError('VALIDATION', 'адрес должен быть непустой строкой');
  }
  let i = 0;
  let sheet = '';
  if (text[0] === "'") {
    i = 1;
    let closed = false;
    while (i < text.length) {
      if (text[i] === "'") {
        if (text[i + 1] === "'") {
          sheet += "'";
          i += 2;
        } else {
          i += 1;
          closed = true;
          break;
        }
      } else {
        const cp = text.codePointAt(i);
        const ch = String.fromCodePoint(cp);
        sheet += ch;
        i += ch.length;
      }
    }
    if (!closed || text[i] !== '!') throw new BookError('VALIDATION', `неверный адрес: ${text}`);
    i += 1;
  } else {
    const bang = text.indexOf('!');
    if (bang < 1) throw new BookError('VALIDATION', `неверный адрес: ${text}`);
    sheet = text.slice(0, bang);
    if (!isIdentifier(sheet)) throw new BookError('VALIDATION', `неверное имя листа: ${sheet}`);
    i = bang + 1;
  }
  if (!isSheetName(sheet)) throw new BookError('VALIDATION', `неверное имя листа: ${sheet}`);
  const rest = text.slice(i);
  if (rest.includes('$')) throw new BookError('VALIDATION', `адрес операции без $: ${text}`);
  const parts = rest.split(':');
  if (parts.length > (range ? 2 : 1)) throw new BookError('VALIDATION', `неверный адрес: ${text}`);
  const fromParsed = parseCell(parts[0]);
  let toParsed = null;
  if (parts.length === 2) {
    if (!range) throw new BookError('VALIDATION', `ожидалась ячейка: ${text}`);
    toParsed = parseCell(parts[1]);
  }
  if (toParsed) {
    const c = canonicalRange(fromParsed, toParsed);
    return { sheet, from: c.from, to: c.to };
  }
  return { sheet, from: fromParsed, to: null };
}

export function formatOpAddress(sheet, from, to = null) {
  const prefix = `${quoteSheet(sheet)}!`;
  const a = formatCellNoAbs(from);
  return to ? `${prefix}${a}:${formatCellNoAbs(to)}` : `${prefix}${a}`;
}

export function formatNameRef(sheet, from, to = null) {
  const prefix = `${quoteSheet(sheet)}!`;
  const r = to ? canonicalRange(from, to) : { from, to: null };
  const ra = `$${colName(r.from.col)}$${r.from.row}`;
  if (!to) return prefix + ra;
  const rb = `$${colName(r.to.col)}$${r.to.row}`;
  return `${prefix}${ra}:${rb}`;
}

export function parseNameRef(text) {
  const { sheet, from, to } = parseOpAddress(text, { range: true });
  return { sheet, from, to };
}
