import { cellName, compareCells, parseCell } from './address.js';
import { Range, acceptsRange, call, knownFunction, scalar } from './functions.js';
import { parse } from './parser.js';
import { CellError, Fail, SCALE, checked, compare, decimal, isError, relation, rounded, toNumber, toText } from './values.js';

function binary(op, left, right) {
  if (isError(left)) throw new Fail(left.code);
  if (isError(right)) throw new Fail(right.code);
  const a = scalar(left);
  const b = scalar(right);
  switch (op) {
    case '+': return checked(toNumber(a) + toNumber(b));
    case '-': return checked(toNumber(a) - toNumber(b));
    case '*': return checked(rounded(toNumber(a) * toNumber(b), SCALE));
    case '/': return checked(rounded(toNumber(a) * SCALE, toNumber(b)));
    case '&': return toText(a) + toText(b);
    default: return relation(op, compare(a, b));
  }
}

export function evaluate(tree, sheet, context) {
  function run(node, wantsRange = false) {
    try {
      switch (node.type) {
        case 'group': return run(node.arg, wantsRange);
        case 'literal': return node.value;
        case 'error': return new CellError(node.code);
        case 'name': {
          const ref = context.name(node.name);
          return ref ? run(ref, wantsRange) : new CellError('#NAME?');
        }
        case 'ref': {
          const target = node.sheet ?? sheet;
          if (!context.hasSheet(target)) return new CellError('#REF!');
          const get = (row, col) => context.value(target, cellName({ row, col }));
          if (!wantsRange) return node.end ? new CellError('#VALUE!') : get(node.start.row, node.start.col);
          const end = node.end ?? node.start;
          return new Range(node.start, end, get, () => context.entries(target, node.start, end));
        }
        case 'unary': {
          const value = toNumber(scalar(run(node.arg)));
          return node.op === '-' ? -value : value;
        }
        case 'chain': {
          let result = run(node.first);
          for (const { op, node: term } of node.rest) {
            if (isError(result)) break;
            result = binary(op, result, run(term));
          }
          return result;
        }
        case 'call': {
          const { name, args } = node;
          if (name === 'IF') {
            const selected = toNumber(scalar(run(args[0]))) !== 0n ? args[1] : args[2];
            return selected ? run(selected) : false;
          }
          if (name === 'IFERROR') {
            const value = run(args[0]);
            return isError(value) ? run(args[1]) : value;
          }
          if (!knownFunction(name)) return new CellError('#NAME?');
          return call(name, args.map((arg, i) => run(arg, acceptsRange(name, i))));
        }
      }
    } catch (error) {
      if (!(error instanceof Fail)) throw error;
      return new CellError(error.code);
    }
  }
  return run(tree) ?? 0n;
}

// Adapter for the starter book while it still stores version 1 cells.
export class Evaluator {
  constructor(book) {
    this.book = book;
    this.cache = new Map();
    this.active = new Set();
  }

  value(sheet, addr) {
    const raw = this.book.sheetCells(sheet)?.[addr];
    if (raw === undefined) return null;
    if (typeof raw === 'number') return decimal(String(raw));
    if (typeof raw !== 'string' || !raw.startsWith('=')) return raw;
    const key = sheet + '!' + addr;
    if (this.cache.has(key)) return this.cache.get(key);
    if (this.active.has(key)) return new CellError('#CYCLE!');
    this.active.add(key);
    const book = this.book;
    const evaluator = this;
    const value = evaluate(parse(raw), sheet, {
      name(name) { return book.nameRef(name) ? parse('=' + book.nameRef(name)) : null; },
      hasSheet(name) { return book.sheetCells(name) !== undefined; },
      value: this.value.bind(this),
      *entries(target, start, end) {
        for (const addr of Object.keys(book.sheetCells(target)).sort(compareCells)) {
          const { row, col } = parseCell(addr);
          if (row >= start.row && row <= end.row && col >= start.col && col <= end.col) {
            yield { row, col, value: evaluator.value(target, addr) };
          }
        }
      },
    });
    this.active.delete(key);
    this.cache.set(key, value);
    return value;
  }
}
