// Вычисление одной формулы. Значения ячеек, на которые она ссылается, уже посчитаны,
// поэтому рекурсии по ячейкам нет: глубина ограничена вложенностью самой формулы.
import { div, mul } from './decimal.js';
import { FUNCTIONS, LAZY } from './functions.js';
import { cellKey } from './coords.js';
import { CellError, DIV0, NAME, REF, VALUE, compare, isError, number, toNumber, toText } from './values.js';

/** Ссылка как аргумент: прямоугольник на листе; `single` — одна ячейка без двоеточия. */
export class Area {
  constructor(sheet, a, b) {
    this.sheet = sheet;
    this.single = b === null;
    this.r1 = a.r;
    this.c1 = a.c;
    this.r2 = (b ?? a).r;
    this.c2 = (b ?? a).c;
  }

  get rows() {
    return this.r2 - this.r1 + 1;
  }

  get cols() {
    return this.c2 - this.c1 + 1;
  }

  value(row, col) {
    return this.sheet.cells.get(cellKey(row, col))?.value ?? null;
  }

  /** Заполненные ячейки построчно: [ключ, значение]. */
  *filled() {
    for (const key of this.sheet.rect(this.r1, this.c1, this.r2, this.c2)) yield [key, this.sheet.cells.get(key).value];
  }

  /** Значение там, где ждут одно значение. */
  scalar() {
    return this.single ? this.value(this.r1, this.c1) : VALUE;
  }
}

export class Evaluator {
  /** `context`: sheet(имя) -> лист или undefined, names: Map имя -> ссылка или null. */
  constructor(context, host) {
    this.context = context;
    this.host = host;
  }

  /** Значение или Area. */
  operand(node) {
    switch (node.t) {
      case 'ref': return this.area(node.sheet ?? this.host, node);
      case 'name': {
        if (!this.context.names.has(node.name)) return NAME;
        const ref = this.context.names.get(node.name);
        return ref ? this.area(ref.sheet, ref) : REF;
      }
      case 'paren': return this.operand(node.x);
      case 'num':
      case 'str':
      case 'bool': return node.v;
      case 'err': return REF;
      case 'un': {
        const v = toNumber(this.scalar(node.x));
        return isError(v) || node.op === '+' ? v : -v;
      }
      case 'bin': {
        let value = this.scalar(node.first);
        for (const [op, x] of node.rest) value = binary(op, value, this.scalar(x));
        return value;
      }
      default: return this.call(node);
    }
  }

  area(name, { a, b }) {
    const sheet = this.context.sheet(name);
    return sheet ? new Area(sheet, a, b) : REF;
  }

  scalar(node) {
    const v = this.operand(node);
    return v instanceof Area ? v.scalar() : v;
  }

  call({ name, args }) {
    if (Object.hasOwn(LAZY, name)) return LAZY[name]((arg) => this.scalar(arg), ...args);
    if (!Object.hasOwn(FUNCTIONS, name)) return NAME;
    return FUNCTIONS[name](...args.map((arg) => this.operand(arg)));
  }

  /** Значение формулы: пустой результат это 0. */
  run(tree) {
    return this.scalar(tree) ?? 0n;
  }
}

function binary(op, a, b) {
  if (isError(a)) return a;
  if (isError(b)) return b;
  switch (op) {
    case '&': return toText(a) + toText(b);
    case '=': return compare(a, b) === 0;
    case '<>': return compare(a, b) !== 0;
    case '<': return compare(a, b) < 0;
    case '<=': return compare(a, b) <= 0;
    case '>': return compare(a, b) > 0;
    case '>=': return compare(a, b) >= 0;
    default:
  }
  const x = toNumber(a);
  if (x instanceof CellError) return x;
  const y = toNumber(b);
  if (y instanceof CellError) return y;
  if (op === '+') return number(x + y);
  if (op === '-') return number(x - y);
  if (op === '*') return number(mul(x, y));
  return y === 0n ? DIV0 : number(div(x, y));
}
