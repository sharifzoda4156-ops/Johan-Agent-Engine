// Рекурсивный спуск. Каждому приоритету своя функция, от слабого к сильному:
// сравнения, &, + -, * /, унарный знак.
import { BookError } from './errors.js';
import { tokenize } from './lexer.js';

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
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

  binary(operators, next) {
    let left = next.call(this);
    while (this.token.type === 'symbol' && operators.includes(this.token.text)) {
      const op = this.token.text;
      this.pos++;
      left = { type: 'binary', op, left, right: next.call(this) };
    }
    return left;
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
      return { type: 'unary', op, arg: this.unary() };
    }
    return this.primary();
  }

  primary() {
    const { type, text } = this.token;
    this.pos++;
    switch (type) {
      case 'number':
        return { type: 'literal', value: Number(text) };
      case 'string':
        return { type: 'literal', value: text.slice(1, -1) };
      case 'error':
        return { type: 'error', code: text };
      case 'quoted':
        return this.reference(text.slice(1, -2).replaceAll("''", "'"));
      case 'sheet':
        return this.reference(text.slice(0, -1));
      case 'cell':
        this.pos--;
        return this.reference(null);
      case 'word':
        if (this.is('(')) return this.call(text.toUpperCase());
        if (text.toUpperCase() === 'TRUE') return { type: 'literal', value: true };
        if (text.toUpperCase() === 'FALSE') return { type: 'literal', value: false };
        return { type: 'name', name: text };
      default:
        if (text === '(') {
          const inner = this.comparison();
          this.eat(')');
          return inner;
        }
        throw new BookError('BAD_FORMULA', text ? `неожиданное «${text}»` : 'формула оборвана');
    }
  }

  cell() {
    if (this.token.type !== 'cell') throw new BookError('BAD_FORMULA', 'ожидался адрес');
    const addr = this.token.text.replaceAll('$', '').toUpperCase();
    this.pos++;
    return addr;
  }

  reference(sheet) {
    const from = this.cell();
    if (!this.is(':')) return { type: 'ref', sheet, addr: from };
    this.pos++;
    return { type: 'range', sheet, from, to: this.cell() };
  }

  call(name) {
    this.eat('(');
    const args = [];
    if (!this.is(')')) {
      args.push(this.comparison());
      while (this.is(',')) {
        this.pos++;
        args.push(this.comparison());
      }
    }
    this.eat(')');
    return { type: 'call', name, args };
  }
}

/** '=A1+1' -> дерево */
export function parse(formula) {
  const parser = new Parser(tokenize(formula.slice(1)));
  const tree = parser.comparison();
  if (parser.token.type !== 'end') throw new BookError('BAD_FORMULA', 'лишнее в конце формулы');
  return tree;
}
