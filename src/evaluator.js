import { canonicalRange, cellName, colName, parseCell } from './address.js';
import { SCALE, addNum, absNum, checkNum, divNum, mulNum, negNum, subNum } from './decimal.js';
import { FUNCTIONS } from './functions.js';
import {
  CellError, Fail, compareValues, isError, toCondition, toNumber, toText, typeOf,
} from './values.js';

export class RangeDesc {
  constructor(sheetObj, fromRow, fromCol, toRow, toCol) {
    this.sheetObj = sheetObj;
    this.fromRow = Math.min(fromRow, toRow);
    this.fromCol = Math.min(fromCol, toCol);
    this.toRow = Math.max(fromRow, toRow);
    this.toCol = Math.max(fromCol, toCol);
    this.rows = this.toRow - this.fromRow + 1;
    this.cols = this.toCol - this.fromCol + 1;
  }
}

function unwrap(node) {
  let n = node;
  while (n.type === 'paren') n = n.expr;
  return n;
}

export class Evaluator {
  constructor(book) {
    this.book = book;
    this.sortedCache = new Map();
  }

  sortedEntries(sheetObj) {
    let list = this.sortedCache.get(sheetObj);
    if (list) return list;
    list = [];
    for (const addr of sheetObj.cells.keys()) {
      const { row, col } = parseCell(addr);
      list.push({ addr, row, col });
    }
    list.sort((a, b) => a.row - b.row || a.col - b.col);
    this.sortedCache.set(sheetObj, list);
    return list;
  }

  entriesInRange(range) {
    const all = this.sortedEntries(range.sheetObj);
    const out = [];
    for (const e of all) {
      if (e.row >= range.fromRow && e.row <= range.toRow && e.col >= range.fromCol && e.col <= range.toCol) {
        const cell = range.sheetObj.cells.get(e.addr);
        if (cell) out.push({ ...e, value: cell.value });
      }
    }
    return out;
  }

  rangeCells(range) {
    return this.entriesInRange(range).map((e) => e.value);
  }

  rangeCellEntries(range) {
    return this.entriesInRange(range);
  }

  cellValue(sheetObj, row, col) {
    const cell = sheetObj.cells.get(`${colName(col)}${row}`);
    return cell ? cell.value : null;
  }

  resolveNameRange(name, ownerSheet) {
    const def = this.book.nameDefs.get(name);
    if (def === undefined) throw new Fail('#NAME?');
    if (def === '#REF!' || def === null) throw new Fail('#REF!');
    const sheet = this.book.getSheetByName(def.sheet);
    if (!sheet) throw new Fail('#REF!');
    const from = def.from;
    const to = def.to ?? def.from;
    return new RangeDesc(sheet, from.row, from.col, to.row, to.col);
  }

  resolveReferenceNode(node) {
    if (node.type === 'ref') {
      const sheet = node.sheet === null ? this.currentOwner : this.book.getSheetByName(node.sheet);
      if (!sheet) throw new Fail('#REF!');
      return new RangeDesc(sheet, node.addr.row, node.addr.col, node.addr.row, node.addr.col);
    }
    if (node.type === 'range') {
      const sheet = node.sheet === null ? this.currentOwner : this.book.getSheetByName(node.sheet);
      if (!sheet) throw new Fail('#REF!');
      return new RangeDesc(sheet, node.from.row, node.from.col, node.to.row, node.to.col);
    }
    return null;
  }

  asRange(node, ownerSheet) {
    const n = unwrap(node);
    this.currentOwner = ownerSheet;
    if (n.type === 'ref' || n.type === 'range') return this.resolveReferenceNode(n);
    if (n.type === 'name') return this.resolveNameRange(n.name, ownerSheet);
    return null;
  }

  requireRange(ctx, node) {
    const r = ctx.asRange(node);
    if (r) return r;
    ctx.scalar(node);
    throw new Fail('#VALUE!');
  }

  argAsRangeOrScalar(node, ownerSheet) {
    const n = unwrap(node);
    if (n.type === 'ref' || n.type === 'range' || n.type === 'name') {
      const range = this.asRange(node, ownerSheet);
      if (range) return { range };
    }
    return { value: this.scalar(this.evalNode(node, ownerSheet)) };
  }

  scalar(v) {
    if (v instanceof RangeDesc) throw new Fail('#VALUE!');
    if (isError(v)) throw new Fail(v.code);
    return v;
  }

