import { cellName } from './address.js';
import { CellError, Fail, isError } from './errors.js';
import {
  SCALE, absNum, addNum, averageNum, checkLimit, divNum, mulNum, negNum, roundNum, subNum,
} from './numbers.js';
import {
  compareValues, parseConditionInput, sameValue, toCondition, toNumber, toText, typeOf,
} from './values.js';

export const RANGE_MARK = Symbol('range');

function makeRange(sheetName, sheet, r1, c1, r2, c2) {
  return { [RANGE_MARK]: true, sheetName, sheet, r1, c1, r2, c2 };
}

const isRange = (v) => v !== null && typeof v === 'object' && v[RANGE_MARK] === true;

function unwrapGroup(node) {
  let n = node;
  while (n.type === 'group') n = n.inner;
  return n;
}

/** Вычисление AST по текущим значениям ячеек книги. */
export class Evaluator {
  constructor(book) {
    this.book = book;
  }

  isRangeNode(node) {
    const n = unwrapGroup(node);
    return n.type === 'ref' || n.type === 'range' || n.type === 'name';
  }

  cellValueAt(sheetName, row, col) {
    const sheet = this.book.sheetMap.get(sheetName);
    if (!sheet) throw new Fail('#REF!');
    const cell = sheet.cells.get(cellName({ row, col }));
    return cell ? cell.value : null;
  }

  resolveRangeNode(node, formulaSheet) {
    const n = unwrapGroup(node);
    if (n.type === 'ref') {
      const sheetName = n.sheet ?? formulaSheet;
      const sheet = this.book.sheetMap.get(sheetName);
      if (!sheet) throw new Fail('#REF!');
      return makeRange(sheetName, sheet, n.row, n.col, n.row, n.col);
    }
    if (n.type === 'range') {
      const sheetName = n.sheet ?? formulaSheet;
      const sheet = this.book.sheetMap.get(sheetName);
      if (!sheet) throw new Fail('#REF!');
      return makeRange(sheetName, sheet, n.from.row, n.from.col, n.to.row, n.to.col);
    }
    if (n.type === 'name') {
      const def = this.book.nameMap.get(n.name);
      if (!def) throw new Fail('#NAME?');
      if (def.refError) throw new Fail('#REF!');
      const sheet = this.book.sheetMap.get(def.sheet);
      if (!sheet) throw new Fail('#REF!');
      return makeRange(def.sheet, sheet, def.from.row, def.from.col, def.to.row, def.to.col);
    }
    throw new Fail('#VALUE!');
  }

  rangeArg(node, formulaSheet) {
    if (!this.isRangeNode(node)) throw new Fail('#VALUE!');
    return this.resolveRangeNode(node, formulaSheet);
  }

  rangeCells(range) {
    return range.sheet.queryRect(range.r1, range.c1, range.r2, range.c2);
  }

  evalScalar(node, formulaSheet) {
    const v = this.evalNode(node, formulaSheet);
    if (isRange(v)) throw new Fail('#VALUE!');
    if (isError(v)) throw new Fail(v.code);
    return v;
  }

  evalNode(node, sheet) {
    switch (node.type) {
      case 'literal':
        return node.value;
      case 'error':
        throw new Fail(node.code);
      case 'ref':
        return this.cellValueAt(node.sheet ?? sheet, node.row, node.col);
      case 'range':
        return this.resolveRangeNode(node, sheet);
      case 'name': {
        const def = this.book.nameMap.get(node.name);
        if (!def) throw new Fail('#NAME?');
        if (def.refError) throw new Fail('#REF!');
        if (def.isRange) return this.resolveRangeNode(node, sheet);
        return this.cellValueAt(def.sheet, def.from.row, def.from.col);
      }
      case 'group':
        return this.evalNode(node.inner, sheet);
      case 'unary': {
        const v = toNumber(this.evalScalar(node.arg, sheet));
        return node.op === '-' ? negNum(v) : v;
      }
      case 'chain': {
        let acc = this.evalScalar(node.args[0], sheet);
        for (let i = 0; i < node.ops.length; i++) {
          const right = this.evalScalar(node.args[i + 1], sheet);
          acc = this.applyBinary(node.ops[i], acc, right);
        }
        return acc;
      }
      case 'call':
        return this.call(node.name, node.args, sheet);
      default:
        throw new Error(`неизвестный узел ${node.type}`);
    }
  }

