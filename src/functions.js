// Базовые функции на точной арифметике (полный набор 17 функций — этап 2).
import { codePointLength, decRound, divRoundHalfAway, inLimit, SCALE, ZERO } from './decimal.js';
import { boolVal, Fail, isError, numVal, textVal, toBool, toNumber, toText } from './values.js';

function numbers(args) {
  const out = [];
  for (const arg of args) {
    if (Array.isArray(arg)) {
      for (const v of arg) {
        if (isError(v)) throw new Fail(v.value);
        if (v.type === 'number') out.push(v.value);
      }
    } else {
      if (isError(arg)) throw new Fail(arg.value);
      out.push(toNumber(arg));
    }
  }
  return out;
}

const one = (v) => {
  if (Array.isArray(v)) throw new Fail('#VALUE!');
  if (isError(v)) throw new Fail(v.value);
  return v;
};

export const FUNCTIONS = {
  SUM: (...args) => {
    let total = ZERO;
    for (const n of numbers(args)) total += n;
    if (!inLimit(total)) throw new Fail('#NUM!');
    return numVal(total);
  },

  COUNT: (...args) => {
    let n = 0;
    for (const arg of args) {
      if (Array.isArray(arg)) {
        for (const v of arg) if (v.type === 'number') n++;
      } else if (arg.type === 'number') {
        n++;
      }
    }
    return numVal(BigInt(n) * SCALE);
  },

  AVERAGE: (...args) => {
    const list = numbers(args);
    if (!list.length) throw new Fail('#DIV/0!');
    let total = ZERO;
    for (const n of list) total += n;
    const avg = divRoundHalfAway(total, BigInt(list.length));
    if (!inLimit(avg)) throw new Fail('#NUM!');
    return numVal(avg);
  },

  MIN: (...args) => {
    const list = numbers(args);
    if (!list.length) return numVal(ZERO);
    let m = list[0];
    for (let i = 1; i < list.length; i++) if (list[i] < m) m = list[i];
    return numVal(m);
  },

  MAX: (...args) => {
    const list = numbers(args);
    if (!list.length) return numVal(ZERO);
    let m = list[0];
    for (let i = 1; i < list.length; i++) if (list[i] > m) m = list[i];
    return numVal(m);
  },

  AND: (...args) => {
    const vals = [];
    for (const arg of args) {
      if (Array.isArray(arg)) {
        for (const v of arg) {
          if (isError(v)) throw new Fail(v.value);
          if (v.type === 'bool' || v.type === 'number') vals.push(toBool(v));
        }
      } else {
        if (isError(arg)) throw new Fail(arg.value);
        vals.push(toBool(arg));
      }
    }
    if (!vals.length) throw new Fail('#VALUE!');
    return boolVal(vals.every(Boolean));
  },

  OR: (...args) => {
    const vals = [];
    for (const arg of args) {
      if (Array.isArray(arg)) {
        for (const v of arg) {
          if (isError(v)) throw new Fail(v.value);
          if (v.type === 'bool' || v.type === 'number') vals.push(toBool(v));
        }
      } else {
        if (isError(arg)) throw new Fail(arg.value);
        vals.push(toBool(arg));
      }
    }
    if (!vals.length) throw new Fail('#VALUE!');
    return boolVal(vals.some(Boolean));
  },

  NOT: (v) => boolVal(!toBool(one(v))),

  ROUND: (v, digits) => {
    const x = toNumber(one(v));
    const n = digits === undefined ? ZERO : toNumber(one(digits));
    const res = decRound(x, n);
    if (res === null) throw new Fail('#NUM!');
    return numVal(res);
  },

  ABS: (v) => {
    const x = toNumber(one(v));
    return numVal(x < ZERO ? -x : x);
  },

  LEN: (v) => numVal(BigInt(codePointLength(toText(one(v)))) * SCALE),

  CONCAT: (...args) => {
    let out = '';
    for (const arg of args) {
      if (Array.isArray(arg)) {
        for (const v of arg) out += toText(v);
      } else {
        out += toText(arg);
      }
    }
    return textVal(out);
  },
};

export const LAZY = {
  IF: (evaluate, test, yes, no) => (toBool(one(evaluate(test))) ? evaluate(yes) : no ? evaluate(no) : boolVal(false)),

  IFERROR: (evaluate, value, other) => {
    try {
      const v = evaluate(value);
      if (Array.isArray(v)) return evaluate(other);
      return isError(v) ? evaluate(other) : v;
    } catch (e) {
      if (e instanceof Fail) return evaluate(other);
      throw e;
    }
  },
};
