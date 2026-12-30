export const SCALE = 10n ** 12n;
const LIMIT = 10n ** 18n * SCALE;
export const DECIMAL = /^[+-]?[0-9]+(?:\.[0-9]+)?$/u;
export const ERROR_CODES = new Set(['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A', '#CYCLE!']);

export class CellError {
  constructor(code) { this.code = code; }
}

export const isError = (value) => value instanceof CellError;

export class Fail extends Error {
  constructor(code) { super(code); this.code = code; }
}

export function rounded(numerator, denominator) {
  if (denominator === 0n) throw new Fail('#DIV/0!');
  if (denominator < 0n) return rounded(-numerator, -denominator);
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder * 2n >= denominator) return quotient + 1n;
  if (remainder * -2n >= denominator) return quotient - 1n;
  return quotient;
}

export function checked(number) {
  if (number <= -LIMIT || number >= LIMIT) throw new Fail('#NUM!');
  return number;
}

export function decimal(text) {
  const negative = text.startsWith('-');
  const [whole, fraction = ''] = text.replace(/^[+-]/, '').split('.');
  const magnitude = BigInt(whole) * SCALE + BigInt(fraction.slice(0, 12).padEnd(12, '0'))
    + (fraction[12] >= '5' ? 1n : 0n);
  return checked(negative ? -magnitude : magnitude);
}

export function toNumber(value) {
  if (isError(value)) throw new Fail(value.code);
  if (typeof value === 'bigint') return value;
  if (value === null || value === false) return 0n;
  if (value === true) return SCALE;
  throw new Fail('#VALUE!');
}

export function toText(value) {
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (isError(value)) return value.code;
  if (typeof value !== 'bigint') return String(value);
  const magnitude = value < 0n ? -value : value;
  const fraction = String(magnitude % SCALE).padStart(12, '0').replace(/0+$/, '');
  return `${value < 0n ? '-' : ''}${magnitude / SCALE}${fraction ? '.' + fraction : ''}`;
}

export function parseInput(input) {
  if (input.startsWith("'")) return input.slice(1);
  if (DECIMAL.test(input)) return decimal(input);
  if (/^true$/i.test(input)) return true;
  if (/^false$/i.test(input)) return false;
  return input;
}

export function typeOf(value) {
  if (value === null) return 'empty';
  if (typeof value === 'bigint') return 'number';
  if (typeof value === 'boolean') return 'bool';
  return isError(value) ? 'error' : 'text';
}

export function serializeValue(value) {
  const type = typeOf(value);
  return { type, value: type === 'number' || type === 'error' ? toText(value) : value };
}

export const sameValue = (left, right) => left === right
  || (isError(left) && isError(right) && left.code === right.code);

export function compareText(a, b) {
  const left = a[Symbol.iterator]();
  const right = b[Symbol.iterator]();
  while (true) {
    const x = left.next();
    const y = right.next();
    if (x.done || y.done) return Number(y.done) - Number(x.done);
    if (x.value !== y.value) return x.value.codePointAt(0) - y.value.codePointAt(0);
  }
}

const ranks = { number: 0, text: 1, bool: 2 };
const defaults = { number: 0n, text: '', bool: false, empty: null };

export function compare(left, right) {
  if (left === null) left = defaults[typeOf(right)];
  if (right === null) right = defaults[typeOf(left)];
  const a = typeOf(left);
  const b = typeOf(right);
  if (a !== b) return ranks[a] - ranks[b];
  if (a === 'text') return compareText(left, right);
  return left < right ? -1 : left > right ? 1 : 0;
}

export function relation(operator, order) {
  switch (operator) {
    case '=': return order === 0;
    case '<>': return order !== 0;
    case '<': return order < 0;
    case '>': return order > 0;
    case '<=': return order <= 0;
    case '>=': return order >= 0;
  }
}
