import { BookError } from './errors.js';
import { isSheetName, parseCellSpec } from './address.js';
import { parseDecimalRaw } from './decimal.js';

const ID_START = /^[\p{L}_]$/u;
const ID_PART = /^[\p{L}\p{Nd}_]$/u;
const WS = /^\s$/u;

function charAt(src, pos) {
  const cp = src.codePointAt(pos);
  if (cp === undefined) return '';
  return String.fromCodePoint(cp);
}

export function tokenize(src) {
  const out = [];
  let pos = 0;
  while (pos < src.length) {
    const ch = charAt(src, pos);
    if (WS.test(ch)) {
      pos += ch.length;
      continue;
    }
    if (ch === '"') {
      pos += 1;
      let value = '';
      let closed = false;
      while (pos < src.length) {
        const c = src[pos];
        if (c === '"') {
          if (src[pos + 1] === '"') {
            value += '"';
            pos += 2;
          } else {
            pos += 1;
            closed = true;
            break;
          }
        } else {
          value += c;
          pos += 1;
        }
      }
      if (!closed) throw new BookError('BAD_FORMULA', 'незакрытая строка');
      out.push({ type: 'string', value });
      continue;
    }
    if (ch === "'") {
      pos += 1;
      let name = '';
      let closed = false;
      while (pos < src.length) {
        if (src[pos] === "'") {
          if (src[pos + 1] === "'") {
            name += "'";
            pos += 2;
          } else {
            pos += 1;
            closed = true;
            break;
          }
        } else {
          const c = charAt(src, pos);
          name += c;
          pos += c.length;
        }
      }
      if (!closed) throw new BookError('BAD_FORMULA', 'незакрытое имя листа');
      if (!isSheetName(name)) throw new BookError('BAD_FORMULA', 'неверное имя листа');
      out.push({ type: 'quotedSheet', name });
      continue;
    }
    if (ch >= '0' && ch <= '9') {
      let start = pos;
      while (pos < src.length && src[pos] >= '0' && src[pos] <= '9') pos++;
      if (src[pos] === '.' && src[pos + 1] >= '0' && src[pos + 1] <= '9') {
        pos++;
        while (pos < src.length && src[pos] >= '0' && src[pos] <= '9') pos++;
      }
      const text = src.slice(start, pos);
      const n = parseDecimalRaw(text);
      if (n === null || n <= -(10n ** 30n) || n >= 10n ** 30n) {
        throw new BookError('BAD_FORMULA', 'число вне предела');
      }
      out.push({ type: 'number', value: n });
      continue;
    }
    if (ch === '#') {
      if (src.slice(pos, pos + 5).toUpperCase() === '#REF!') {
        out.push({ type: 'error', code: '#REF!' });
        pos += 5;
        continue;
      }
      throw new BookError('BAD_FORMULA', 'неизвестная ошибка');
    }
    const two = src.slice(pos, pos + 2);
    if (two === '<>' || two === '<=' || two === '>=') {
      out.push({ type: 'symbol', text: two });
      pos += 2;
      continue;
    }
    if ('=<>+-*/&(),:!'.includes(ch)) {
      out.push({ type: 'symbol', text: ch });
      pos += ch.length;
      continue;
    }
    const isAsciiLetter = /^[A-Za-z]$/.test(ch);
    if (ch === '$' || isAsciiLetter) {
      const m = /^(\$?)([A-Za-z]{1,3})(\$?)([0-9]+)/.exec(src.slice(pos));
      if (m) {
        const end = pos + m[0].length;
        const next = charAt(src, end);
        const boundary = next === '' || !ID_PART.test(next);
        if (boundary) {
          const spec = parseCellSpec(m[0]);
          if (!spec || spec.outOfBounds) throw new BookError('BAD_FORMULA', 'адрес за краем листа');
          out.push({ type: 'cell', addr: spec.cell });
          pos = end;
          continue;
        }
      }
      if (ch === '$') throw new BookError('BAD_FORMULA', 'неверная ссылка');
    }
    if (ID_START.test(ch)) {
      let start = pos;
      let word = '';
      while (pos < src.length) {
        const c = charAt(src, pos);
        if (!ID_PART.test(c)) break;
        word += c;
        pos += c.length;
      }
      if (!word) throw new BookError('BAD_FORMULA', `непонятный символ в позиции ${start + 1}`);
      out.push({ type: 'word', text: word });
      continue;
    }
    throw new BookError('BAD_FORMULA', `непонятный символ в позиции ${pos + 1}`);
  }
  return out;
}
