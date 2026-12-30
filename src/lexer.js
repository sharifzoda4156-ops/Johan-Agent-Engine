import { BookError } from './errors.js';

const PATTERNS = [
  ['space', /\s+/y],
  ['number', /[0-9]+(\.[0-9]+)?/y],
  ['string', /"(?:[^"]|"")*"/y],
  ['quoted', /'(?:[^']|'')+'!/y],
  ['sheet', /[\p{L}_][\p{L}\p{Nd}_]*!/uy],
  ['cell', /\$?[A-Za-z]{1,3}\$?[0-9]+(?![\p{L}\p{Nd}_])/uy],
  ['word', /[\p{L}_][\p{L}\p{Nd}_]*/uy],
  ['error', /#REF!/y],
  ['symbol', /<>|<=|>=|[=<>&+\-*/(),:]/y],
];

/** Режет формулу (без ведущего `=`) на лексемы { type, text }. */
export function tokenize(src) {
  const out = [];
  let pos = 0;
  outer: while (pos < src.length) {
    for (const [type, re] of PATTERNS) {
      re.lastIndex = pos;
      const m = re.exec(src);
      if (!m) continue;
      pos += m[0].length;
      if (type !== 'space') out.push({ type, text: m[0] });
      continue outer;
    }
    throw new BookError('BAD_FORMULA', `непонятный символ в позиции ${pos + 1}`);
  }
  return out;
}
