// Значения ячейки: BigInt (число, масштаб 10^12), строка, boolean, null (пусто) или CellError.
import { formatNumber, parseDecimal, parseFormulaNumber, inRange } from './decimal.js';
import { compareCodePoints } from './address.js';

export class CellError {
  constructor(code) {
    this.code = code;
  }
}

export const isError = (v) => v instanceof CellError;

/** Прерывает вычисление формулы ошибкой. */
export class Fail extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export const NUMBER_RE = /^[+-]?[0-9]+(?:\.[0-9]+)?$/;

export function toNumber(v) {
  if (v === null) return 0n;
  if (typeof v === 'bigint') return v;
  if (typeof v === 'boolean') return v ? 1n * 10n ** 12n : 0n;
  throw new Fail('#VALUE!');
}

export function toText(v) {
  if (v === null) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'bigint') return formatNumber(v);
  if (isError(v)) return v.code;
  return v;
}

/** Условие: ноль/пусто — ложь, иное число и bool — по значению, текст — #VALUE!. */
export function toCondition(v) {
  if (v === null) return false;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'bigint') return v !== 0n;
  throw new Fail('#VALUE!');
}

export function compareValues(a, b) {
  // Ошибки сюда не передаются.
  if (a === null && b === null) return 0;
  if (a === null) {
    if (typeof b === 'bigint') a = 0n;
    else if (typeof b === 'boolean') a = false;
    else if (typeof b === 'string') a = '';
  } else if (b === null) {
    if (typeof a === 'bigint') b = 0n;
    else if (typeof a === 'boolean') b = false;
    else if (typeof a === 'string') b = '';
  }
  const rank = (v) => (typeof v === 'bigint' ? 0 : typeof v === 'string' ? 1 : 2);
  if (typeof a !== typeof b) return rank(a) - rank(b);
  if (typeof a === 'bigint') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'boolean') return a === b ? 0 : a ? 1 : -1;
  return compareCodePoints(a, b);
}

export function sameValue(a, b) {
  if (isError(a) && isError(b)) return a.code === b.code;
  if (a === null || b === null) return a === b;
  return typeof a === typeof b && a === b;
}

/** Разбор значения по правилам ввода (без формулы). Возвращает { type, value } или null. */
export function parseInputValue(input, { code = 'VALIDATION' } = {}) {
  if (input === '') return { type: 'empty', value: null };
  if (input[0] === "'") return { type: 'text', value: input.slice(1) };
  if (NUMBER_RE.test(input)) {
    const n = parseDecimal(input);
    if (n === null || !inRange(n)) {
      const e = new Error('число вне предела');
      e.code = code;
      e.isBookError = true;
      throw e;
    }
    return { type: 'number', value: n };
  }
  const up = input.toUpperCase();
  if (up === 'TRUE') return { type: 'bool', value: true };
  if (up === 'FALSE') return { type: 'bool', value: false };
  return { type: 'text', value: input };
}

/** Каноническая запись input, которая при повторном вводе даёт то же значение. */
export function canonicalInput(type, value) {
  if (type === 'empty' || value === null) return '';
  if (type === 'formula') return value; // уже канонический текст с =
  if (type === 'number') return formatNumber(value);
  if (type === 'bool') return value ? 'TRUE' : 'FALSE';
  if (type === 'error') return toText(value);
  const s = String(value);
  let needsQuote = false;
  if (s === '') needsQuote = true;
  else if (s[0] === '=' || s[0] === "'") needsQuote = true;
  else if (NUMBER_RE.test(s)) needsQuote = true;
  else if (s.toUpperCase() === 'TRUE' || s.toUpperCase() === 'FALSE') needsQuote = true;
  return needsQuote ? `'${s}` : s;
}

export function typeOf(v) {
  if (v === null) return 'empty';
  if (typeof v === 'bigint') return 'number';
  if (typeof v === 'boolean') return 'bool';
  return isError(v) ? 'error' : 'text';
}

export function valueToJson(v) {
  if (v === null) return null;
  if (typeof v === 'bigint') return formatNumber(v);
  if (typeof v === 'boolean') return v;
  if (isError(v)) return v.code;
  return v;
}

export function valueFromStored(type, value, code = 'BAD_FILE') {
  const bad = () => {
    const e = new Error('неверное значение ячейки');
    e.code = code;
    e.isBookError = true;
    throw e;
  };
  if (type === 'empty') {
    if (value !== null) bad();
    return null;
  }
  if (type === 'number') {
    if (typeof value !== 'string' || !/^-?[0-9]+(?:\.[0-9]+)?$/.test(value)) bad();
    const n = parseDecimal(value);
    if (n === null || !inRange(n) || formatNumber(n) !== value) bad();
    return n;
  }
  if (type === 'text') {
    if (typeof value !== 'string') bad();
    return value;
  }
  if (type === 'bool') {
    if (typeof value !== 'boolean') bad();
    return value;
  }
  if (type === 'error') {
    if (typeof value !== 'string' || !['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A', '#CYCLE!'].includes(value)) bad();
    return new CellError(value);
  }
  bad();
}

export function parseFormulaNumberValue(text) {
  const n = parseFormulaNumber(text);
  if (n === null || !inRange(n)) return null;
  return n;
}
