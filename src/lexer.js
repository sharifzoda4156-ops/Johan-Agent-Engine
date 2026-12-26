import { BookError } from './errors.js';
import { isIdentifier, isSheetName } from './address.js';

const isStartIdent = /[\p{L}_]/u;
const isContIdent = /[\p{L}\p{N}_]/u;
const WS = /\s+/uy;

function fail(msg) {
  throw new BookError('BAD_FORMULA', msg);
}

function readString(src, pos) {
  // pos указывает на открывающую кавычку
  let i = pos + 1;
  let out = '';
  while (i < src.length) {
    if (src[i] === '"') {
      if (src[i + 1] === '"') {
        out += '"';
        i += 2;
      } else {
        return { value: out, next: i + 1 };
      }
    } else {
      out += src[i];
      i++;
    }
  }
  return fail('незакрытая строка');
}

function readQuotedSheet(src, pos) {
  let i = pos + 1;
  let out = '';
  while (i < src.length) {
    if (src[i] === "'") {
      if (src[i + 1] === "'") {
        out += "'";
        i += 2;
      } else {
        i++;
        if (src[i] !== '!') fail('ожидалось ! после имени листа');
        return { value: out, next: i + 1 };
      }
    } else {
      out += src[i];
      i++;
    }
  }
  return fail('незакрытое имя листа');
}

function parseCellToken(text) {
  const m = /^(\$?)([A-Za-z]+)(\$?)([0-9]+)$/.exec(text);
  if (!m) fail(`неверный адрес: ${text}`);
  const letters = m[2].toUpperCase();
  if (letters.length > 2) fail(`адрес за краем листа: ${text}`);
  let col = 0;
  for (const ch of letters) col = col * 26 + ch.charCodeAt(0) - 64;
  const row = Number(m[4]);
  if (col < 1 || col > 702 || row < 1 || row > 100000) fail(`адрес за краем листа: ${text}`);
  return { col, row, colAbs: m[1] === '$', rowAbs: m[3] === '$' };
}

/** Режет формулу (без ведущего `=`) на лексемы. */
export function tokenize(src) {
  const out = [];
  let pos = 0;
  while (pos < src.length) {
    WS.lastIndex = pos;
    const ws = WS.exec(src);
    if (ws) {
      pos += ws[0].length;
      continue;
    }
    const ch = src[pos];
    // Числа
    if (ch >= '0' && ch <= '9') {
      const re = /[0-9]+(?:\.[0-9]+)?/y;
      re.lastIndex = pos;
      const m = re.exec(src);
      out.push({ type: 'number', text: m[0] });
      pos += m[0].length;
      continue;
    }
    // Строки
    if (ch === '"') {
      const r = readString(src, pos);
      out.push({ type: 'string', value: r.value, text: src.slice(pos, r.next) });
      pos = r.next;
      continue;
    }
    // Имя листа в апострофах
    if (ch === "'") {
      const r = readQuotedSheet(src, pos);
      if (!isSheetName(r.value)) fail(`неверное имя листа: ${r.value}`);
      out.push({ type: 'sheet', name: r.value, text: src.slice(pos, r.next) });
      pos = r.next;
      continue;
    }
    // Адрес с $
    if (ch === '$') {
      const re = /\$?[A-Za-z]+\$?[0-9]+/y;
      re.lastIndex = pos;
      const m = re.exec(src);
      if (!m) fail(`непонятный символ в позиции ${pos + 1}`);
      const end = pos + m[0].length;
      if (end < src.length && (isContIdent.test(src[end]) || src[end] === '$')) {
        fail(`неверный адрес в позиции ${pos + 1}`);
      }
      out.push({ type: 'cell', cell: parseCellToken(m[0]), text: m[0] });
      pos = end;
      continue;
    }
    // Ошибка #REF!
    if (ch === '#') {
      if (src.startsWith('#REF!', pos)) {
        out.push({ type: 'error', text: '#REF!' });
        pos += 5;
        continue;
      }
      fail(`непонятный символ в позиции ${pos + 1}`);
    }
    // Идентификатор / имя листа / адрес
    const cp = src.codePointAt(pos);
    const cpChar = String.fromCodePoint(cp);
    if (isStartIdent.test(cpChar)) {
      const re = /[\p{L}_][\p{L}\p{N}_]*/uy;
      re.lastIndex = pos;
      const m = re.exec(src);
      if (!m) fail(`непонятный символ в позиции ${pos + 1}`);
      const ident = m[0];
      let end = pos + ident.length;
      if (src[end] === '!') {
        if (!isIdentifier(ident)) fail(`имя листа нужно писать в апострофах: ${ident}`);
        if (!isSheetName(ident)) fail(`неверное имя листа: ${ident}`);
        out.push({ type: 'sheet', name: ident, text: `${ident}!` });
        pos = end + 1;
        continue;
      }
      if (/^[A-Za-z]{1,3}$/.test(ident) && src[end] === '$') {
        const rowRe = /\$[0-9]+/y;
        rowRe.lastIndex = end;
        const rm = rowRe.exec(src);
        if (rm) {
          const cellText = ident + rm[0];
          const cellEnd = end + rm[0].length;
          if (cellEnd < src.length && (isContIdent.test(src[cellEnd]) || src[cellEnd] === '$')) {
            fail(`неверный адрес в позиции ${pos + 1}`);
          }
          out.push({ type: 'cell', cell: parseCellToken(cellText), text: cellText });
          pos = cellEnd;
          continue;
        }
      }
      if (/^[A-Za-z]{1,3}[0-9]+$/.test(ident)) {
        out.push({ type: 'cell', cell: parseCellToken(ident), text: ident });
        pos = end;
        continue;
      }
      if (src[end] !== '(' && (ident.toUpperCase() === 'TRUE' || ident.toUpperCase() === 'FALSE')) {
        out.push({ type: 'bool', value: ident.toUpperCase() === 'TRUE', text: ident });
        pos = end;
        continue;
      }
      out.push({ type: 'word', text: ident });
      pos = end;
      continue;
    }
    // Символы
    const two = src.slice(pos, pos + 2);
    if (two === '<>' || two === '<=' || two === '>=') {
      out.push({ type: 'symbol', text: two });
      pos += 2;
      continue;
    }
    if ('=<>+-*/&(),:'.includes(ch)) {
      out.push({ type: 'symbol', text: ch });
      pos += 1;
      continue;
    }
    fail(`непонятный символ в позиции ${pos + 1}`);
  }
  return out;
}
