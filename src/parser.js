// Разбор формулы: рекурсивный спуск с приоритетами (сравнения < & < +- < */ < унарный),
// проверка длины, глубины, адресов, числа аргументов; печать канонического вида.
import { MAX_COL, MAX_ROW, colName, colNumber, sheetText } from './address.js';
import { inLimit, scaledToString, toScaled } from './decimal.js';
import { BookError } from './errors.js';
import { tokenize } from './lexer.js';

export const MAX_FORMULA_LENGTH = 8192;
export const MAX_FORMULA_DEPTH = 64;

const bad = (why) => { throw new BookError('BAD_FORMULA', why); };

/** Число аргументов известных функций: [min, max]. Формула с другим числом — BAD_FORMULA. */
export const ARITY = {
  SUM: [1, Infinity], MIN: [1, Infinity], MAX: [1, Infinity], AVERAGE: [1, Infinity], COUNT: [1, Infinity],
  IF: [2, 3], IFERROR: [2, 2], AND: [1, Infinity], OR: [1, Infinity], NOT: [1, 1], ROUND: [1, 2], ABS: [1, 1],
  LEN: [1, 1], CONCAT: [1, Infinity], SUMIF: [2, 3], MATCH: [2, 2], INDEX: [2, 3],
};

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
    this.depth = 0;
  }

  get token() { return this.tokens[this.pos] ?? { type: 'end', text: '' }; }

  is(text) { return this.token.type === 'symbol' && this.token.text === text; }

  eat(text) {
    if (!this.is(text)) bad(`ожидалось «${text}»`);
    this.pos++;
  }

  enter() {
    if (++this.depth > MAX_FORMULA_DEPTH) bad('слишком глубоко');
  }

  leave() { this.depth--; }

  binary(operators, next) {
    let left = next.call(this);
    while (this.token.type === 'symbol' && operators.includes(this.token.text)) {
      const op = this.token.text;
      this.pos++;
      left = { type: 'binary', op, left, right: next.call(this) };
    }
    return left;
  }

  comparison() { return this.binary(['=', '<>', '<', '<=', '>', '>='], () => this.concat()); }
  concat() { return this.binary(['&'], () => this.sum()); }
  sum() { return this.binary(['+', '-'], () => this.product()); }
  product() { return this.binary(['*', '/'], () => this.unary()); }

  unary() {
    if (this.is('-') || this.is('+')) {
      const op = this.token.text;
      this.pos++;
      this.enter();
      const arg = this.unary();
      this.leave();
      return { type: 'unary', op, arg };
    }
    return this.primary();
  }

  primary() {
    const { type, text } = this.token;
    switch (type) {
      case 'number':
        this.pos++;
        return numberNode(text);
      case 'string':
        this.pos++;
        return { type: 'literal', value: text };
      case 'error':
        this.pos++;
        if (text !== '#REF!') bad(`неизвестная ошибка ${text}`);
        return { type: 'error', code: text };
      case 'quoted':
      case 'sheet':
        this.pos++;
        return this.reference(text);
      case 'cell':
        return this.reference(null);
      case 'word': {
        this.pos++;
        if (this.is('(')) return this.call(text.toUpperCase());
        if (/^(true|false)$/i.test(text)) return { type: 'literal', value: text.toUpperCase() === 'TRUE' };
        return { type: 'name', name: text };
      }
      default:
        if (text === '(') {
          this.pos++;
          this.enter();
          const inner = this.comparison();
          this.leave();
          this.eat(')');
          if (inner.type === 'range') return inner;
          return { type: 'paren', inner };
        }
        bad(text ? `неожиданное «${text}»` : 'формула оборвана');
    }
  }

  cellToken() {
    const { type, text } = this.token;
    if (type !== 'cell') bad('ожидался адрес');
    const m = /^(\$?)([A-Za-z]{1,3})(\$?)([0-9]+)$/.exec(text);
    if (!m || !/^[1-9]/.test(m[4])) bad(`неверный адрес: ${text}`);
    const col = colNumber(m[2].toUpperCase());
    const row = Number(m[4]);
    if (row < 1 || row > MAX_ROW || col > MAX_COL) bad(`адрес за краем листа: ${text}`);
    this.pos++;
    return { row, col, absRow: m[3] === '$', absCol: m[1] === '$' };
  }

  reference(sheet) {
    const a = this.cellToken();
    if (!this.is(':')) return { type: 'ref', sheet, a };
    this.pos++;
    const b = this.cellToken();
    const [p, q] = orderCorners(a, b);
    return { type: 'range', sheet, a: p, b: q };
  }

  call(name) {
    this.eat('(');
    this.enter();
    const args = [];
    if (!this.is(')')) {
      args.push(this.comparison());
      while (this.is(',')) {
        this.pos++;
        args.push(this.comparison());
      }
    }
    this.leave();
    this.eat(')');
    const arity = ARITY[name];
    if (arity && (args.length < arity[0] || args.length > arity[1])) bad(`неверное число аргументов ${name}`);
    return { type: 'call', name, args };
  }
}

