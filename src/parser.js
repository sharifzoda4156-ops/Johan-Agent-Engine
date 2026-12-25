import { BookError } from './errors.js';
import { canonicalRange, cpLength, formatCellObj, quoteSheet, isSheetName } from './address.js';
import { formatNumber } from './decimal.js';
import { tokenize } from './lexer.js';

export const ARITY = {
  SUM: [1, Infinity],
  COUNT: [1, Infinity],
  AVERAGE: [1, Infinity],
  MIN: [1, Infinity],
  MAX: [1, Infinity],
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
};

export const MAX_FORMULA_LENGTH = 8192;
export const MAX_DEPTH = 64;

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
    this.depth = 0;
  }

  get token() {
    return this.tokens[this.pos] ?? { type: 'end', text: '' };
  }

  peek(n = 1) {
    return this.tokens[this.pos + n] ?? { type: 'end', text: '' };
  }

  isSymbol(text) {
    return this.token.type === 'symbol' && this.token.text === text;
  }

  eatSymbol(text) {
    if (!this.isSymbol(text)) throw new BookError('BAD_FORMULA', `ожидалось «${text}»`);
    this.pos++;
  }

  enter() {
    this.depth++;
    if (this.depth > MAX_DEPTH) throw new BookError('BAD_FORMULA', 'слишком глубокая вложенность');
  }

  leave() {
    this.depth--;
  }

  binary(operators, next) {
    const first = next.call(this);
    let items = null;
    while (this.token.type === 'symbol' && operators.includes(this.token.text)) {
      const op = this.token.text;
      this.pos++;
      const right = next.call(this);
      if (!items) items = [{ op: null, node: first }];
      items.push({ op, node: right });
    }
    return items ? { type: 'chain', items } : first;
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
    if (this.isSymbol('-') || this.isSymbol('+')) {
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
    if (tok.type === 'number') {
      this.pos++;
      return { type: 'number', value: tok.value };
    }
    if (tok.type === 'string') {
      this.pos++;
      return { type: 'string', value: tok.value };
    }
    if (tok.type === 'error') {
      this.pos++;
      return { type: 'error', code: tok.code };
    }
    if (tok.type === 'cell') {
      this.pos++;
      return this.finishReference(null, tok.addr);
    }
    if (tok.type === 'quotedSheet') {
      this.pos++;
      this.eatSymbol('!');
      if (this.token.type !== 'cell') throw new BookError('BAD_FORMULA', 'ожидался адрес');
      const cell = this.token.addr;
      this.pos++;
      return this.finishReference(tok.name, cell);
    }
    if (tok.type === 'word') {
      const next = this.peek();
      if (next.type === 'symbol' && next.text === '!') {
        if (!isSheetName(tok.text)) throw new BookError('BAD_FORMULA', 'неверное имя листа');
        this.pos += 2;
        if (this.token.type !== 'cell') throw new BookError('BAD_FORMULA', 'ожидался адрес');
        const cell = this.token.addr;
        this.pos++;
        return this.finishReference(tok.text, cell);
      }
      if (next.type === 'symbol' && next.text === '(') {
        this.pos += 2;
        const name = tok.text.toUpperCase();
        this.enter();
        const args = [];
        if (!this.isSymbol(')')) {
          args.push(this.comparison());
          while (this.isSymbol(',')) {
            this.pos++;
            args.push(this.comparison());
          }
        }
        this.eatSymbol(')');
        this.leave();
        const ar = ARITY[name];
        if (ar && (args.length < ar[0] || args.length > ar[1])) {
          throw new BookError('BAD_FORMULA', `неверное число аргументов ${name}`);
        }
        return { type: 'call', name, args };
      }
      this.pos++;
      const up = tok.text.toUpperCase();
      if (up === 'TRUE') return { type: 'bool', value: true };
      if (up === 'FALSE') return { type: 'bool', value: false };
      return { type: 'name', name: tok.text };
    }
    if (tok.type === 'symbol' && tok.text === '(') {
      this.pos++;
      this.enter();
      const inner = this.comparison();
      this.leave();
      this.eatSymbol(')');
      return { type: 'paren', expr: inner };
    }
    throw new BookError('BAD_FORMULA', tok.type === 'end' ? 'формула оборвана' : `неожиданное «${tok.text ?? tok.name}»`);
  }

  finishReference(sheet, first) {
    if (this.isSymbol(':')) {
      this.pos++;
      if (this.token.type !== 'cell') throw new BookError('BAD_FORMULA', 'ожидался адрес');
      const second = this.token.addr;
      this.pos++;
      const { from, to } = canonicalRange(first, second);
      return { type: 'range', sheet, from, to };
    }
    return { type: 'ref', sheet, addr: first };
  }
}

