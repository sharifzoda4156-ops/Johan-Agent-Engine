// Строгие значения ячеек: empty, number (BigInt * 10^12), text, bool, error.
import { compareCodePoints, formatDecimal, ONE, parseDecimalString, ZERO } from './decimal.js';
import { BookError } from './errors.js';

export const VALID_ERRORS = new Set([
  '#DIV/0!',
  '#VALUE!',
  '#REF!',
  '#NAME?',
  '#NUM!',
  '#N/A',
  '#CYCLE!',
]);

export const EMPTY = Object.freeze({ type: 'empty', value: null });
export const TRUE_VAL = Object.freeze({ type: 'bool', value: true });
export const FALSE_VAL = Object.freeze({ type: 'bool', value: false });

const ERR_CACHE = new Map();
for (const code of VALID_ERRORS) {
  ERR_CACHE.set(code, Object.freeze({ type: 'error', value: code }));
}

export const numVal = (v) => ({ type: 'number', value: v });
export const textVal = (s) => ({ type: 'text', value: s });
export const boolVal = (b) => (b ? TRUE_VAL : FALSE_VAL);
export const errVal = (code) => ERR_CACHE.get(code) ?? Object.freeze({ type: 'error', value: code });

export const isError = (v) => v !== null && typeof v === 'object' && v.type === 'error';

/** Прерывает вычисление формулы ошибкой. */
export class Fail extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function valuesEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || a.type !== b.type) return false;
  return a.value === b.value;
}

/** Значение «как число» по docs/functions.md. */
export function toNumber(v) {
  if (v.type === 'error') throw new Fail(v.value);
  if (v.type === 'number') return v.value;
  if (v.type === 'bool') return v.value ? ONE : ZERO;
  if (v.type === 'empty') return ZERO;
  throw new Fail('#VALUE!');
}

/** Значение «как текст» по docs/functions.md (ошибка распространяется). */
export function toText(v) {
  if (v.type === 'error') throw new Fail(v.value);
  if (v.type === 'empty') return '';
  if (v.type === 'bool') return v.value ? 'TRUE' : 'FALSE';
  if (v.type === 'number') return formatDecimal(v.value);
  return v.value;
}

/** Отображение значения для display() и text (ошибка — своим кодом). */
export function displayValue(v) {
  if (v.type === 'error') return v.value;
  return toText(v);
}

/** Внешнее представление для get() / cells() / JSON v2. */
export function toPublicValue(v) {
  if (v.type === 'number') return formatDecimal(v.value);
  return v.value;
}

/** Значение «как условие» по docs/functions.md. */
export function toBool(v) {
  if (v.type === 'error') throw new Fail(v.value);
  if (v.type === 'bool') return v.value;
  if (v.type === 'number') return v.value !== ZERO;
  if (v.type === 'empty') return false;
  throw new Fail('#VALUE!');
}

const TYPE_RANK = { number: 0, text: 1, bool: 2 };

/**
 * Сравнение двух скалярных неошибочных значений по docs/functions.md:
 * empty приводится к типу второй стороны; number < text < bool; текст по кодовым точкам.
 */
export function compareValues(a, b) {
  if (a.type === 'empty' && b.type === 'empty') return 0;
  let x = a;
  let y = b;
  if (x.type === 'empty') {
    if (y.type === 'number') x = numVal(ZERO);
    else if (y.type === 'text') x = textVal('');
    else if (y.type === 'bool') x = FALSE_VAL;
  } else if (y.type === 'empty') {
    if (x.type === 'number') y = numVal(ZERO);
    else if (x.type === 'text') y = textVal('');
    else if (x.type === 'bool') y = FALSE_VAL;
  }
  if (x.type !== y.type) {
    return TYPE_RANK[x.type] - TYPE_RANK[y.type];
  }
  if (x.type === 'number') {
    return x.value < y.value ? -1 : x.value > y.value ? 1 : 0;
  }
  if (x.type === 'bool') {
    return (x.value ? 1 : 0) - (y.value ? 1 : 0);
  }
  return compareCodePoints(x.value, y.value);
}

/**
 * Разбор неформульного ввода (раздел 2):
 * - ' в начале -> текст после апострофа
 * - [+-]?цифры(.цифры)? -> число (округляется до 12 знаков; вне предела -> VALIDATION)
 * - true/false в любом регистре -> bool
 * - всё остальное -> текст как есть
 */
export function parseLiteralInput(input) {
  if (typeof input !== 'string') throw new BookError('VALIDATION', 'input должен быть строкой');
  if (input === '') return EMPTY;
  if (input[0] === "'") return textVal(input.slice(1));
  const dec = parseDecimalString(input, { allowSign: true });
  if (dec.ok) return numVal(dec.value);
  if (dec.reason === 'overflow') {
    throw new BookError('VALIDATION', `число вне предела: ${input}`);
  }
  const upper = input.toUpperCase();
  if (upper === 'TRUE') return TRUE_VAL;
  if (upper === 'FALSE') return FALSE_VAL;
  return textVal(input);
}

/**
 * Подбирает input для текстового значения при переносе v1 -> v2,
 * чтобы parseLiteralInput(input) давал точно textVal(str).
 */
export function encodeTextInput(str) {
  if (str === '' || str[0] === '=' || str[0] === "'") return `'${str}`;
  const up = str.toUpperCase();
  if (up === 'TRUE' || up === 'FALSE') return `'${str}`;
  if (/^[+-]?[0-9]+(?:\.[0-9]+)?$/.test(str)) return `'${str}`;
  return str;
}
