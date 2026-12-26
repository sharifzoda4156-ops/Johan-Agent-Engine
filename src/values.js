// Значения: число (BigInt масштаба 10^-12), строка, true/false, E (ошибка), null (пусто).
import { DEC_RE, inLimit, toScaled, scaledToString } from './decimal.js';

export const ERRORS = ['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A', '#CYCLE!'];

export class E {
  constructor(code) { this.code = code; }
}
export const isError = (v) => v instanceof E && typeof v.code === 'string';
export const ERR = Object.fromEntries(ERRORS.map((c) => [c, new E(c)]));

/** Прерывает вычисление ошибкой (в глубину). */
export class Fail extends Error {
  constructor(code) { super(code); this.code = code; }
}
export const fail = (code) => { throw new Fail(code); };

/** «Как число»: true 1, false 0, пусто 0, текст — #VALUE!, ошибка — её код. */
export function toNumber(v) {
  if (v === null) return 0n;
  if (typeof v === 'bigint') return v;
  if (typeof v === 'boolean') return v ? 10n ** 12n : 0n;
  if (isError(v)) throw new Fail(v.code);
  throw new Fail('#VALUE!');
}

/** «Как текст». */
export function toText(v) {
  if (v === null) return '';
  if (typeof v === 'bigint') return scaledToString(v);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (isError(v)) return v.code;
  return v;
}

/** «Как условие»: ноль и пусто — ложь, другое число — истина, текст — #VALUE!. */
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
  if (isError(v)) return 'error';
  return 'text';
}

/** type/value для get(): число — строка обычной записью, пусто — null. */
export const valueOut = (v) => (typeof v === 'bigint' ? scaledToString(v) : isError(v) ? v.code : v);

/** Сравнение по docs/functions.md (ошибки уже распространены). */
export function compare(a, b) {
  if (a === null && b === null) return 0;
  if (a === null) {
    if (b === false) return 0;
    if (b === true) return -1;
    if (typeof b === 'bigint') return b === 0n ? 0 : b > 0n ? -1 : 1;
    return -1; // пусто (0) меньше текста
  }
  if (b === null) return -compare(b, a);
  if (typeof a === 'bigint' && typeof b === 'bigint') return a < b ? -1 : a > b ? 1 : 0;
  const ta = a === null ? 0 : typeof a === 'bigint' ? 1 : typeof a === 'string' ? 2 : 3;
  const tb = b === null ? 0 : typeof b === 'bigint' ? 1 : typeof b === 'string' ? 2 : 3;
  if (ta !== tb) return ta - tb;
  if (typeof a === 'boolean') return a === b ? 0 : a ? 1 : -1;
  return a === b ? 0 : a < b ? -1 : 1;
}

/** Ввод человека (не формула): { type, value } либо Fail(VALIDATION) при числе вне предела. */
export function parseInput(input) {
  if (input[0] === "'") return { type: 'text', value: input.slice(1) };
  if (DEC_RE.test(input)) {
    const n = toScaled(input);
    if (!inLimit(n)) fail('VALIDATION');
    return { type: 'number', value: n };
  }
  if (input.toUpperCase() === 'TRUE') return { type: 'bool', value: true };
  if (input.toUpperCase() === 'FALSE') return { type: 'bool', value: false };
  return { type: 'text', value: input };
}
