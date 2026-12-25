// Язык формул: разбор в дерево и канонический текст по дереву.
//
// Узлы: num{v}, str{v}, bool{v}, err, name{name}, paren{x}, un{op,x},
// bin{first, rest: [[op, x]]} — цепочка операторов одного приоритета слева направо,
// call{name, args}, ref{sheet, a, b}: sheet — имя или null, a и b — {r, c, ar, ac}
// (b === null у ссылки на одну ячейку, ar и ac — знаки `$`).
import { colName, colNumber, insideSheet } from './coords.js';
import { formatDecimal, parseDecimal } from './decimal.js';
import { BookError } from './errors.js';

export const MAX_LENGTH = 8192;
export const MAX_DEPTH = 64;

export const ARITY = {
  SUM: [1], MIN: [1], MAX: [1], AVERAGE: [1], COUNT: [1], AND: [1], OR: [1], CONCAT: [1],
  IF: [2, 3], IFERROR: [2, 2], NOT: [1, 1], ROUND: [1, 2], ABS: [1, 1], LEN: [1, 1],
  SUMIF: [2, 3], MATCH: [2, 2], INDEX: [2, 3],
};

const IDENTIFIER = /^[\p{L}_][\p{L}\p{Nd}_]*$/u;
const ADDRESS_LIKE = /^[A-Za-z]{1,3}[0-9]+$/;
const BOOLEAN = /^(true|false)$/i;

export const isIdentifier = (s) => IDENTIFIER.test(s) && !ADDRESS_LIKE.test(s);
export const isRangeName = (s) => typeof s === 'string' && isIdentifier(s) && !BOOLEAN.test(s);
export const isSheetName = (s) => typeof s === 'string' && s.isWellFormed()
  && /^[^\u0000-\u001f]{1,64}$/u.test(s);

export const quoteSheet = (name) => (isIdentifier(name) ? name : `'${name.replaceAll("'", "''")}'`);

// ---- лексемы

const PATTERNS = [
  ['space', /\s+/y],
  ['num', /[0-9]+(?:\.[0-9]+)?/y],
  ['str', /"(?:[^"]|"")*"/y],
  ['quoted', /'(?:[^']|'')*'!/y],
  ['cell', /\$?[A-Za-z]{1,3}\$?[0-9]+(?![\p{L}\p{Nd}_])/uy],
  ['word', /[\p{L}_][\p{L}\p{Nd}_]*/uy],
  ['err', /#REF!/y],
  ['symbol', /<>|<=|>=|[=<>&+\-*/(),:!]/y],
];

const bad = (message) => new BookError('BAD_FORMULA', message);

function tokenize(src, pos) {
  const out = [];
  outer: while (pos < src.length) {
    for (const [type, re] of PATTERNS) {
      re.lastIndex = pos;
      const m = re.exec(src);
      if (!m) continue;
      pos += m[0].length;
      if (type !== 'space') out.push({ type, text: m[0], end: pos, start: pos - m[0].length });
      continue outer;
    }
    throw bad(`непонятный символ в позиции ${pos + 1}`);
  }
  return out;
}

/** '$B7' -> {r, c, ar, ac}; null, если за краем листа. */
export function parseCorner(text) {
  const m = /^(\$?)([A-Za-z]{1,3})(\$?)([0-9]+)$/.exec(text);
  if (!m) return null;
  const corner = { r: Number(m[4]), c: colNumber(m[2]), ar: m[3] === '$', ac: m[1] === '$' };
  return insideSheet(corner.r, corner.c) ? corner : null;
}

/** Переставляет углы в «левый верхний : правый нижний»; `$` остаётся при своей координате. */
export function orderCorners(a, b) {
  const [top, bottom] = a.r <= b.r ? [a, b] : [b, a];
  const [left, right] = a.c <= b.c ? [a, b] : [b, a];
  return [
    { r: top.r, ar: top.ar, c: left.c, ac: left.ac },
    { r: bottom.r, ar: bottom.ar, c: right.c, ac: right.ac },
  ];
}

// ---- разбор

