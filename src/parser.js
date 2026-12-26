// Разбор формул и каноническая запись.
import { BookError } from './errors.js';
import { tokenize } from './lexer.js';
import { formatNumber, parseFormulaNumber } from './decimal.js';
import { colName, normalizeRangeEndpoints, quoteSheet } from './address.js';

export const MAX_FORMULA_LENGTH = 8192;
export const MAX_DEPTH = 64;

export const KNOWN_ARGS = {
  SUM: [1, Infinity],
  MIN: [1, Infinity],
  MAX: [1, Infinity],
  AVERAGE: [1, Infinity],
  COUNT: [1, Infinity],
  AND: [1, Infinity],
  OR: [1, Infinity],
  CONCAT: [1, Infinity],
  IF: [2, 3],
  IFERROR: [2, 2],
  NOT: [1, 1],
  ROUND: [1, 2],
  ABS: [1, 1],
  LEN: [1, 1],
  SUMIF: [2, 3],
  MATCH: [2, 2],
  INDEX: [2, 3],
};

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
    if (!this.is(text)) throw new BookError('BAD_FORMULA', `ожидалось «${text}»`);
    this.pos++;
  }

  enter() {
    this.depth++;
    if (this.depth > MAX_DEPTH) throw new BookError('BAD_FORMULA', 'слишком глубокая формула');
  }

  leave() {
    this.depth--;
  }

  binary(operators, next) {
    const args = [next.call(this)];
    const ops = [];
    while (this.token.type === 'symbol' && operators.includes(this.token.text)) {
      ops.push(this.token.text);
      this.pos++;
      args.push(next.call(this));
    }
    if (ops.length === 0) return args[0];
    return { type: 'binary', ops, args };
  }

  comparison() {
    return this.binary(['=', '<>', '<', '<=', '>', '>='], this.concat);
  }

  concat() {
    return this.binary(['&'], this.sum);
  }

  sum() {
    return this.binary(['+', '-'], this.product);
  }

  product() {
    return this.binary(['*', '/'], this.unary);
  }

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
    const tok = this.token;
    switch (tok.type) {
      case 'number': {
        this.pos++;
        const n = parseFormulaNumber(tok.text);
        if (n === null || (n < 0n ? -n : n) >= 10n ** 30n) {
          throw new BookError('BAD_FORMULA', `число вне предела: ${tok.text}`);
        }
        return { type: 'number', value: n };
      }
      case 'string':
        this.pos++;
        return { type: 'string', value: tok.value };
      case 'bool':
        this.pos++;
        return { type: 'bool', value: tok.value };
      case 'error':
        this.pos++;
        return { type: 'error', code: tok.text };
      case 'sheet': {
        this.pos++;
        return this.reference(tok.name);
      }
      case 'cell': {
        return this.reference(null);
      }
      case 'word': {
        this.pos++;
        if (this.is('(')) return this.call(tok.text);
        return { type: 'name', name: tok.text };
      }
      case 'symbol': {
        if (tok.text === '(') {
          this.pos++;
          this.enter();
          const inner = this.comparison();
          this.eat(')');
          this.leave();
          return { type: 'paren', inner };
        }
        break;
      }
      default:
        break;
    }
    const text = tok.type === 'symbol' ? tok.text : '';
    throw new BookError('BAD_FORMULA', text ? `неожиданное «${text}»` : 'формула оборвана');
  }

  cell() {
    if (this.token.type !== 'cell') throw new BookError('BAD_FORMULA', 'ожидался адрес');
    const cell = this.token.cell;
    this.pos++;
    return { col: cell.col, row: cell.row, colAbs: cell.colAbs, rowAbs: cell.rowAbs };
  }

  reference(sheet) {
    const a = this.cell();
    if (!this.is(':')) {
      return { type: 'ref', sheet, col: a.col, row: a.row, colAbs: a.colAbs, rowAbs: a.rowAbs };
    }
    this.pos++;
    const b = this.cell();
    const { from, to } = normalizeRangeEndpoints(a, b);
    return { type: 'range', sheet, from, to };
  }

  call(name) {
    const upper = name.toUpperCase();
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
    this.eat(')');
    this.leave();
    const known = KNOWN_ARGS[upper];
    if (known && (args.length < known[0] || args.length > known[1])) {
      throw new BookError('BAD_FORMULA', `неверное число аргументов ${upper}`);
    }
    return { type: 'call', name: upper, args };
  }
}

export function parse(formula) {
  if (typeof formula !== 'string' || formula[0] !== '=') {
    throw new BookError('BAD_FORMULA', 'формула должна начинаться с =');
  }
  if ([...formula].length > MAX_FORMULA_LENGTH) {
    throw new BookError('BAD_FORMULA', 'слишком длинная формула');
  }
  const parser = new Parser(tokenize(formula.slice(1)));
  const tree = parser.comparison();
  if (parser.token.type !== 'end') throw new BookError('BAD_FORMULA', 'лишнее в конце формулы');
  return tree;
}

export function renderAst(node) {
  switch (node.type) {
    case 'number':
      return formatNumber(node.value);
    case 'string':
      return `"${node.value.replaceAll('"', '""')}"`;
    case 'bool':
      return node.value ? 'TRUE' : 'FALSE';
    case 'error':
      return node.code;
    case 'paren':
      return `(${renderAst(node.inner)})`;
    case 'unary':
      return `${node.op}${renderAst(node.arg)}`;
    case 'binary': {
      let s = renderAst(node.args[0]);
      for (let i = 0; i < node.ops.length; i++) s += node.ops[i] + renderAst(node.args[i + 1]);
      return s;
    }
    case 'name':
      return node.name;
    case 'call':
      return `${node.name}(${node.args.map(renderAst).join(',')})`;
    case 'ref': {
      const sh = node.sheet === null ? '' : `${quoteSheet(node.sheet)}!`;
      return `${sh}${node.colAbs ? '$' : ''}${colName(node.col)}${node.rowAbs ? '$' : ''}${node.row}`;
    }
    case 'range': {
      const sh = node.sheet === null ? '' : `${quoteSheet(node.sheet)}!`;
      const f = node.from;
      const t = node.to;
      const coord = (c) => `${c.colAbs ? '$' : ''}${colName(c.col)}${c.rowAbs ? '$' : ''}${c.row}`;
      return `${sh}${coord(f)}:${coord(t)}`;
    }
    default:
      throw new Error(`неизвестный узел ${node.type}`);
  }
}

export function renderFormula(ast) {
  return `=${renderAst(ast)}`;
}