export function numberNode(text) {
  if (!/^[0-9]+(\.[0-9]+)?$/.test(text)) bad(`неверное число ${text}`);
  const v = toScaled(text);
  if (!inLimit(v)) bad(`число вне предела: ${text}`);
  return { type: 'literal', value: v };
}

/** Углы диапазона -> «левый верхний : правый нижний», $ остаётся при своей координате. */
export function orderCorners(a, b) {
  let p = a;
  let q = b;
  if (p.row > q.row) { p = { ...p, row: q.row, absRow: q.absRow }; q = { ...q, row: a.row, absRow: a.absRow }; }
  if (p.col > q.col) { p = { ...p, col: q.col, absCol: q.absCol }; q = { ...q, col: a.col, absCol: a.absCol }; }
  return [p, q];
}

const cellText = ({ row, col, absRow, absCol }) => `${absCol ? '$' : ''}${colName(col)}${absRow ? '$' : ''}${row}`;

function literalText(node) {
  const v = node.value;
  if (typeof v === 'string') return `"${v.replaceAll('"', '""')}"`;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return scaledToString(v);
}

/** Дерево -> канонический текст формулы (с ведущим `=`). */
export const print = (tree) => `=${printNode(tree)}`;

export function printNode(node) {
  switch (node.type) {
    case 'literal': return literalText(node);
    case 'error': return node.code;
    case 'ref': return `${node.sheet === null ? '' : `${sheetText(node.sheet)}!`}${cellText(node.a)}`;
    case 'range': {
      const [p, q] = orderCorners(node.a, node.b);
      return `${node.sheet === null ? '' : `${sheetText(node.sheet)}!`}${cellText(p)}:${cellText(q)}`;
    }
    case 'name': return node.name;
    case 'unary': return `${node.op}${printNode(node.arg)}`;
    case 'binary': return `${printNode(node.left)}${node.op}${printNode(node.right)}`;
    case 'call': return `${node.name}(${node.args.map(printNode).join(',')})`;
    case 'paren': return `(${printNode(node.inner)})`;
    default: throw new Error(`неизвестный узел ${node.type}`);
  }
}

/** Разбор формулы целиком (с ведущим `=`). */
export function parse(formula) {
  if (typeof formula !== 'string' || formula[0] !== '=') throw new BookError('BAD_FORMULA', 'формула должна начинаться с =');
  if (formula.length > MAX_FORMULA_LENGTH) bad('формула длиннее 8192 символов');
  return parseBody(formula.slice(1));
}

/** Разбор текста формулы без ведущего `=`. */
export function parseBody(body) {
  const parser = new Parser(tokenize(body));
  const tree = parser.comparison();
  if (parser.token.type !== 'end') bad('лишнее в конце формулы');
  return tree;
}