  applyBinary(op, a, b) {
    switch (op) {
      case '+': return addNum(toNumber(a), toNumber(b));
      case '-': return subNum(toNumber(a), toNumber(b));
      case '*': return mulNum(toNumber(a), toNumber(b));
      case '/': {
        const x = toNumber(a);
        const y = toNumber(b);
        if (y === 0n) throw new Fail('#DIV/0!');
        return divNum(x, y);
      }
      case '&': return toText(a) + toText(b);
      case '=': return compareValues(a, b) === 0;
      case '<>': return compareValues(a, b) !== 0;
      case '<': return compareValues(a, b) < 0;
      case '<=': return compareValues(a, b) <= 0;
      case '>': return compareValues(a, b) > 0;
      case '>=': return compareValues(a, b) >= 0;
      default:
        throw new Error(`неизвестная операция ${op}`);
    }
  }

  numbersFromArgs(args, sheet) {
    const out = [];
    for (const arg of args) {
      if (this.isRangeNode(arg)) {
        const range = this.resolveRangeNode(arg, sheet);
        for (const { cell } of this.rangeCells(range)) {
          const v = cell.value;
          if (isError(v)) throw new Fail(v.code);
          if (typeof v === 'bigint') out.push(v);
        }
      } else {
        out.push(toNumber(this.evalScalar(arg, sheet)));
      }
    }
    return out;
  }

  call(name, args, sheet) {
    switch (name) {
      case 'SUM': {
        let total = 0n;
        for (const v of this.numbersFromArgs(args, sheet)) total += v;
        return checkLimit(total);
      }
      case 'MIN': {
        const list = this.numbersFromArgs(args, sheet);
        if (!list.length) return 0n;
        let m = list[0];
        for (let i = 1; i < list.length; i++) if (list[i] < m) m = list[i];
        return m;
      }
      case 'MAX': {
        const list = this.numbersFromArgs(args, sheet);
        if (!list.length) return 0n;
        let m = list[0];
        for (let i = 1; i < list.length; i++) if (list[i] > m) m = list[i];
        return m;
      }
      case 'AVERAGE': {
        const list = this.numbersFromArgs(args, sheet);
        let total = 0n;
        for (const v of list) total += v;
        if (!list.length) throw new Fail('#DIV/0!');
        return averageNum(total, BigInt(list.length));
      }
      case 'COUNT': {
        let count = 0;
        for (const arg of args) {
          if (this.isRangeNode(arg)) {
            const range = this.resolveRangeNode(arg, sheet);
            for (const { cell } of this.rangeCells(range)) {
              if (typeof cell.value === 'bigint') count++;
            }
          } else {
            try {
              const v = this.evalScalar(arg, sheet);
              if (typeof v === 'bigint') count++;
            } catch (e) {
              if (!(e instanceof Fail)) throw e;
            }
          }
        }
        return checkLimit(BigInt(count) * SCALE);
      }
      case 'CONCAT': {
        const parts = [];
        for (const arg of args) {
          if (this.isRangeNode(arg)) {
            const range = this.resolveRangeNode(arg, sheet);
            for (const { cell } of this.rangeCells(range)) {
              if (isError(cell.value)) throw new Fail(cell.value.code);
              parts.push(toText(cell.value));
            }
          } else {
            parts.push(toText(this.evalScalar(arg, sheet)));
          }
        }
        return parts.join('');
      }
      case 'AND':
      case 'OR': {
        const values = [];
        for (const arg of args) {
          if (this.isRangeNode(arg)) {
            const range = this.resolveRangeNode(arg, sheet);
            for (const { cell } of this.rangeCells(range)) {
              const v = cell.value;
              if (isError(v)) throw new Fail(v.code);
              if (v === null || typeof v === 'string') continue;
              values.push(toCondition(v));
            }
          } else {
            values.push(toCondition(this.evalScalar(arg, sheet)));
          }
        }
        if (!values.length) throw new Fail('#VALUE!');
        return name === 'AND' ? values.every(Boolean) : values.some(Boolean);
      }
      case 'IF': {
        const cond = toCondition(this.evalScalar(args[0], sheet));
        if (cond) return this.evalScalar(args[1], sheet);
        if (args.length === 3) return this.evalScalar(args[2], sheet);
        return false;
      }
      case 'IFERROR': {
        try {
          return this.evalScalar(args[0], sheet);
        } catch (e) {
          if (e instanceof Fail) return this.evalScalar(args[1], sheet);
          throw e;
        }
      }
      case 'NOT':
        return !toCondition(this.evalScalar(args[0], sheet));
      case 'ROUND': {
        const x = toNumber(this.evalScalar(args[0], sheet));
        let digits = 0;
        if (args.length > 1) {
          const n = toNumber(this.evalScalar(args[1], sheet));
          if (n % SCALE !== 0n) throw new Fail('#NUM!');
          const d = n / SCALE;
          if (d < -12n || d > 12n) throw new Fail('#NUM!');
          digits = Number(d);
        }
        return roundNum(x, digits);
      }
      case 'ABS':
        return absNum(toNumber(this.evalScalar(args[0], sheet)));
      case 'LEN': {
        const s = toText(this.evalScalar(args[0], sheet));
        return checkLimit(BigInt([...s].length) * SCALE);
      }
      case 'SUMIF':
        return this.callSumif(args, sheet);
      case 'MATCH':
        return this.callMatch(args, sheet);
      case 'INDEX':
        return this.callIndex(args, sheet);
      default:
        throw new Fail('#NAME?');
    }
  }

