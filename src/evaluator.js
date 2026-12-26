import { expandRange } from './address.js';
import { FUNCTIONS, LAZY } from './functions.js';
import { parse } from './parser.js';
import { CellError, Fail, isError, toNumber, toText } from './values.js';

/** Считает значения ячеек по требованию и помнит их до следующей правки. */
export class Evaluator {
  constructor(book) {
    this.book = book;
    this.cache = new Map();
    this.active = new Set();
  }

  value(sheet, addr) {
    const cells = this.book.sheetCells(sheet);
    if (!cells) return new CellError('#REF!');
    const raw = cells[addr];
    if (raw === undefined) return null;
    if (typeof raw !== 'string' || raw[0] !== '=') return raw;

    const id = `${sheet}!${addr}`;
    if (this.cache.has(id)) return this.cache.get(id);
    if (this.active.has(id)) return new CellError('#CYCLE!');
    this.active.add(id);
    let value;
    try {
      value = this.evaluate(parse(raw), sheet);
      if (value === null) value = 0;
      if (Array.isArray(value)) value = new CellError('#VALUE!');
    } catch (e) {
      if (!(e instanceof Fail)) throw e;
      value = new CellError(e.code);
    }
    this.active.delete(id);
    this.cache.set(id, value);
    return value;
  }

  evaluate(node, sheet) {
    switch (node.type) {
      case 'literal':
        return node.value;
      case 'error':
        throw new Fail(node.code);
      case 'ref':
        return this.value(node.sheet ?? sheet, node.addr);
      case 'range':
        return expandRange(node.from, node.to).map((addr) => this.value(node.sheet ?? sheet, addr));
      case 'name': {
        const ref = this.book.nameRef(node.name);
        if (!ref) throw new Fail('#NAME?');
        return this.evaluate(parse(`=${ref}`), sheet);
      }
      case 'unary': {
        const v = toNumber(this.scalar(node.arg, sheet));
        return node.op === '-' ? -v : v;
      }
      case 'binary':
        return this.binary(node.op, this.scalar(node.left, sheet), this.scalar(node.right, sheet));
      case 'call':
        return this.call(node, sheet);
      default:
        throw new Error(`неизвестный узел ${node.type}`);
    }
  }

  scalar(node, sheet) {
    const v = this.evaluate(node, sheet);
    if (Array.isArray(v)) throw new Fail('#VALUE!');
    if (isError(v)) throw new Fail(v.code);
    return v;
  }

  call({ name, args }, sheet) {
    if (LAZY[name]) return LAZY[name]((arg) => this.evaluate(arg, sheet), ...args);
    const fn = FUNCTIONS[name];
    if (!fn) throw new Fail('#NAME?');
    return fn(...args.map((arg) => this.evaluate(arg, sheet)));
  }

  binary(op, a, b) {
    switch (op) {
      case '+': return toNumber(a) + toNumber(b);
      case '-': return toNumber(a) - toNumber(b);
      case '*': return toNumber(a) * toNumber(b);
      case '/': {
        const d = toNumber(b);
        if (d === 0) throw new Fail('#DIV/0!');
        return toNumber(a) / d;
      }
      case '&': return toText(a) + toText(b);
      case '=': return a === b;
      case '<>': return a !== b;
      case '<': return a < b;
      case '<=': return a <= b;
      case '>': return a > b;
      default: return a >= b;
    }
  }
}
