import { identifier, normalize, referenceCell, referenceText, validSheet } from './address.js';
import { BookError } from './errors.js';
import { tokenize } from './lexer.js';
import { decimal, toText } from './values.js';

const precedence = [['=', '<>', '<', '<=', '>', '>='], ['&'], ['+', '-'], ['*', '/']];
const variadic = ['SUM', 'MIN', 'MAX', 'AVERAGE', 'COUNT', 'AND', 'OR', 'CONCAT'];
const arities = new Map(variadic.map((name) => [name, [1, Infinity]]));
for (const name of ['NOT', 'ABS', 'LEN']) arities.set(name, [1, 1]);
for (const name of ['IFERROR', 'MATCH']) arities.set(name, [2, 2]);
for (const name of ['IF', 'INDEX', 'SUMIF']) arities.set(name, [2, 3]);
arities.set('ROUND', [1, 2]);

function badFormula() { throw new BookError('BAD_FORMULA'); }

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
  }

  get token() { return this.tokens[this.pos] ?? { type: 'end', text: '' }; }
  is(text) { return this.token.type === 'symbol' && this.token.text === text; }

  eat(text) {
    if (!this.is(text)) badFormula();
    this.pos++;
  }

  binary(level, depth) {
    if (level === precedence.length) return this.primary(depth);
    const first = this.binary(level + 1, depth);
    const rest = [];
    while (this.token.type === 'symbol' && precedence[level].includes(this.token.text)) {
      const op = this.token.text;
      this.pos++;
      rest.push({ op, node: this.binary(level + 1, depth) });
    }
    return rest.length ? { type: 'chain', first, rest } : first;
  }

  primary(depth) {
    if (depth > 64) badFormula();
    const { type, text } = this.token;
    this.pos++;
    switch (type) {
      case 'number': return { type: 'literal', value: decimal(text) };
      case 'string': return { type: 'literal', value: text.slice(1, -1).replaceAll('""', '"') };
      case 'error': return { type: 'error', code: text };
      case 'quoted': return this.reference(text.slice(1, -2).replaceAll("''", "'"));
      case 'sheet': {
        const name = text.slice(0, -1);
        if (!identifier(name)) badFormula();
        return this.reference(name);
      }
      case 'cell':
        this.pos--;
        return this.reference(null);
      case 'word': {
        const upper = text.toUpperCase();
        if (this.is('(')) return this.call(upper, depth + 1);
        if (upper === 'TRUE' || upper === 'FALSE') return { type: 'literal', value: upper === 'TRUE' };
        return { type: 'name', name: text };
      }
      case 'symbol':
        if (text === '+' || text === '-') return { type: 'unary', op: text, arg: this.primary(depth + 1) };
        if (text === '(') {
          const arg = this.binary(0, depth + 1);
          this.eat(')');
          return { type: 'group', arg };
        }
        break;
    }
    return badFormula();
  }

  cell() {
    if (this.token.type !== 'cell') badFormula();
    return referenceCell(this.tokens[this.pos++].text);
  }

  reference(sheet) {
    if (sheet !== null && !validSheet(sheet)) badFormula();
    const start = this.cell();
    let end = null;
    if (this.is(':')) {
      this.pos++;
      end = this.cell();
    }
    return normalize({ type: 'ref', sheet, start, end });
  }

  call(name, depth) {
    if (depth > 64) badFormula();
    this.eat('(');
    const args = [];
    if (!this.is(')')) {
      args.push(this.binary(0, depth));
      while (this.is(',')) {
        this.pos++;
        args.push(this.binary(0, depth));
      }
    }
    this.eat(')');
    const bounds = arities.get(name);
    if (bounds && (args.length < bounds[0] || args.length > bounds[1])) badFormula();
    return { type: 'call', name, args };
  }
}

export function parse(formula, { internal = false } = {}) {
  if (typeof formula !== 'string' || !formula.startsWith('=') || (!internal && [...formula].length > 8192)) badFormula();
  try {
    const parser = new Parser(tokenize(formula.slice(1)));
    const tree = parser.binary(0, 0);
    if (parser.token.type !== 'end') badFormula();
    return tree;
  } catch {
    return badFormula();
  }
}

export function print(node) {
  switch (node.type) {
    case 'literal': return typeof node.value === 'string'
      ? '"' + node.value.replaceAll('"', '""') + '"' : toText(node.value);
    case 'error': return node.code;
    case 'ref': return referenceText(node);
    case 'name': return node.name;
    case 'group': return '(' + print(node.arg) + ')';
    case 'unary': return node.op + print(node.arg);
    case 'call': return node.name + '(' + node.args.map(print).join(',') + ')';
    case 'chain': return print(node.first) + node.rest.map(({ op, node: term }) => op + print(term)).join('');
  }
}

export function mapReferences(node, transform) {
  switch (node.type) {
    case 'ref': return transform(node);
    case 'group':
    case 'unary': return { ...node, arg: mapReferences(node.arg, transform) };
    case 'call': return { ...node, args: node.args.map((arg) => mapReferences(arg, transform)) };
    case 'chain':
      return {
        ...node, first: mapReferences(node.first, transform),
        rest: node.rest.map(({ op, node: term }) => ({ op, node: mapReferences(term, transform) })),
      };
    default: return node;
  }
}

export function* dependencies(node) {
  switch (node.type) {
    case 'ref':
    case 'name': yield node; break;
    case 'group':
    case 'unary': yield* dependencies(node.arg); break;
    case 'call':
      for (const arg of node.args) yield* dependencies(arg);
      break;
    case 'chain':
      yield* dependencies(node.first);
      for (const term of node.rest) yield* dependencies(term.node);
      break;
  }
}