export function parseFormula(text) {
  if (typeof text !== 'string') throw new BookError('BAD_FORMULA', 'формула должна быть строкой');
  if (!text.startsWith('=')) throw new BookError('BAD_FORMULA', 'формула должна начинаться с =');
  if (cpLength(text) > MAX_FORMULA_LENGTH) throw new BookError('BAD_FORMULA', 'формула длиннее 8192 символов');
  const tokens = tokenize(text.slice(1));
  const parser = new Parser(tokens);
  const tree = parser.comparison();
  if (parser.token.type !== 'end') throw new BookError('BAD_FORMULA', 'лишнее в конце формулы');
  return tree;
}

function renderNode(node) {
  switch (node.type) {
    case 'number':
      return formatNumber(node.value);
    case 'string':
      return `"${node.value.replaceAll('"', '""')}"`;
    case 'bool':
      return node.value ? 'TRUE' : 'FALSE';
    case 'error':
      return node.code;
    case 'ref':
      return `${node.sheet !== null ? `${quoteSheet(node.sheet)}!` : ''}${formatCellObj(node.addr)}`;
    case 'range':
      return `${node.sheet !== null ? `${quoteSheet(node.sheet)}!` : ''}${formatCellObj(node.from)}:${formatCellObj(node.to)}`;
    case 'name':
      return node.name;
    case 'paren':
      return `(${renderNode(node.expr)})`;
    case 'unary':
      return `${node.op}${renderNode(node.arg)}`;
    case 'chain':
      return node.items.map((it, i) => (i === 0 ? renderNode(it.node) : `${it.op}${renderNode(it.node)}`)).join('');
    case 'call':
      return `${node.name}(${node.args.map(renderNode).join(',')})`;
    default:
      throw new BookError('BAD_FORMULA', `неизвестный узел ${node.type}`);
  }
}

export function renderAst(node) {
  return renderNode(node);
}

export function formatFormula(ast) {
  return `=${renderNode(ast)}`;
}

export function canonicalFormula(text) {
  return formatFormula(parseFormula(text));
}

/** Обход дерева: fn(node, parentInfo) для каждого узла. */
export function walkAst(node, fn, parent = null) {
  fn(node, parent);
  switch (node.type) {
    case 'paren':
      walkAst(node.expr, fn, node);
      break;
    case 'unary':
      walkAst(node.arg, fn, node);
      break;
    case 'chain':
      for (const it of node.items) walkAst(it.node, fn, node);
      break;
    case 'call':
      for (const a of node.args) walkAst(a, fn, node);
      break;
    default:
      break;
  }
}

export function cloneAst(node) {
  switch (node.type) {
    case 'number': return { type: 'number', value: node.value };
    case 'string': return { type: 'string', value: node.value };
    case 'bool': return { type: 'bool', value: node.value };
    case 'error': return { type: 'error', code: node.code };
    case 'ref': return { type: 'ref', sheet: node.sheet, addr: { ...node.addr } };
    case 'range': return { type: 'range', sheet: node.sheet, from: { ...node.from }, to: { ...node.to } };
    case 'name': return { type: 'name', name: node.name };
    case 'paren': return { type: 'paren', expr: cloneAst(node.expr) };
    case 'unary': return { type: 'unary', op: node.op, arg: cloneAst(node.arg) };
    case 'chain': return { type: 'chain', items: node.items.map((it) => ({ op: it.op, node: cloneAst(it.node) })) };
    case 'call': return { type: 'call', name: node.name, args: node.args.map(cloneAst) };
    default: throw new Error(`clone ${node.type}`);
  }
}
