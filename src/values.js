// Значения: число (BigInt * 10^-12), строка, true/false, null (пусто) или CellError.
import { BookError, CellError, Fail, isError } from './errors.js';
import { LIMIT_UNITS, SCALE, formatNumber, inLimit, parseDecimal } from './numbers.js';

export { CellError, Fail, isError };

export const BOOL_TRUE = SCALE;
export const BOOL_FALSE = 0n;

export function toNumber(v) {
  if (v === null) return 0n;
  if (typeof v === 'bigint') return v;
  if (typeof v === 'boolean') return v ? SCALE : 0n;
  if (isError(v)) throw new Fail(v.code);
  throw new Fail('#VALUE!');
}

export function toText(v) {
  if (v === null) return '';
  if (typeof v === 'bigint') return formatNumber(v);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (isError(v)) return v.code;
  return String(v);
}

export function toCondition(v) {
  if (v === null) return false;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'bigint') return v !== 0n;
  if (isError(v)) throw new Fail(v.code);
  throw new Fail('#VALUE!');
}

export function typeOf(v) {
  if (v === null) return 'empty';
  if (typeof v === 'bigint') return 'number';
  if (typeof v === 'boolean') return 'bool';
  return isError(v) ? 'error' : 'text';
}

/** Значение для get()/файла: число и ошибка строками, bool булевым, пусто null. */
export function publicValue(v) {
  if (v === null) return null;
  if (typeof v === 'bigint') return formatNumber(v);
  if (typeof v === 'boolean') return v;
  if (isError(v)) return v.code;
  return v;
}

export function sameValue(a, b) {
  if (a === null || b === null) return a === b;
  if (typeof a === 'bigint' && typeof b === 'bigint') return a === b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return a === b;
  if (typeof a === 'string' && typeof b === 'string') return a === b;
  if (isError(a) && isError(b)) return a.code === b.code;
  return false;
}

export function compareCodePoints(a, b) {
  const ai = a[Symbol.iterator]();
  const bi = b[Symbol.iterator]();
  while (true) {
    const x = ai.next();
    const y = bi.next();
    if (x.done || y.done) return x.done ? (y.done ? 0 : -1) : 1;
    const cx = x.value.codePointAt(0);
    const cy = y.value.codePointAt(0);
    if (cx !== cy) return cx < cy ? -1 : 1;
  }
}

function rank(v) {
  if (typeof v === 'bigint') return 0;
  if (typeof v === 'string') return 1;
  return 2; // bool
}

/** Сравнение значений по правилам docs/functions.md; ошибки сюда не попадают. */
export function compareValues(a, b) {
  if (a === null && b === null) return 0;
  if (a === null) {
    if (typeof b === 'bigint') a = 0n;
    else if (typeof b === 'string') a = '';
    else if (typeof b === 'boolean') a = false;
  } else if (b === null) {
    if (typeof a === 'bigint') b = 0n;
    else if (typeof a === 'string') b = '';
    else if (typeof a === 'boolean') b = false;
  }
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (ra === 0) return a === b ? 0 : (a < b ? -1 : 1);
  if (ra === 1) return compareCodePoints(a, b);
  if (a === b) return 0;
  return a ? 1 : -1;
}

export function valuesEqualForSumif(a, b) {
  if (typeOf(a) !== typeOf(b)) return false;
  return sameValue(a, b);
}

/** Не формула: значение ячейки по правилам ввода. */
export function parseInput(input) {
  if (input[0] === "'") return input.slice(1);
  if (/^[+-]?[0-9]+(?:\.[0-9]+)?$/.test(input)) {
    const n = parseDecimal(input);
    if (n === null || !inLimit(n)) throw new BookError('VALIDATION', 'число вне предела');
    return n;
  }
  const up = input.toUpperCase();
  if (up === 'TRUE') return true;
  if (up === 'FALSE') return false;
  return input;
}

/** Остаток условия SUMIF по правилам ввода; пустая строка — пустой текст. */
export function parseConditionInput(text) {
  if (text === '') return '';
  if (text[0] === "'") return text.slice(1);
  if (/^[+-]?[0-9]+(?:\.[0-9]+)?$/.test(text)) {
    const n = parseDecimal(text);
    if (n === null) return text;
    if (!inLimit(n)) throw new Fail('#NUM!');
    return n;
  }
  const up = text.toUpperCase();
  if (up === 'TRUE') return true;
  if (up === 'FALSE') return false;
  return text;
}

export function errorValue(code) {
  return new CellError(code);
}

export { LIMIT_UNITS };
