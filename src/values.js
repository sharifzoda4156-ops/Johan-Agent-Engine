import { BookError } from './errors.js';
import {
  SCALE, addNum, checkNum, divNum, formatNumber, inLimit, isPlainDecimal,
  mulNum, parseDecimalRaw, subNum,
} from './decimal.js';

export class CellError {
  constructor(code) {
    this.code = code;
  }
}

export const isError = (v) => v instanceof CellError;
export const isNumber = (v) => typeof v === 'bigint';

export class Fail extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export const ERRORS = new Set(['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A', '#CYCLE!']);

export function typeOf(v) {
  if (v === null) return 'empty';
  if (typeof v === 'bigint') return 'number';
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'string') return 'text';
  if (isError(v)) return 'error';
  return 'empty';
}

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
  if (typeof v === 'string') return v;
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

/** Сравнение текста по кодовым точкам Unicode. */
export function compareStrings(a, b) {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const ca = a.codePointAt(i);
    const cb = b.codePointAt(j);
    if (ca !== cb) return ca < cb ? -1 : 1;
    i += ca > 0xffff ? 2 : 1;
    j += cb > 0xffff ? 2 : 1;
  }
  if (i < a.length) return 1;
  if (j < b.length) return -1;
  return 0;
}

function nullAs(other) {
  if (other === null) return null;
  if (typeof other === 'bigint') return 0n;
  if (typeof other === 'string') return '';
  if (typeof other === 'boolean') return false;
  return null;
}

export function compareValues(a, b) {
  if (a === null && b === null) return 0;
  if (a === null) a = nullAs(b);
  else if (b === null) b = nullAs(a);
  const ta = typeOf(a);
  const tb = typeOf(b);
  const rank = { number: 0, text: 1, bool: 2, error: 3, empty: -1 };
  if (ta !== tb) return rank[ta] < rank[tb] ? -1 : 1;
  if (ta === 'number') return a < b ? -1 : a > b ? 1 : 0;
  if (ta === 'text') return compareStrings(a, b);
  if (ta === 'bool') return a === b ? 0 : a ? 1 : -1;
  if (ta === 'error') return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
  return 0;
}

export function compareSameType(a, b) {
  const ta = typeOf(a);
  if (ta !== typeOf(b) || ta === 'empty' || ta === 'error') return null;
  if (ta === 'number') return a < b ? -1 : a > b ? 1 : 0;
  if (ta === 'text') return compareStrings(a, b);
  if (ta === 'bool') return a === b ? 0 : a ? 1 : -1;
  return null;
}

export function valueEquals(a, b) {
  const ta = typeOf(a);
  if (ta !== typeOf(b)) return false;
  if (ta === 'empty') return true;
  if (ta === 'number') return a === b;
  if (ta === 'text') return a === b;
  if (ta === 'bool') return a === b;
  if (ta === 'error') return a.code === b.code;
  return false;
}

/** Разбор ввода ячейки (не формулы, не пустой строки). */
const SIGNED_DECIMAL = /^[+-]?[0-9]+(?:\.[0-9]+)?$/;

export function parseInput(input) {
  if (input[0] === "'") return { kind: 'text', value: input.slice(1) };
  if (SIGNED_DECIMAL.test(input)) {
    const n = parseDecimalRaw(input);
    if (n === null || !inLimit(n)) throw new BookError('VALIDATION', 'число вне предела');
    return { kind: 'number', value: n };
  }
  const up = input.toUpperCase();
  if (up === 'TRUE') return { kind: 'bool', value: true };
  if (up === 'FALSE') return { kind: 'bool', value: false };
  return { kind: 'text', value: input };
}

/** Остаток условия SUMIF после оператора сравнения: правила ввода. */
export function parseConditionValue(text) {
  if (text === '') return '';
  if (text[0] === "'") return text.slice(1);
  if (SIGNED_DECIMAL.test(text)) {
    const n = parseDecimalRaw(text);
    if (n === null || !inLimit(n)) throw new Fail('#VALUE!');
    return n;
  }
  const up = text.toUpperCase();
  if (up === 'TRUE') return true;
  if (up === 'FALSE') return false;
  return text;
}

export function parseStoredValue(type, value) {
  if (type === 'number') {
    if (typeof value !== 'string') return null;
    if (!/^-?[0-9]+(?:\.[0-9]+)?$/.test(value)) return null;
    if (value.startsWith('-0') && Number(value) === 0) {
      // формат допускает только нормальную запись без -0
      if (value !== '-0' && !value.startsWith('-0.')) return null;
    }
    const n = parseDecimalRaw(value);
    if (n === null || !inLimit(n)) return null;
    if (formatNumber(n) !== value) return null;
    return n;
  }
  if (type === 'text') {
    if (typeof value !== 'string') return null;
    return value;
  }
  if (type === 'bool') {
    if (typeof value !== 'boolean') return null;
    return value;
  }
  if (type === 'error') {
    if (typeof value !== 'string' || !ERRORS.has(value)) return null;
    return new CellError(value);
  }
  if (type === 'empty') {
    if (value !== null) return null;
    return null;
  }
  return null;
}

export function serializeValue(v) {
  const type = typeOf(v);
  if (type === 'empty') return { type, value: null };
  if (type === 'number') return { type, value: formatNumber(v) };
  if (type === 'text') return { type, value: v };
  if (type === 'bool') return { type, value: v };
  return { type: 'error', value: v.code };
}
