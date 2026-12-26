import { BookError } from './errors.js';
import {
  MAX_COL, MAX_ROW, colNumber, isIdentChar, isIdentifier, isLetter, validSheetName,
} from './address.js';
import { inLimit, parseDecimal } from './numbers.js';

const isAsciiLetter = (ch) => (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z');
const isAsciiDigit = (ch) => ch >= '0' && ch <= '9';

function scanIdent(src, pos) {
  let i = pos;
  while (i < src.length) {
    const ch = String.fromCodePoint(src.codePointAt(i));
    if (!isIdentChar(ch)) break;
    i += ch.length;
  }
  return i;
}

function cellAt(src, pos) {
  let i = pos;
  let colAbs = false;
  if (src[i] === '$') { colAbs = true; i++; }
  const letterStart = i;
  while (i < src.length && isAsciiLetter(src[i])) i++;
  const letters = src.slice(letterStart, i);
  if (letters.length < 1 || letters.length > 3) return null;
  let rowAbs = false;
  if (src[i] === '$') { rowAbs = true; i++; }
  const digitStart = i;
  while (i < src.length && isAsciiDigit(src[i])) i++;
  if (i === digitStart) return null;
  if (i < src.length && (isIdentChar(src[i]) || src[i] === '$')) return null;
  return {
    end: i, letters, rowText: src.slice(digitStart, i), colAbs, rowAbs,
  };
}

/** Режет формулу (без ведущего `=`) на лексемы. */
export function tokenize(src) {
  const out = [];
  let pos = 0;
  const n = src.length;
  while (pos < n) {
    const ch = src[pos];
    if (/\s/u.test(ch)) { pos++; continue; }

    if (ch === '"') {
      let i = pos + 1;
      let text = '';
      let closed = false;
      while (i < n) {
        if (src[i] === '"') {
          if (src[i + 1] === '"') { text += '"'; i += 2; continue; }
          closed = true; i++; break;
        }
        text += src[i]; i++;
      }
      if (!closed) throw new BookError('BAD_FORMULA', 'незакрытая строка');
      out.push({ type: 'string', value: text });
      pos = i;
      continue;
    }

    if (ch === "'") {
      let i = pos + 1;
      let name = '';
      let closed = false;
      while (i < n) {
        if (src[i] === "'") {
          if (src[i + 1] === "'") { name += "'"; i += 2; continue; }
          closed = true; i++; break;
        }
        name += src[i]; i++;
      }
      if (!closed || src[i] !== '!') throw new BookError('BAD_FORMULA', 'неверное имя листа в апострофах');
      if (!validSheetName(name)) throw new BookError('BAD_FORMULA', 'неверное имя листа');
      out.push({ type: 'sheet', value: name });
      pos = i + 1;
      continue;
    }

    if (ch === '#') {
      if (src.startsWith('#REF!', pos)) {
        out.push({ type: 'error', value: '#REF!' });
        pos += 5;
        continue;
      }
      throw new BookError('BAD_FORMULA', 'неизвестный код ошибки');
    }

    if (isAsciiDigit(ch)) {
      let i = pos;
      while (i < n && isAsciiDigit(src[i])) i++;
      if (src[i] === '.') {
        i++;
        const start = i;
        while (i < n && isAsciiDigit(src[i])) i++;
        if (i === start) throw new BookError('BAD_FORMULA', 'неверное число');
      }
      const raw = src.slice(pos, i);
      const value = parseDecimal(raw);
      if (value === null || !inLimit(value)) throw new BookError('BAD_FORMULA', 'число вне предела');
      out.push({ type: 'number', value });
      pos = i;
      continue;
    }

    if (ch === '$' || isAsciiLetter(ch)) {
      const cell = cellAt(src, pos);
      if (cell) {
        if (cell.rowText.length > 1 && cell.rowText[0] === '0') {
          throw new BookError('BAD_FORMULA', 'неверный адрес');
        }
        const row = Number(cell.rowText);
        const col = colNumber(cell.letters);
        if (!(row >= 1 && row <= MAX_ROW) || !(col >= 1 && col <= MAX_COL)) {
          throw new BookError('BAD_FORMULA', 'адрес за краем листа');
        }
        out.push({
          type: 'cell', row, col, colAbs: cell.colAbs, rowAbs: cell.rowAbs,
        });
        pos = cell.end;
        continue;
      }
      if (ch === '$') throw new BookError('BAD_FORMULA', 'неверный адрес');
      const i = scanIdent(src, pos);
      const word = src.slice(pos, i);
      if (src[i] === '!') {
        if (!isIdentifier(word) || !validSheetName(word)) {
          throw new BookError('BAD_FORMULA', 'неверное имя листа');
        }
        out.push({ type: 'sheet', value: word });
        pos = i + 1;
        continue;
      }
      out.push({ type: 'word', value: word });
      pos = i;
      continue;
    }

    const firstChar = String.fromCodePoint(src.codePointAt(pos));
    if (firstChar === '_' || isLetter(firstChar)) {
      const i = scanIdent(src, pos);
      const word = src.slice(pos, i);
      if (src[i] === '!') {
        if (!isIdentifier(word) || !validSheetName(word)) {
          throw new BookError('BAD_FORMULA', 'неверное имя листа');
        }
        out.push({ type: 'sheet', value: word });
        pos = i + 1;
        continue;
      }
      out.push({ type: 'word', value: word });
      pos = i;
      continue;
    }

    const two = src.slice(pos, pos + 2);
    if (two === '<>' || two === '<=' || two === '>=') {
      out.push({ type: 'symbol', value: two });
      pos += 2;
      continue;
    }
    if ('=<>&+-*/(),:'.includes(ch)) {
      out.push({ type: 'symbol', value: ch });
      pos++;
      continue;
    }
    throw new BookError('BAD_FORMULA', `непонятный символ в позиции ${pos + 1}`);
  }
  return out;
}