const LEVELS = [['=', '<>', '<', '<=', '>', '>='], ['&'], ['+', '-'], ['*', '/']];

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
    this.depth = 0;
  }

  get token() {
    return this.tokens[this.pos] ?? { type: 'end', text: '' };
  }

  is(text) {
    return this.token.type === 'symbol' && this.token.text === text;
  }

  eat(text) {
    if (!this.is(text)) throw bad(`ожидалось «${text}»`);
    this.pos++;
  }

  nest() {
    if (++this.depth > MAX_DEPTH) throw bad('слишком глубокая вложенность');
  }

  expression(level = 0) {
    if (level === LEVELS.length) return this.unary();
    const first = this.expression(level + 1);
    const rest = [];
    while (this.token.type === 'symbol' && LEVELS[level].includes(this.token.text)) {
      const op = this.token.text;
      this.pos++;
      rest.push([op, this.expression(level + 1)]);
    }
    return rest.length ? { t: 'bin', first, rest } : first;
  }

  unary() {
    if (!this.is('-') && !this.is('+')) return this.primary();
    const op = this.token.text;
    this.pos++;
    this.nest();
    const x = this.unary();
    this.depth--;
    return { t: 'un', op, x };
  }

  primary() {
    const { type, text } = this.token;
    this.pos++;
    switch (type) {
      case 'num': {
        const v = parseDecimal(text);
        if (v === null) throw bad('число вне предела');
        return { t: 'num', v };
      }
      case 'str':
        return { t: 'str', v: text.slice(1, -1).replaceAll('""', '"') };
      case 'err':
        return { t: 'err' };
      case 'quoted': {
        const sheet = text.slice(1, -2).replaceAll("''", "'");
        if (!isSheetName(sheet)) throw bad('неверное имя листа');
        return this.reference(sheet);
      }
      case 'cell':
        this.pos--;
        return this.reference(null);
      case 'word':
        return this.word(text);
      default:
        if (text !== '(') throw bad(text ? `неожиданное «${text}»` : 'формула оборвана');
        this.nest();
        const x = this.expression();
        this.eat(')');
        this.depth--;
        return { t: 'paren', x };
    }
  }

  word(text) {
    const previous = this.tokens[this.pos - 1];
    if (this.is('!') && this.token.start === previous.end) {
      if (!isIdentifier(text)) throw bad(`имя листа ${text} нужно взять в апострофы`);
      this.pos++;
      return this.reference(text);
    }
    if (this.is('(')) return this.call(text.toUpperCase());
    if (BOOLEAN.test(text)) return { t: 'bool', v: text.toUpperCase() === 'TRUE' };
    if (!isIdentifier(text)) throw bad(`неверный адрес ${text}`);
    return { t: 'name', name: text };
  }

  corner() {
    const { type, text } = this.token;
    const corner = type === 'cell' ? parseCorner(text) : null;
    if (!corner) throw bad(type === 'cell' ? `адрес за краем листа: ${text}` : 'ожидался адрес');
    this.pos++;
    return corner;
  }

  reference(sheet) {
    const from = this.corner();
    if (!this.is(':')) return { t: 'ref', sheet, a: from, b: null };
    this.pos++;
    const [a, b] = orderCorners(from, this.corner());
    return { t: 'ref', sheet, a, b };
  }

  call(name) {
    this.eat('(');
    this.nest();
    const args = [];
    if (!this.is(')')) {
      args.push(this.expression());
      while (this.is(',')) {
        this.pos++;
        args.push(this.expression());
      }
    }
    this.eat(')');
    this.depth--;
    const arity = Object.hasOwn(ARITY, name) ? ARITY[name] : null;
    if (arity && (args.length < arity[0] || args.length > (arity[1] ?? Infinity))) {
      throw bad(`неверное число аргументов ${name}`);
    }
    return { t: 'call', name, args };
  }
}

/** '=A1+1' -> дерево. Ограничение длины проверяет тот, кто принимает ввод. */
export function parse(formula) {
  const parser = new Parser(tokenize(formula, 1));
  const tree = parser.expression();
  if (parser.token.type !== 'end') throw bad('лишнее в конце формулы');
  return tree;
}

/** Разбор формулы, которую ввёл человек: с пределом длины. */
export function parseEntered(formula) {
  if (formula.length > MAX_LENGTH && [...formula].length > MAX_LENGTH) throw bad('формула слишком длинная');
  return parse(formula);
}

// ---- канонический текст

const cornerText = ({ r, c, ar, ac }) => `${ac ? '$' : ''}${colName(c)}${ar ? '$' : ''}${r}`;

export function refText({ sheet, a, b }) {
  const prefix = sheet === null ? '' : `${quoteSheet(sheet)}!`;
  return `${prefix}${cornerText(a)}${b ? `:${cornerText(b)}` : ''}`;
}

function write(node, out) {
  switch (node.t) {
    case 'num': out.push(formatDecimal(node.v)); break;
    case 'str': out.push(`"${node.v.replaceAll('"', '""')}"`); break;
    case 'bool': out.push(node.v ? 'TRUE' : 'FALSE'); break;
    case 'err': out.push('#REF!'); break;
    case 'name': out.push(node.name); break;
    case 'ref': out.push(refText(node)); break;
    case 'paren': out.push('('); write(node.x, out); out.push(')'); break;
    case 'un': out.push(node.op); write(node.x, out); break;
    case 'bin':
      write(node.first, out);
      for (const [op, x] of node.rest) {
        out.push(op);
        write(x, out);
      }
      break;
    default:
      out.push(node.name, '(');
      node.args.forEach((arg, i) => {
        if (i) out.push(',');
        write(arg, out);
      });
      out.push(')');
  }
}

export function print(tree) {
  const out = ['='];
  write(tree, out);
  return out.join('');
}

/** Все ссылки и имена формулы, включая невыбранные ветки. */
export function visit(node, fn) {
  switch (node.t) {
    case 'ref':
    case 'name': fn(node); break;
    case 'paren':
    case 'un': visit(node.x, fn); break;
    case 'bin':
      visit(node.first, fn);
      for (const [, x] of node.rest) visit(x, fn);
      break;
    case 'call': for (const arg of node.args) visit(arg, fn); break;
    default:
  }
}

// ---- адреса операций: всегда с листом и без `$`

const ADDRESS = /^(?:'((?:[^']|'')*)'|([^'!]+))!([A-Za-z]{1,3}[0-9]+)(?::([A-Za-z]{1,3}[0-9]+))?$/;

/** 'Лист!A1' или 'Лист!A1:B2' -> {sheet, a, b}; иначе null. */
export function parseAddress(text) {
  const m = typeof text === 'string' ? ADDRESS.exec(text) : null;
  if (!m) return null;
  const [, quoted, plain, from, to] = m;
  if (plain !== undefined && !isIdentifier(plain)) return null;
  const sheet = plain ?? quoted.replaceAll("''", "'");
  if (!isSheetName(sheet)) return null;
  const a = parseCorner(from);
  if (!a) return null;
  if (to === undefined) return { sheet, a, b: null };
  const second = parseCorner(to);
  if (!second) return null;
  const [first, last] = orderCorners(a, second);
  return { sheet, a: first, b: last };
}