  callSumif(args, sheet) {
    const where = this.rangeArg(args[0], sheet);
    let condition = this.evalScalar(args[1], sheet);
    const what = args.length === 3 ? this.rangeArg(args[2], sheet) : where;
    const rows = where.r2 - where.r1 + 1;
    const cols = where.c2 - where.c1 + 1;
    if (rows !== what.r2 - what.r1 + 1 || cols !== what.c2 - what.c1 + 1) {
      throw new Fail('#VALUE!');
    }
    if (condition === null) condition = 0n;
    else if (typeof condition === 'string' && condition === '') condition = 0n;

    let op = '=';
    let sample = condition;
    if (typeof condition === 'string') {
      const prefix = ['<>', '<=', '>=', '=', '<', '>'].find((p) => condition.startsWith(p));
      if (prefix) {
        op = prefix;
        sample = parseConditionInput(condition.slice(prefix.length));
      }
    }
    const sampleType = typeOf(sample);
    let total = 0n;
    for (const entry of this.rangeCells(where)) {
      const cellVal = entry.cell.value;
      if (cellVal === null || isError(cellVal)) continue;
      const cellType = typeOf(cellVal);
      let match;
      if (op === '=') match = cellType === sampleType && sameValue(cellVal, sample);
      else if (op === '<>') match = cellType !== sampleType ? true : !sameValue(cellVal, sample);
      else if (cellType !== sampleType) match = false;
      else {
        const cmp = compareValues(cellVal, sample);
        if (op === '<') match = cmp < 0;
        else if (op === '<=') match = cmp <= 0;
        else if (op === '>') match = cmp > 0;
        else match = cmp >= 0;
      }
      if (!match) continue;
      const r = what.r1 + (entry.row - where.r1);
      const c = what.c1 + (entry.col - where.c1);
      const target = what.sheet.cells.get(cellName({ row: r, col: c }));
      const v = target ? target.value : null;
      if (isError(v)) throw new Fail(v.code);
      if (typeof v === 'bigint') total += v;
    }
    return checkLimit(total);
  }

  callMatch(args, sheet) {
    let x = this.evalScalar(args[0], sheet);
    const range = this.rangeArg(args[1], sheet);
    if (x === null) x = 0n;
    const rows = range.r2 - range.r1 + 1;
    const cols = range.c2 - range.c1 + 1;
    if (rows !== 1 && cols !== 1) throw new Fail('#VALUE!');
    const xt = typeOf(x);
    for (const entry of this.rangeCells(range)) {
      const v = entry.cell.value;
      if (isError(v)) continue;
      if (typeOf(v) === xt && sameValue(v, x)) {
        const idx = rows === 1 ? entry.col - range.c1 + 1 : entry.row - range.r1 + 1;
        return BigInt(idx) * SCALE;
      }
    }
    throw new Fail('#N/A');
  }

  callIndex(args, sheet) {
    const range = this.rangeArg(args[0], sheet);
    const rv = toNumber(this.evalScalar(args[1], sheet));
    const cv = args.length === 3 ? toNumber(this.evalScalar(args[2], sheet)) : SCALE;
    if (rv % SCALE !== 0n || cv % SCALE !== 0n) throw new Fail('#REF!');
    const r = rv / SCALE;
    const c = cv / SCALE;
    const rows = BigInt(range.r2 - range.r1 + 1);
    const cols = BigInt(range.c2 - range.c1 + 1);
    if (r < 1n || r > rows || c < 1n || c > cols) throw new Fail('#REF!');
    const cell = range.sheet.cells.get(cellName({
      row: range.r1 + Number(r) - 1, col: range.c1 + Number(c) - 1,
    }));
    return cell ? cell.value : null;
  }
}

/** Вычисляет формулу ячейки; возвращает значение (никогда не пусто и не диапазон). */
export function evaluateFormula(book, ast, formulaSheet) {
  const ev = new Evaluator(book);
  try {
    let value = ev.evalScalar(ast, formulaSheet);
    if (value === null) value = 0n;
    return value;
  } catch (e) {
    if (e instanceof Fail) return new CellError(e.code);
    throw e;
  }
}