  evaluateFormula(ast, ownerSheet) {
    this.currentOwner = ownerSheet;
    try {
      let v = this.evalNode(ast, ownerSheet);
      if (v instanceof RangeDesc) throw new Fail('#VALUE!');
      if (isError(v)) throw new Fail(v.code);
      if (v === null) v = 0n;
      return v;
    } catch (e) {
      if (e instanceof Fail) return new CellError(e.code);
      throw e;
    }
  }

  evalNode(node, ownerSheet) {
    switch (node.type) {
      case 'number': return node.value;
      case 'string': return node.value;
      case 'bool': return node.value;
      case 'error': throw new Fail(node.code);
      case 'paren': return this.evalNode(node.expr, ownerSheet);
      case 'ref': {
        const range = this.asRange(node, ownerSheet);
        return this.cellValue(range.sheetObj, node.addr.row, node.addr.col);
      }
      case 'range': {
        const range = this.asRange(node, ownerSheet);
        return range;
      }
      case 'name': {
        const range = this.asRange(node, ownerSheet);
        if (range.rows === 1 && range.cols === 1) {
          return this.cellValue(range.sheetObj, range.fromRow, range.fromCol);
        }
        return range;
      }
      case 'unary': {
        const v = this.scalar(this.evalNode(node.arg, ownerSheet));
        const n = toNumber(v);
        const res = node.op === '-' ? negNum(n) : n;
        const checked = checkNum(res);
        if (checked === null) throw new Fail('#NUM!');
        return checked;
      }
      case 'chain': {
        let left = this.scalar(this.evalNode(node.items[0].node, ownerSheet));
        for (let i = 1; i < node.items.length; i++) {
          const it = node.items[i];
          const right = this.scalar(this.evalNode(it.node, ownerSheet));
          left = this.binary(it.op, left, right);
        }
        return left;
      }
      case 'call':
        return this.call(node, ownerSheet);
      default:
        throw new Error(`неизвестный узел ${node.type}`);
    }
  }

  binary(op, a, b) {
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
        const r = divNum(x, y);
        if (r === null) throw new Fail('#NUM!');
        return r;
      }
      case '&':
        return toText(a) + toText(b);
      case '=': return compareValues(a, b) === 0 && this.sameCompareType(a, b);
      case '<>': return !(compareValues(a, b) === 0 && this.sameCompareType(a, b));
      case '<': return compareValues(a, b) < 0;
      case '<=': return compareValues(a, b) <= 0;
      case '>': return compareValues(a, b) > 0;
      case '>=': return compareValues(a, b) >= 0;
      default: throw new Error(`операция ${op}`);
    }
  }

  sameCompareType(a, b) {
    if (a === null || b === null) return true;
    return typeOf(a) === typeOf(b);
  }

  call(node, ownerSheet) {
    const { name, args } = node;
    if (name === 'IF') {
      const cond = toCondition(this.scalar(this.evalNode(args[0], ownerSheet)));
      if (cond) {
        if (args.length < 2) throw new Fail('#VALUE!');
        return this.evalNode(args[1], ownerSheet);
      }
      return args.length > 2 ? this.evalNode(args[2], ownerSheet) : false;
    }
    if (name === 'IFERROR') {
      try {
        const v = this.evalNode(args[0], ownerSheet);
        if (v instanceof RangeDesc) throw new Fail('#VALUE!');
        if (isError(v)) return this.scalar(this.evalNode(args[1], ownerSheet));
        return v;
      } catch (e) {
        if (e instanceof Fail) return this.scalar(this.evalNode(args[1], ownerSheet));
        throw e;
      }
    }
    const fn = FUNCTIONS[name];
    if (!fn) throw new Fail('#NAME?');
    const ctx = {
      asRange: (arg) => this.asRange(arg, ownerSheet),
      requireRange: (arg) => {
        const r = this.asRange(arg, ownerSheet);
        if (r) return r;
        this.scalar(this.evalNode(arg, ownerSheet));
        throw new Fail('#VALUE!');
      },
      scalar: (arg) => this.scalar(this.evalNode(arg, ownerSheet)),
      arg: (arg) => this.argAsRangeOrScalar(arg, ownerSheet),
      rangeCells: (range) => this.rangeCells(range),
      rangeCellEntries: (range) => this.rangeCellEntries(range),
      cellValue: (sheetObj, row, col) => this.cellValue(sheetObj, row, col),
    };
    return fn.call(ctx, args);
  }
}
