// Функции формул. Аргумент приходит вычисленным: значение (в том числе ошибка) или Area.
// Сначала ищется первая ошибка слева направо, потом проверяются типы.
import { SCALE, abs, divRound, round } from './decimal.js';
import { keyCol, keyRow } from './coords.js';
import { Area } from './evaluator.js';
import { DIV0, NA, NUM, REF, VALUE, compare, isError, literal, number, toCondition, toNumber, toText } from './values.js';

const scalar = (v) => (v instanceof Area ? v.scalar() : v);

/** Первая ошибка среди аргументов, в том числе внутри диапазонов. */
function firstError(args) {
  for (const arg of args) {
    if (isError(arg)) return arg;
    if (arg instanceof Area) {
      for (const [, v] of arg.filled()) if (isError(v)) return v;
    }
  }
  return null;
}

/** Числа из диапазонов и остальные аргументы «как число»; может вернуть ошибку. */
function numbers(args) {
  const error = firstError(args);
  if (error) return error;
  const out = [];
  for (const arg of args) {
    if (arg instanceof Area) {
      for (const [, v] of arg.filled()) if (typeof v === 'bigint') out.push(v);
    } else {
      const n = toNumber(arg);
      if (isError(n)) return n;
      out.push(n);
    }
  }
  return out;
}

const overNumbers = (fn) => (...args) => {
  const list = numbers(args);
  return isError(list) ? list : fn(list);
};

const sum = (list) => list.reduce((a, b) => a + b, 0n);
const extreme = (better) => overNumbers((list) => (list.length ? list.reduce((a, b) => (better(b, a) ? b : a)) : 0n));

function logical(args, combine) {
  const error = firstError(args);
  if (error) return error;
  const out = [];
  for (const arg of args) {
    if (arg instanceof Area) {
      for (const [, v] of arg.filled()) if (typeof v !== 'string') out.push(toCondition(v));
    } else {
      const v = toCondition(arg);
      if (isError(v)) return v;
      out.push(v);
    }
  }
  return out.length ? combine(out) : VALUE;
}

/** Функция от значений: range-аргументы в ней только «одна ячейка». */
const ofValues = (fn) => (...args) => {
  const values = args.map(scalar);
  return values.find(isError) ?? fn(...values);
};

/** Целое число из значения или null. */
const whole = (n) => (n % SCALE === 0n ? Number(n / SCALE) : null);

const CONDITION = /^(<>|<=|>=|=|<|>)([\s\S]*)$/;
const TESTS = { '=': (d) => d === 0, '<': (d) => d < 0, '<=': (d) => d <= 0, '>': (d) => d > 0, '>=': (d) => d >= 0 };

/** Условие SUMIF -> проверка значения непустой ячейки без ошибки. */
function matcher(criterion) {
  const m = typeof criterion === 'string' ? CONDITION.exec(criterion) : null;
  const op = m ? m[1] : '=';
  // Число вне предела в остатке условия остаётся текстом.
  const sample = m ? (m[2] === '' ? '' : literal(m[2]) ?? m[2]) : criterion ?? 0n;
  if (op === '<>') return (v) => typeof v !== typeof sample || compare(v, sample) !== 0;
  return (v) => typeof v === typeof sample && TESTS[op](compare(v, sample));
}

export const FUNCTIONS = {
  SUM: overNumbers((list) => number(sum(list))),

  AVERAGE: overNumbers((list) => (list.length ? number(divRound(sum(list), BigInt(list.length))) : DIV0)),

  MIN: extreme((a, b) => a < b),

  MAX: extreme((a, b) => a > b),

  COUNT: (...args) => {
    let count = 0;
    for (const arg of args) {
      if (!(arg instanceof Area)) count += typeof arg === 'bigint';
      else for (const [, v] of arg.filled()) count += typeof v === 'bigint';
    }
    return BigInt(count) * SCALE;
  },

  AND: (...args) => logical(args, (list) => list.every(Boolean)),

  OR: (...args) => logical(args, (list) => list.some(Boolean)),

  NOT: ofValues((v) => {
    const c = toCondition(v);
    return isError(c) ? c : !c;
  }),

  ROUND: ofValues((v, digits = 0n) => {
    const x = toNumber(v);
    if (isError(x)) return x;
    const d = toNumber(digits);
    if (isError(d)) return d;
    const places = whole(d);
    return places === null || Math.abs(places) > 12 ? NUM : number(round(x, places));
  }),

  ABS: ofValues((v) => {
    const x = toNumber(v);
    return isError(x) ? x : abs(x);
  }),

  LEN: ofValues((v) => BigInt([...toText(v)].length) * SCALE),

  CONCAT: (...args) => {
    const error = firstError(args);
    if (error) return error;
    const out = [];
    for (const arg of args) {
      if (arg instanceof Area) for (const [, v] of arg.filled()) out.push(toText(v));
      else out.push(toText(arg));
    }
    return out.join('');
  },

  SUMIF: (where, criterion, what = where) => {
    const value = scalar(criterion);
    const error = [where, value, what].find(isError);
    if (error) return error;
    if (!(where instanceof Area) || !(what instanceof Area)) return VALUE;
    if (where.rows !== what.rows || where.cols !== what.cols) return VALUE;
    const test = matcher(value);
    let total = 0n;
    for (const [key, v] of where.filled()) {
      if (isError(v) || !test(v)) continue;
      const found = what.value(what.r1 + keyRow(key) - where.r1, what.c1 + keyCol(key) - where.c1);
      if (isError(found)) return found;
      if (typeof found === 'bigint') total += found;
    }
    return number(total);
  },

  MATCH: (x, range) => {
    const value = scalar(x);
    const error = [value, range].find(isError);
    if (error) return error;
    if (!(range instanceof Area) || (range.rows > 1 && range.cols > 1)) return VALUE;
    const wanted = value ?? 0n;
    for (const [key, v] of range.filled()) {
      if (typeof v === typeof wanted && v === wanted) {
        return BigInt(keyRow(key) - range.r1 + keyCol(key) - range.c1 + 1) * SCALE;
      }
    }
    return NA;
  },

  INDEX: (range, row, col = SCALE) => {
    const values = [scalar(row), scalar(col)];
    const error = [range, ...values].find(isError);
    if (error) return error;
    if (!(range instanceof Area)) return VALUE;
    const at = [];
    for (const [i, size] of [range.rows, range.cols].entries()) {
      const n = toNumber(values[i]);
      if (isError(n)) return n;
      const index = whole(n);
      if (index === null || index < 1 || index > size) return REF;
      at.push(index - 1);
    }
    return range.value(range.r1 + at[0], range.c1 + at[1]);
  },
};

/** IF и IFERROR получают невычисленные аргументы. */
export const LAZY = {
  IF: (evaluate, test, yes, no) => {
    const c = toCondition(evaluate(test));
    if (isError(c)) return c;
    if (c) return evaluate(yes);
    return no ? evaluate(no) : false;
  },

  IFERROR: (evaluate, value, other) => {
    const v = evaluate(value);
    return isError(v) ? evaluate(other) : v;
  },
};
