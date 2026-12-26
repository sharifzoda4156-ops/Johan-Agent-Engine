import { BookError } from './errors.js';

const IDENT_RE = /^[\p{L}_][\p{L}\p{N}_]*/u;
const ADDR_RE = /^\$?[A-Za-z]{1,3}\$?[0-9]+/;
const ERROR_RE = /^#[A-Z0-9_/]+!/;
const NUMBER_RE = /^[0-9]+(\.[0-9]+)?/;
const SYMBOLS = ['<=', '>=', '<>', '=', '<', '>', '&', '+', '-', '*', '/', '(', ')', ',', ':', '!'];

const isNameChar = (ch) => ch !== undefined && /[\p{L}\p{N}_]/u.test(ch);
const isCellLike = (s) => /^[A-Za-z]{1,3}[0-9]+$/.test(s); // без $ (это только про «слово из букв и цифр»)

/**
 * Режет формулу (без ведущего `=`) на лексемы { type, text }:
 * string, quoted (имя листа в апострофах), sheet (имя листа без апострофов), cell,
 * word (идентификатор), number, error, symbol.
 */
export function tokenize(src) {
  const out = [];
  let pos = 0;
  const bad = (why) => { throw new BookError('BAD_FORMULA', `${why} в позиции ${pos + 1}`); };
  while (pos < src.length) {
    const ch = src[pos];
    if (/\s/.test(ch)) { pos++; continue; }
    if (ch === '"' || ch === "'") {
      let i = pos + 1;
      let text = '';
      for (;;) {
        if (i >= src.length) bad('незакрытая строка');
        if (src[i] === ch) {
          if (src[i + 1] === ch) { text += ch; i += 2; continue; }
          i++;
          break;
        }
        text += src[i++];
      }
      if (ch === '"') { out.push({ type: 'string', text }); pos = i; continue; }
      if (src[i] !== '!') bad('ожидалось «!» после имени листа');
      out.push({ type: 'quoted', text });
      pos = i + 1;
      continue;
    }
    const rest = src.slice(pos);
    if (ch === '#') {
      const m = ERROR_RE.exec(rest);
      if (!m) bad('непонятная ошибка');
      out.push({ type: 'error', text: m[0] });
      pos += m[0].length;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const m = NUMBER_RE.exec(rest);
      if (isNameChar(src[pos + m[0].length])) bad('непонятное число');
      out.push({ type: 'number', text: m[0] });
      pos += m[0].length;
      continue;
    }
    if (/\$|\p{L}|_/u.test(ch)) {
      const addr = ADDR_RE.exec(rest);
      // Адрес — если после него не буква/цифра/подчёркивание; иначе это слово (A1x, x1!) или имя листа (x1!A1)
      if (addr) {
        const after = src[pos + addr[0].length];
        if (!isNameChar(after)) {
          out.push({ type: 'cell', text: addr[0] });
          pos += addr[0].length;
          continue;
        }
        if (after === '!') {
          out.push({ type: 'sheet', text: addr[0] });
          pos += addr[0].length + 1;
          continue;
        }
      }
      const ident = IDENT_RE.exec(rest);
      if (!ident) bad('непонятный символ');
      const word = ident[0];
      const tail = src[pos + word.length];
      if (tail === '!') { out.push({ type: 'sheet', text: word }); pos += word.length + 1; continue; }
      if (isCellLike(word)) { out.push({ type: 'cell', text: word }); } // «похожее на адрес» слово
      else out.push({ type: 'word', text: word });
      pos += word.length;
      continue;
    }
    const sym = SYMBOLS.find((s) => rest.startsWith(s));
    if (sym) { out.push({ type: 'symbol', text: sym }); pos += sym.length; continue; }
    bad('непонятный символ');
  }
  return out;
}
