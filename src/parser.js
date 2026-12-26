// Рекурсивный спуск с плоскими цепочками бинарных операторов (chain),
// сохранением скобок и $, контролем вложенности (<= 64) и арности известных функций.
import { formatRef, normalizeRangeCorners } from './address.js';
import { formatDecimal } from './decimal.js';
import { BookError } from './errors.js';
import { tokenize } from './lexer.js';

export const MAX_NESTING = 64;

/** [minArgs, maxArgs] для всех известных функций; неверное число аргументов -> BAD_FORMULA. */
export const KNOWN_ARITY = Object.freeze({
  SUM: [1, Infinity],
  MIN: [1, Infinity],
  MAX: [1, Infinity],
  AVERAGE: [1, Infinity],
  COUNT: [1, Infinity],
  IF: [2, 3],
  IFERROR: [2, 2],
  AND: [1, Infinity],
  OR: [1, Infinity],
  NOT: [1, 1],
  ROUND: [1, 2],
  ABS: [1, 1],
  LEN: [1, 1],
  CONCAT: [1, Infinity],
  SUMIF: [2, 3],
  MATCH: [2, 2],
  INDEX: [2, 3],
});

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

  enterNesting() {
    this.depth++;
    if (this.depth > MAX_NESTING) {
      throw new BookError('BAD_FORMULA', `превышена глубина вложенности (${MAX_NESTING})`);
    }
  }

  leaveNesting() {
    this.depth--;
  }

  binaryChain(operators, next) {
    const first = next.call(this);
    if (!(this.token.type === 'symbol' && operators.includes(this.token.text))) {
      return first;
    }
    const rest = [];
    while (this.token.type === 'symbol' && operators.includes(this.token.text)) {
      const op = this.token.text;
      this.pos++;
      rest.push({ op, right: next.call(this) });
    }
    return { type: 'chain', first, rest };
  }

  comparison() {
    return this.binaryChain(['=', '<>', '<', '<=', '>', '>='], this.concat);
  }

  concat() {
    return this.binaryChain(['&'], this.sum);
  }

  sum() {
    return this.binaryChain(['+', '-'], this.product);
  }

  product() {
    return this.binaryChain(['*', '/'], this.unary);
  }

  unary() {
    if (this.is('-') || this.is('+')) {
      const op = this.token.text;
      this.pos++;
      this.enterNesting();
      const arg = this.unary();
      this.leaveNesting();
      return { type: 'unary', op, arg };
    }
    return this.primary();
  }

  primary() {
    const tok = this.token;
    this.pos++;
    switch (tok.type) {
      case 'number':
        return { type: 'number', value: tok.value };
      case 'string':
        return { type: 'text', value: tok.value };
      case 'error':
        return { type: 'error', code: tok.text };
      case 'sheet':
        return this.reference(tok.sheet);
      case 'cell':
        this.pos--;
        return this.reference(null);
      case 'word': {
        if (this.is('(')) return this.call(tok.text.toUpperCase());
        const up = tok.text.toUpperCase();
        if (up === 'TRUE') return { type: 'bool', value: true };
        if (up === 'FALSE') return { type: 'bool', value: false };
        return { type: 'name', name: tok.text };
      }
      case 'symbol':
        if (tok.text === '(') {
          this.enterNesting();
          const expr = this.comparison();
          this.eat(')');
          this.leaveNesting();
          return { type: 'paren', expr };
        }
        throw new BookError('BAD_FORMULA', `неожиданное «${tok.text}»`);
      default:
        throw new BookError('BAD_FORMULA', 'формула оборвана');
    }
  }

  cell() {
    if (this.token.type !== 'cell') throw new BookError('BAD_FORMULA', 'ожидался адрес');
    const { cell } = this.token;
    this.pos++;
    return cell;
  }

  reference(sheet) {
    const from = this.cell();
    const explicitSheet = sheet !== null;
    if (!this.is(':')) {
      return { type: 'ref', kind: 'cell', sheet, explicitSheet, ...from };
    }
    this.pos++;
    const to = this.cell();
    return { type: 'range', kind: 'range', sheet, explicitSheet, ...normalizeRangeCorners(from, to) };
  }

  call(name) {
    this.eat('(');
    this.enterNesting();
    const args = [];
    if (!this.is(')')) {
      args.push(this.comparison());
      while (this.is(',')) {
        this.pos++;
        args.push(this.comparison());
      }
    }
    this.eat(')');
    this.leaveNesting();
    const arity = KNOWN_ARITY[name];
    if (arity && (args.length < arity[0] || args.length > arity[1])) {
      throw new BookError('BAD_FORMULA', `неверное число аргументов функции ${name}`);
    }
    return { type: 'call', name, args };
  }
}

/** '=A1+1' -> AST */
export function parse(formula) {
  const parser = new Parser(tokenize(formula));
  const tree = parser.comparison();
  if (parser.token.type !== 'end') {
    throw new BookError('BAD_FORMULA', 'лишнее в конце формулы');
  }
  return tree;
}

/** Каноническая запись выражения без ведущего `=`. */
export function formatExpr(node) {
  switch (node.type) {
    case 'number':
      return formatDecimal(node.value);
    case 'text':
      return `"${node.value.replaceAll('"', '""')}"`;
    case 'bool':
      return node.value ? 'TRUE' : 'FALSE';
    case 'error':
      return node.code;
    case 'ref':
    case 'range':
      return formatRef(node);
    case 'name':
      return node.name;
    case 'paren':
      return `(${formatExpr(node.expr)})`;
    case 'unary':
      return `${node.op}${formatExpr(node.arg)}`;
    case 'chain': {
      let s = formatExpr(node.first);
      for (const item of node.rest) {
        s += item.op + formatExpr(item.right);
      }
      return s;
    }
    case 'call':
      return `${node.name}(${node.args.map(formatExpr).join(',')})`;
    default:
      throw new Error(`неизвестный узел AST: ${node.type}`);
  }
}

/** Канонический текст формулы (`=...`). */
export function formatFormula(ast) {
  return `=${formatExpr(ast)}`;
}

/** Извлекает все статические зависимости формулы (включая невыбранные ветки). */
export function extractDeps(ast, ownerSheet) {
  const refs = [];
  const ranges = [];
  const names = new Set();

  function visit(node) {
    switch (node.type) {
      case 'ref':
        refs.push({ sheet: node.explicitSheet ? node.sheet : ownerSheet, r: node.r, c: node.c });
        break;
      case 'range':
        ranges.push({
          sheet: node.explicitSheet ? node.sheet : ownerSheet,
          r1: node.r1,
          c1: node.c1,
          r2: node.r2,
          c2: node.c2,
        });
        break;
      case 'name':
        names.add(node.name);
        break;
      case 'paren':
        visit(node.expr);
        break;
      case 'unary':
        visit(node.arg);
        break;
      case 'chain':
        visit(node.first);
        for (const item of node.rest) visit(item.right);
        break;
      case 'call':
        for (const arg of node.args) visit(arg);
        break;
      default:
        break;
    }
  }

  visit(ast);
  return { refs, ranges, names };
}
