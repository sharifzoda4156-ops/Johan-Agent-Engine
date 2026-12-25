// Значения: число (BigInt, см. decimal.js), строка, true/false, null (пусто) или CellError.
import { SCALE, formatDecimal, inRange, parseDecimal } from './decimal.js';

export class CellError {
  constructor(code) {
    this.code = code;
  }
}

export const isError = (v) => v instanceof CellError;

export const DIV0 = new CellError('#DIV/0!');
export const VALUE = new CellError('#VALUE!');
export const REF = new CellError('#REF!');
export const NAME = new CellError('#NAME?');
export const NUM = new CellError('#NUM!');
export const NA = new CellError('#N/A');
export const CYCLE = new CellError('#CYCLE!');

export const ERRORS = new Map([DIV0, VALUE, REF, NAME, NUM, NA, CYCLE].map((e) => [e.code, e]));

export const number = (v) => (inRange(v) ? v : NUM);

export function toNumber(v) {
  if (v === null) return 0n;
  if (typeof v === 'bigint') return v;
  if (typeof v === 'boolean') return v ? SCALE : 0n;
  return isError(v) ? v : VALUE;
}

export function toText(v) {
  if (v === null) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'bigint') return formatDecimal(v);
  return isError(v) ? v.code : v;
}

/** Как условие: ноль и пусто это «ложь», текст даёт #VALUE!. */
export function toCondition(v) {
  const n = toNumber(v);
  return isError(n) ? n : n !== 0n;
}

export function typeOf(v) {
  if (v === null) return 'empty';
  if (typeof v === 'bigint') return 'number';
  if (typeof v === 'boolean') return 'bool';
  return isError(v) ? 'error' : 'text';
}

/** Значение в том виде, в каком его отдаёт get() и хранит файл. */
export function plain(v) {
  if (v === null || typeof v === 'boolean') return v;
  return toText(v);
}

/**
 * То, что ввёл человек, кроме формулы и пустой строки.
 * null — число вне предела.
 */
export function literal(input) {
  if (input[0] === "'") return input.slice(1);
  const n = parseDecimal(input);
  if (n !== undefined) return n;
  if (/^true$/i.test(input)) return true;
  if (/^false$/i.test(input)) return false;
  return input;
}

export const same = (a, b) => a === b || (isError(a) && isError(b) && a.code === b.code);

/** Порядок строк по кодовым точкам Unicode. */
export function compareText(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i === n ? a.length - b.length : a.codePointAt(i) - b.codePointAt(i);
}

const RANK = { bigint: 0, string: 1, boolean: 2 };
const EMPTY = { bigint: 0n, string: '', boolean: false };

/** <0, 0, >0; ошибок среди значений быть не должно. */
export function compare(a, b) {
  if (a === null) {
    if (b === null) return 0;
    a = EMPTY[typeof b];
  } else b ??= EMPTY[typeof a];
  if (typeof a !== typeof b) return RANK[typeof a] - RANK[typeof b];
  if (typeof a === 'string') return compareText(a, b);
  return a < b ? -1 : a > b ? 1 : 0;
}
