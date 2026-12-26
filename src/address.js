import { codePointLength } from './decimal.js';
import { BookError } from './errors.js';

export const MAX_ROW = 100000;
export const MAX_COL = 702; // ZZ

const IDENT_RE = /^[\p{L}_][\p{L}0-9_]*$/u;
const ADDR_LIKE_RE = /^[A-Za-z]{1,3}[0-9]+$/;
const CTRL_RE = /[\u0000-\u001f]/;
const CELL_PART_RE = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9][0-9]*)$/;
const COL_NAME_RE = /^[A-Za-z]{1,2}$/;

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
  for (let i = 0; i < name.length; i++) {
    n = n * 26 + (name.charCodeAt(i) - 64);
  }
  return n;
}

export function parseColName(str, errorCode = 'VALIDATION') {
  if (typeof str !== 'string' || !COL_NAME_RE.test(str)) {
    throw new BookError(errorCode, `неверный столбец: ${str}`);
  }
  const col = colNumber(str.toUpperCase());
  if (col < 1 || col > MAX_COL) {
    throw new BookError(errorCode, `столбец за краем листа: ${str}`);
  }
  return col;
}

/** Идентификатор: буква Unicode или _, затем буквы/цифры/_, но не похожее на адрес (1-3 лат. буквы + цифры). */
export function isIdentifier(s) {
  return typeof s === 'string' && IDENT_RE.test(s) && !ADDR_LIKE_RE.test(s);
}

/** Имя диапазона: идентификатор, но не TRUE и не FALSE (в любом регистре). */
export function isValidName(s) {
  if (!isIdentifier(s)) return false;
  const up = s.toUpperCase();
  return up !== 'TRUE' && up !== 'FALSE';
}

/** Имя листа: 1..64 символа Unicode без U+0000..U+001F. */
export function isValidSheetName(s) {
  if (typeof s !== 'string' || CTRL_RE.test(s)) return false;
  const len = codePointLength(s);
  return len >= 1 && len <= 64;
}

/** Каноническая запись имени листа в ссылке: в апострофах только если не идентификатор. */
export function formatSheetName(name) {
  return isIdentifier(name) ? name : `'${name.replaceAll("'", "''")}'`;
}

export function cellKey(r, c) {
  return r * 1024 + c;
}

export function parseCellPart(str, { allowDollar = false, errorCode = 'VALIDATION' } = {}) {
  if (typeof str !== 'string') throw new BookError(errorCode, 'адрес должен быть строкой');
  const m = CELL_PART_RE.exec(str);
  if (!m) throw new BookError(errorCode, `неверный адрес: ${str}`);
  const cAbs = m[1] === '$';
  const rAbs = m[3] === '$';
  if (!allowDollar && (cAbs || rAbs)) {
    throw new BookError(errorCode, `символ $ недопустим в адресе операции: ${str}`);
  }
  const c = colNumber(m[2].toUpperCase());
  const r = Number(m[4]);
  if (!Number.isSafeInteger(r) || r < 1 || r > MAX_ROW || c < 1 || c > MAX_COL) {
    throw new BookError(errorCode, `адрес за краем листа: ${str}`);
  }
  return { r, c, rAbs, cAbs };
}

/** 'B7' -> { row: 7, col: 2 } (совместимость с render.js и csv.js). */
export function parseCell(addr) {
  const { r, c } = parseCellPart(addr, { allowDollar: true, errorCode: 'VALIDATION' });
  return { row: r, col: c };
}

export const cellName = ({ row, col }) => colName(col) + row;

export function formatCellPart({ r, c, rAbs = false, cAbs = false }, { forceDollar = false, forceNoDollar = false } = {}) {
  const ca = forceNoDollar ? false : (forceDollar ? true : cAbs);
  const ra = forceNoDollar ? false : (forceDollar ? true : rAbs);
  return `${ca ? '$' : ''}${colName(c)}${ra ? '$' : ''}${r}`;
}

/** Перестановка углов диапазона в левый-верхний:правый-нижний с сохранением $ при своей координате. */
export function normalizeRangeCorners(a, b) {
  let c1 = a.c;
  let c1Abs = a.cAbs;
  let c2 = b.c;
  let c2Abs = b.cAbs;
  if (c1 > c2) {
    [c1, c2] = [c2, c1];
    [c1Abs, c2Abs] = [c2Abs, c1Abs];
  }
  let r1 = a.r;
  let r1Abs = a.rAbs;
  let r2 = b.r;
  let r2Abs = b.rAbs;
  if (r1 > r2) {
    [r1, r2] = [r2, r1];
    [r1Abs, r2Abs] = [r2Abs, r1Abs];
  }
  return { r1, c1, r2, c2, r1Abs, c1Abs, r2Abs, c2Abs };
}

