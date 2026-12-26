import { cellName, expandRange } from './address.js';
import { decDiv, decMul, inLimit, ZERO } from './decimal.js';
import { FUNCTIONS, LAZY } from './functions.js';
import { parse } from './parser.js';
import { boolVal, compareValues, EMPTY, errVal, Fail, isError, numVal, parseLiteralInput, textVal, toNumber, toText } from './values.js';

/** Переходный вычислитель на новом AST и точных числах (разреженный движок и циклы — этап 2). */
export class Evaluator {
  constructor(book) {
    this.book = book;
    this.cache = new Map();
    this.active = new Set();
  }

  value(sheet, addr) {
    const cells = this.book.sheetCells(sheet);
    if (!cells) return errVal('#REF!');
    const raw = cells[addr];
    if (raw === undefined) return EMPTY;
    if (typeof raw !== 'string') {
      if (typeof raw === 'number') return parseLiteralInput(String(raw));
      if (typeof raw === 'boolean') return boolVal(raw);
      return EMPTY;
    }
    if (raw[0] !== '=') return parseLiteralInput(raw);

    const id = `${sheet}!${addr}`;
    if (this.cache.has(id)) return this.cache.get(id);
    if (this.active.has(id)) return errVal('#CYCLE!');
    this.active.add(id);
    let value;
    try {
      value = this.evaluate(parse(raw), sheet);
      if (Array.isArray(value)) value = errVal('#VALUE!');
      else if (value.type === 'empty') value = numVal(ZERO);
    } catch (e) {
      if (!(e instanceof Fail)) throw e;
      value = errVal(e.code);
    }
    this.active.delete(id);
    this.cache.set(id, value);
    return value;
  }

  evaluate(node, sheet) {
    switch (node.type) {
      case 'number':
        return numVal(node.value);
      case 'text':
        return textVal(node.value);
      case 'bool':
        return boolVal(node.value);
      case 'error':
        return errVal(node.code);
      case 'paren':
        return this.evaluate(node.expr, sheet);
      case 'ref':
        return this.value(node.explicitSheet ? node.sheet : sheet, cellName({ row: node.r, col: node.c }));
      case 'range': {
        const s = node.explicitSheet ? node.sheet : sheet;
        return expandRange(
          cellName({ row: node.r1, col: node.c1 }),
          cellName({ row: node.r2, col: node.c2 }),
        ).map((addr) => this.value(s, addr));
      }
      case 'name': {
        const ref = this.book.nameRef(node.name);
        if (!ref) return errVal('#NAME?');
        if (ref === '#REF!') return errVal('#REF!');
        return this.evaluate(parse(`=${ref}`), sheet);
      }
      case 'unary': {
        const v = toNumber(this.scalar(node.arg, sheet));
        const res = node.op === '-' && v !== ZERO ? -v : v;
        if (!inLimit(res)) throw new Fail('#NUM!');
        return numVal(res);
      }
      case 'chain': {
        let acc = this.scalar(node.first, sheet);
        for (const item of node.rest) {
          const right = this.scalar(item.right, sheet);
          acc = this.binary(item.op, acc, right);
        }
        return acc;
      }
      case 'call':
        return this.call(node, sheet);
      default:
        throw new Error(`неизвестный узел ${node.type}`);
    }
  }

  scalar(node, sheet) {
    const v = this.evaluate(node, sheet);
    if (Array.isArray(v)) throw new Fail('#VALUE!');
    if (isError(v)) throw new Fail(v.value);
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
      case '+': {
        const res = toNumber(a) + toNumber(b);
        if (!inLimit(res)) throw new Fail('#NUM!');
        return numVal(res);
      }
      case '-': {
        const res = toNumber(a) - toNumber(b);
        if (!inLimit(res)) throw new Fail('#NUM!');
        return numVal(res);
      }
      case '*': {
        const res = decMul(toNumber(a), toNumber(b));
        if (!inLimit(res)) throw new Fail('#NUM!');
        return numVal(res);
      }
      case '/': {
        const res = decDiv(toNumber(a), toNumber(b));
        if (res === null) throw new Fail('#DIV/0!');
        if (!inLimit(res)) throw new Fail('#NUM!');
        return numVal(res);
      }
      case '&':
        return textVal(toText(a) + toText(b));
      case '=':
        return boolVal(compareValues(a, b) === 0);
      case '<>':
        return boolVal(compareValues(a, b) !== 0);
      case '<':
        return boolVal(compareValues(a, b) < 0);
      case '<=':
        return boolVal(compareValues(a, b) <= 0);
      case '>':
        return boolVal(compareValues(a, b) > 0);
      default:
        return boolVal(compareValues(a, b) >= 0);
    }
  }
}
