import { divRound, mulNum, addNum, subNum, inRange } from './decimal.js';
import { FUNCTIONS } from './functions.js';
import { Fail, CellError, isError, toNumber, toText, compareValues } from './values.js';
import { cellName, normalizeRangeEndpoints } from './address.js';

function unwrapParen(node) {
  while (node.type === 'paren') node = node.inner;
  return node;
}

function isRangeArg(node) {
  const u = unwrapParen(node);
  return u.type === 'ref' || u.type === 'range' || u.type === 'name';
}

export class Evaluator {
  constructor(book) {
    this.book = book;
  }

  getValue(sheetName, addr) {
    const sheet = this.book.sheetByName(sheetName);
    if (!sheet) throw new Fail('#REF!');
    return this.book.cellValue(sheet, addr);
  }

  eval(node, sheet) {
    switch (node.type) {
      case 'number':
      case 'string':
      case 'bool':
        return node.value;
      case 'error':
        throw new Fail(node.code);
      case 'paren':
        return this.eval(node.inner, sheet);
      case 'ref': {
        const target = node.sheet ?? sheet;
        const v = this.getValue(target, cellName(node));
        if (isError(v)) throw new Fail(v.code);
        return v;
      }
      case 'range':
        throw new Fail('#VALUE!');
      case 'name': {
        const meta = this.book.getName(node.name);
        if (meta === undefined) throw new Fail('#NAME?');
        if (meta === null) throw new Fail('#REF!');
        const sh = this.book.sheetByName(meta.sheet);
        if (!sh) throw new Fail('#REF!');
        if (meta.to) throw new Fail('#VALUE!');
        const v = this.book.cellValue(sh, cellName(meta.from));
        if (isError(v)) throw new Fail(v.code);
        return v;
      }
      case 'unary': {
        const v = toNumber(this.eval(node.arg, sheet));
        if (node.op === '-') {
          const r = -v;
          if (!inRange(r)) throw new Fail('#NUM!');
          return r;
        }
        return v;
      }
      case 'binary': {
        const vals = node.args.map((a) => this.eval(a, sheet));
        let acc = vals[0];
        for (let i = 0; i < node.ops.length; i++) {
          acc = this.binaryValue(node.ops[i], acc, vals[i + 1]);
        }
        return acc;
      }
      case 'call':
        return this.call(node, sheet);
      default:
        throw new Error(`неизвестный узел ${node.type}`);
    }
  }

  binaryValue(op, a, b) {
    switch (op) {
      case '+': {
        const r = addNum(toNumber(a), toNumber(b));
        if (r === null) throw new Fail('#NUM!');
        return r;
      }
      case '-': {
        const r = subNum(toNumber(a), toNumber(b));
        if (r === null) throw new Fail('#NUM!');
        return r;
      }
      case '*': {
        const r = mulNum(toNumber(a), toNumber(b));
        if (r === null) throw new Fail('#NUM!');
        return r;
      }
      case '/': {
        const x = toNumber(a);
        const y = toNumber(b);
        if (y === 0n) throw new Fail('#DIV/0!');
        const r = divRound(x * 10n ** 12n, y);
        if (!inRange(r)) throw new Fail('#NUM!');
        return r;
      }
      case '&':
        return toText(a) + toText(b);
      case '=': {
        const c = compareValues(a, b);
        return c === 0;
      }
      case '<>': {
        const c = compareValues(a, b);
        return c !== 0;
      }
      case '<':
        return compareValues(a, b) < 0;
      case '<=':
        return compareValues(a, b) <= 0;
      case '>':
        return compareValues(a, b) > 0;
      case '>=':
        return compareValues(a, b) >= 0;
      default:
        throw new Error(`неизвестная операция ${op}`);
    }
  }

  rangeFromNode(node, sheet) {
    const u = unwrapParen(node);
    if (u.type === 'ref') {
      const target = u.sheet ?? sheet;
      if (!this.book.sheetByName(target)) throw new Fail('#REF!');
      return { sheet: target, r1: u.row, c1: u.col, r2: u.row, c2: u.col };
    }
    if (u.type === 'range') {
      const target = u.sheet ?? sheet;
      if (!this.book.sheetByName(target)) throw new Fail('#REF!');
      return { sheet: target, r1: u.from.row, c1: u.from.col, r2: u.to.row, c2: u.to.col };
    }
    if (u.type === 'name') {
      const meta = this.book.getName(u.name);
      if (meta === undefined) throw new Fail('#NAME?');
      if (meta === null) throw new Fail('#REF!');
      if (!this.book.sheetByName(meta.sheet)) throw new Fail('#REF!');
      if (meta.to) {
        return { sheet: meta.sheet, r1: meta.from.row, c1: meta.from.col, r2: meta.to.row, c2: meta.to.col };
      }
      return { sheet: meta.sheet, r1: meta.from.row, c1: meta.from.col, r2: meta.from.row, c2: meta.from.col };
    }
    throw new Fail('#VALUE!');
  }

  rangeSize(r) {
    return { rows: r.r2 - r.r1 + 1, cols: r.c2 - r.c1 + 1 };
  }

  forEachInRange(r, cb) {
    const sheet = this.book.sheetByName(r.sheet);
    if (!sheet) throw new Fail('#REF!');
    this.book.forEachCellInRect(sheet, r.r1, r.c1, r.r2, r.c2, (addr, row, col, rec) => {
      const v = this.book.cellValueFromRecord(sheet, addr, rec);
      cb(v, row, col, addr);
    });
  }

  cellAt(r, row, col) {
    const sheet = this.book.sheetByName(r.sheet);
    if (!sheet) throw new Fail('#REF!');
    return this.book.cellValue(sheet, cellName({ row, col }));
  }

  call(node, sheet) {
    const { name, args } = node;
    const fn = FUNCTIONS[name];
    if (!fn) throw new Fail('#NAME?');
    const ctx = {
      eval: (arg, sh) => this.evalScalar(arg, sh),
      range: (arg, sh) => this.rangeFromNode(arg, sh),
      isRangeArg,
      rangeSize: (r) => this.rangeSize(r),
      forEachInRange: (r, cb) => this.forEachInRange(r, cb),
      cellAt: (r, row, col) => this.cellAt(r, row, col),
    };
    return fn(ctx, args, sheet);
  }

  evalScalar(node, sheet) {
    const u = unwrapParen(node);
    if (u.type === 'range') throw new Fail('#VALUE!');
    if (u.type === 'ref') return this.eval(u, sheet);
    if (u.type === 'name') return this.eval(u, sheet);
    return this.eval(u, sheet);
  }

  /** Вычисляет формулу целиком; ошибки возвращаются как CellError. */
  evalFormula(sheet, ast) {
    try {
      let v = this.eval(ast, sheet);
      if (isError(v)) return v;
      if (v === null) v = 0n;
      return v;
    } catch (e) {
      if (e instanceof Fail) return new CellError(e.code);
      throw e;
    }
  }
}

export { normalizeRangeEndpoints };