/** Разбор префикса листа `Лист!` или `'Мой лист'!` в начале строки. */
export function parseSheetPrefix(s, errorCode = 'VALIDATION') {
  if (typeof s !== 'string' || s.length < 2) {
    throw new BookError(errorCode, `неверный адрес: ${s}`);
  }
  if (s[0] === "'") {
    let i = 1;
    let sheet = '';
    while (i < s.length) {
      if (s[i] === "'") {
        if (s[i + 1] === "'") {
          sheet += "'";
          i += 2;
          continue;
        }
        if (s[i + 1] !== '!') throw new BookError(errorCode, `неверный адрес: ${s}`);
        if (!isValidSheetName(sheet)) throw new BookError(errorCode, `неверное имя листа: ${sheet}`);
        return { sheet, rest: s.slice(i + 2) };
      }
      sheet += s[i];
      i++;
    }
    throw new BookError(errorCode, `незакрытый апостроф в адресе: ${s}`);
  }
  const bang = s.indexOf('!');
  if (bang < 1) throw new BookError(errorCode, `неверный адрес: ${s}`);
  const sheet = s.slice(0, bang);
  if (!isIdentifier(sheet) || !isValidSheetName(sheet)) {
    throw new BookError(errorCode, `неверное имя листа без апострофов: ${sheet}`);
  }
  return { sheet, rest: s.slice(bang + 1) };
}

/** Разбор ссылки операции или имени (`Sheet1!A1` или `Sheet1!A1:B2`). */
export function parseQualifiedRef(s, { allowRange = false, allowDollar = false, errorCode = 'VALIDATION' } = {}) {
  const { sheet, rest } = parseSheetPrefix(s, errorCode);
  const colon = rest.indexOf(':');
  if (colon === -1) {
    const cell = parseCellPart(rest, { allowDollar, errorCode });
    return { kind: 'cell', sheet, explicitSheet: true, ...cell };
  }
  if (!allowRange) {
    throw new BookError(errorCode, `диапазон здесь недопустим: ${s}`);
  }
  const from = parseCellPart(rest.slice(0, colon), { allowDollar, errorCode });
  const to = parseCellPart(rest.slice(colon + 1), { allowDollar, errorCode });
  return { kind: 'range', sheet, explicitSheet: true, ...normalizeRangeCorners(from, to) };
}

/** Каноническая запись ссылки или диапазона. */
export function formatRef(ref, opts = {}) {
  const prefix = ref.explicitSheet && ref.sheet !== null ? `${formatSheetName(ref.sheet)}!` : '';
  if (ref.kind === 'cell') {
    return prefix + formatCellPart(ref, opts);
  }
  const from = formatCellPart({ r: ref.r1, c: ref.c1, rAbs: ref.r1Abs, cAbs: ref.c1Abs }, opts);
  const to = formatCellPart({ r: ref.r2, c: ref.c2, rAbs: ref.r2Abs, cAbs: ref.c2Abs }, opts);
  return `${prefix}${from}:${to}`;
}

/** "Sheet1!B7" -> { sheet: 'Sheet1', addr: 'B7', r: 7, c: 2 }; без $. */
export function parseAddress(s) {
  const ref = parseQualifiedRef(s, { allowRange: false, allowDollar: false, errorCode: 'VALIDATION' });
  return { sheet: ref.sheet, addr: cellName({ row: ref.r, col: ref.c }), r: ref.r, c: ref.c };
}

/** Все адреса прямоугольника построчно (оставлено для обратной совместимости на переходном шаге). */
export function expandRange(from, to) {
  const a = parseCell(from);
  const b = parseCell(to);
  const out = [];
  for (let row = Math.min(a.row, b.row); row <= Math.max(a.row, b.row); row++) {
    for (let col = Math.min(a.col, b.col); col <= Math.max(a.col, b.col); col++) {
      out.push(cellName({ row, col }));
    }
  }
  return out;
}

export function compareCells(a, b) {
  const x = parseCell(a);
  const y = parseCell(b);
  return x.row - y.row || x.col - y.col;
}
