// Функции формул. Аргументы приходят уже вычисленными: значение или массив значений диапазона.
import { CellError, Fail, isError, toNumber, toText } from './values.js';

function numbers(args) {
  const out = [];
  for (const arg of args) {
    if (Array.isArray(arg)) {
      for (const v of arg) {
        if (isError(v)) throw new Fail(v.code);
        if (typeof v === 'number') out.push(v);
      }
    } else if (arg !== null) out.push(toNumber(arg));
  }
  return out;
}

const flat = (args) => args.flat().filter((v) => v !== null);

function one(v) {
  if (Array.isArray(v)) throw new Fail('#VALUE!');
  return v;
}

const sum = (list) => list.reduce((a, b) => a + b, 0);

export const FUNCTIONS = {
  SUM: (...args) => sum(numbers(args)),

  COUNT: (...args) => flat(args).length,

  AVERAGE: (...args) => {
    const list = numbers(args);
    return list.length ? sum(list) / list.length : 0;
  },

  MIN: (...args) => {
    const list = numbers(args);
    return list.length ? Math.min(...list) : 0;
  },

  MAX: (...args) => {
    const list = numbers(args);
    return list.length ? Math.max(...list) : 0;
  },

  AND: (...args) => flat(args).every((v) => toNumber(v) !== 0),

  OR: (...args) => flat(args).some((v) => toNumber(v) !== 0),

  NOT: (v) => toNumber(one(v)) === 0,

  ROUND: (v, digits = 0) => {
    const k = 10 ** toNumber(one(digits));
    return Math.round(toNumber(one(v)) * k) / k;
  },

  ABS: (v) => Math.abs(toNumber(one(v))),

  LEN: (v) => toText(one(v)).length,

  CONCAT: (...args) => flat(args).map((v) => {
    if (isError(v)) throw new Fail(v.code);
    return toText(v);
  }).join(''),
};

/** IF и IFERROR получают невычисленные аргументы. */
export const LAZY = {
  IF: (evaluate, test, yes, no) => (toNumber(one(evaluate(test))) !== 0 ? evaluate(yes) : no ? evaluate(no) : false),

  IFERROR: (evaluate, value, other) => {
    try {
      const v = evaluate(value);
      return isError(v) ? evaluate(other) : v;
    } catch (e) {
      if (e instanceof Fail || e instanceof CellError) return evaluate(other);
      throw e;
    }
  },
};
