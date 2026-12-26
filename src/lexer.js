import { isIdentifier, isValidSheetName, parseCellPart } from './address.js';
import { codePointLength, parseDecimalString } from './decimal.js';
import { BookError } from './errors.js';

export const MAX_FORMULA_LEN = 8192;

const SPACE_RE = /\s+/uy;
const NUMBER_RE = /[0-9]+(?:\.[0-9]+)?/uy;
const STRING_RE = /"(?:[^"]|"")*"/uy;
const QUOTED_SHEET_RE = /'(?:[^']|'')+'!/uy;
const IDENT_SHEET_RE = /[\p{L}_][\p{L}0-9_]*!/uy;
const CELL_RE = /\$?[A-Za-z]{1,3}\$?[0-9]+(?![\p{L}0-9_])/uy;
const WORD_RE = /[\p{L}_][\p{L}0-9_]*/uy;
const ERROR_RE = /#REF!/uy;
const SYMBOL_RE = /<>|<=|>=|[=<>&+\-*/(),:]/uy;

/**
 * Разбивает формулу (начинающуюся с `=`) на токены.
 * Проверяет лимит длины (8192 символа Unicode), корректность чисел, строк, имён листов и адресов.
 */
export function tokenize(formula) {
  if (typeof formula !== 'string' || formula[0] !== '=') {
    throw new BookError('BAD_FORMULA', 'формула должна начинаться с =');
  }
  if (codePointLength(formula) > MAX_FORMULA_LEN) {
    throw new BookError('BAD_FORMULA', `формула длиннее ${MAX_FORMULA_LEN} символов`);
  }

  const src = formula.slice(1);
  const out = [];
  let pos = 0;

  while (pos < src.length) {
    SPACE_RE.lastIndex = pos;
    let m = SPACE_RE.exec(src);
    if (m) {
      pos += m[0].length;
      continue;
    }

    NUMBER_RE.lastIndex = pos;
    m = NUMBER_RE.exec(src);
    if (m) {
      const dec = parseDecimalString(m[0], { allowSign: false });
      if (!dec.ok) throw new BookError('BAD_FORMULA', `число вне предела: ${m[0]}`);
      out.push({ type: 'number', text: m[0], value: dec.value });
      pos += m[0].length;
      continue;
    }

    STRING_RE.lastIndex = pos;
    m = STRING_RE.exec(src);
    if (m) {
      const inner = m[0].slice(1, -1).replaceAll('""', '"');
      out.push({ type: 'string', text: m[0], value: inner });
      pos += m[0].length;
      continue;
    }

    QUOTED_SHEET_RE.lastIndex = pos;
    m = QUOTED_SHEET_RE.exec(src);
    if (m) {
      const sheet = m[0].slice(1, -2).replaceAll("''", "'");
      if (!isValidSheetName(sheet)) {
        throw new BookError('BAD_FORMULA', `неверное имя листа: ${sheet}`);
      }
      out.push({ type: 'sheet', text: m[0], sheet });
      pos += m[0].length;
      continue;
    }

    IDENT_SHEET_RE.lastIndex = pos;
    m = IDENT_SHEET_RE.exec(src);
    if (m) {
      const sheet = m[0].slice(0, -1);
      if (!isIdentifier(sheet) || !isValidSheetName(sheet)) {
        throw new BookError('BAD_FORMULA', `неверное имя листа без апострофов: ${sheet}`);
      }
      out.push({ type: 'sheet', text: m[0], sheet });
      pos += m[0].length;
      continue;
    }

    CELL_RE.lastIndex = pos;
    m = CELL_RE.exec(src);
    if (m) {
      const cell = parseCellPart(m[0], { allowDollar: true, errorCode: 'BAD_FORMULA' });
      out.push({ type: 'cell', text: m[0], cell });
      pos += m[0].length;
      continue;
    }

    WORD_RE.lastIndex = pos;
    m = WORD_RE.exec(src);
    if (m) {
      out.push({ type: 'word', text: m[0] });
      pos += m[0].length;
      continue;
    }

    ERROR_RE.lastIndex = pos;
    m = ERROR_RE.exec(src);
    if (m) {
      out.push({ type: 'error', text: m[0] });
      pos += m[0].length;
      continue;
    }

    SYMBOL_RE.lastIndex = pos;
    m = SYMBOL_RE.exec(src);
    if (m) {
      out.push({ type: 'symbol', text: m[0] });
      pos += m[0].length;
      continue;
    }

    throw new BookError('BAD_FORMULA', `непонятный символ в позиции ${pos + 2}`);
  }

  return out;
}
