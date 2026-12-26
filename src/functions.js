// Функции формул и операторы. Аргумент — значение (BigInt, string, boolean, null, E)
// или Range. Правила значений — docs/functions.md.
import { ONE, add, div, divRoundHalfAway as divRound, inLimit, mul, negate, roundTo, sub, toScaled } from './decimal.js';
import { E, ERR, Fail, compare, isError, toCondition, toNumber, toText } from './values.js';
import { isRange } from './ranges.js';

const bad = (code) => { throw new Fail(code); };

/** Диапазон в месте значения — #VALUE!. */
function scalar(v) {
  if (isRange(v)) bad('#VALUE!');
  return v;
}

/** «Как число»: ошибка — её код, текст — #VALUE!. */
function asNumber(v) {
  if (isRange(v)) bad('#VALUE!');
  return toNumber(v);
}

/** IF/AND/OR/NOT: «как условие». */
export function conditionOf(v) {
  try {
    return toCondition(v);
  } catch (e) {
    if (e instanceof Fail) return ERR[e.code] ?? new E(e.code);
    throw e;
  }
}

/** Арифметика и знак: результат округляется до 12 знаков и проверяется по пределу. */
function checked(x) {
  if (!inLimit(x)) bad('#NUM!');
  return x;
}

export function applyUnary(op, v) {
  if (isError(v)) return v;
  if (isRange(v)) return ERR['#VALUE!'];
  try {
    const x = toNumber(v);
    return checked(op === '-' ? negate(x) : x);
  } catch (e) {
    if (e instanceof Fail) return ERR[e.code] ?? new E(e.code);
    throw e;
  }
}

export function applyBinary(op, a, b) {
  if (isError(a)) return a;
  if (isError(b)) return b;
  if (isRange(a) || isRange(b)) return ERR['#VALUE!'];
  switch (op) {
    case '&': return toText(a) + toText(b);
    case '=': return compare(a, b) === 0;
    case '<>': return compare(a, b) !== 0;
    case '<': return compare(a, b) < 0;
    case '<=': return compare(a, b) <= 0;
    case '>': return compare(a, b) > 0;
    case '>=': return compare(a, b) >= 0;
    default: break;
  }
  try {
    const x = toNumber(a);
    const y = toNumber(b);
    switch (op) {
      case '+': return checked(add(x, y));
      case '-': return checked(sub(x, y));
      case '*': return checked(mul(x, y));
      case '/': {
        const r = div(x, y);
        if (r === null) bad('#DIV/0!');
        return checked(r);
      }
      default: throw new Error(`неизвестная операция ${op}`);
    }
  } catch (e) {
    if (e instanceof Fail) return ERR[e.code] ?? new E(e.code);
    throw e;
  }
}

/** Аргументы значениями: первая ошибка слева направо (как и при вычислении). */
function values(args) {
  for (const a of args) if (isError(a)) bad(a.code);
  return args;
}

/** Числа из аргументов/диапазонов: из Range берутся только числа, ошибки распространяются. */
function collectNumbers(args) {
  const acc = { total: 0n, count: 0n, min: null, max: null };
  const push = (n) => {
    acc.total = add(acc.total, n);
    acc.count += 1n;
    acc.min = acc.min === null || n < acc.min ? n : acc.min;
    acc.max = acc.max === null || n > acc.max ? n : acc.max;
  };
  for (const arg of args) {
    if (isError(arg)) bad(arg.code);
    if (isRange(arg)) {
      for (const e of arg.filled()) {
        const v = e.value;
        if (isError(v)) bad(v.code);
        if (typeof v === 'bigint') push(v);
      }
    } else push(asNumber(arg));
  }
  return acc;
}

/** Образец по правилам ввода (без апострофа): число, TRUE/FALSE или текст как есть. */
function sampleFor(text) {
  if (text === '') return '';
  if (/^[+-]?[0-9]+(\.[0-9]+)?$/.test(text)) return toScaled(text);
  if (/^(true|false)$/i.test(text)) return text.toUpperCase() === 'TRUE';
  return text;
}

/** Условие SUMIF: { op, sample }. */
function criterion(cond) {
  if (isRange(cond)) bad('#VALUE!');
  if (isError(cond)) bad(cond.code);
  if (cond === null) return { op: '=', sample: 0n };
  if (typeof cond === 'bigint' || typeof cond === 'boolean') return { op: '=', sample: cond };
  for (const op of ['<=', '>=', '<>', '<', '>', '=']) {
    if (cond.startsWith(op)) return { op, sample: sampleFor(cond.slice(op.length)) };
  }
  return { op: '=', sample: sampleFor(cond) };
}

function matches(cell, { op, sample }) {
  if (cell === null || isError(cell)) return false;
  if (typeof cell !== typeof sample) return op === '<>';
  if (op === '<>') return compare(cell, sample) !== 0;
  const c = compare(cell, sample);
  switch (op) {
    case '=': return c === 0;
    case '<': return c < 0;
    case '<=': return c <= 0;
    case '>': return c > 0;
    default: return c >= 0;
  }
}

function logic(args, isAnd) {
  values(args);
  let seen = false;
  let result = isAnd;
  for (const arg of args) {
    if (isRange(arg)) {
      for (const e of arg.filled()) {
        const v = e.value;
        if (isError(v)) bad(v.code);
        if (v === null || typeof v === 'string') continue;
        seen = true;
        const on = toCondition(v);
        result = isAnd ? result && on : result || on;
      }
    } else {
      seen = true;
      const on = toCondition(arg);
      result = isAnd ? result && on : result || on;
    }
  }
  if (!seen) bad('#VALUE!');
  return result;
}

function rangeArg(v) {
  if (!isRange(v)) bad('#VALUE!');
  return v;
}

/** Целое число аргумента (с 1): не целое или вне — #REF! (для INDEX) / #VALUE!. */
function intArg(v) {
  const n = asNumber(v);
  if (n % ONE !== 0n) return null;
  return Number(n / ONE);
}

const FN = {
  SUM: (args) => collectNumbers(args).total,
  MIN: (args) => collectNumbers(args).min ?? 0n,
  MAX: (args) => collectNumbers(args).max ?? 0n,
  AVERAGE: (args) => {
    const n = collectNumbers(args);
    if (n.count === 0n) bad('#DIV/0!');
    return divRound(n.total, n.count);
  },
  COUNT: (args) => {
    let count = 0n;
    for (const arg of args) {
      if (isRange(arg)) {
        for (const e of arg.filled()) if (typeof e.value === 'bigint') count += 1n;
      } else if (typeof arg === 'bigint' || typeof arg === 'boolean') {
        count += 1n;
      }
    }
    return count * ONE;
  },
  AND: (args) => logic(args, true),
  OR: (args) => logic(args, false),
  NOT: (args) => { values(args); return toCondition(scalar(args[0])) ? false : true; },
  ROUND: (args) => {
    values(args);
    const x = asNumber(args[0]);
    const n = asNumber(args[1] ?? 0n);
    if (n % ONE !== 0n) bad('#NUM!');
    const digits = n / ONE;
    if (digits < -12n || digits > 12n) bad('#NUM!');
    return roundTo(x, Number(digits));
  },
  ABS: (args) => { values(args); const x = asNumber(args[0]); return x < 0n ? -x : x; },
  LEN: (args) => { values(args); return BigInt([...toText(scalar(args[0]))].length) * ONE; },
  CONCAT: (args) => {
    let out = '';
    for (const arg of args) {
      if (isError(arg)) bad(arg.code);
      if (isRange(arg)) {
        for (const e of arg.filled()) {
          if (isError(e.value)) bad(e.value.code);
          out += toText(e.value);
        }
      } else out += toText(arg);
    }
    return out;
  },
  SUMIF: (args) => {
    const where = rangeArg(args[0]);
    const cond = criterion(args[1]);
    const what = args.length > 2 ? rangeArg(args[2]) : where;
    if (what.height !== where.height || what.width !== where.width) bad('#VALUE!');
    let total = 0n;
    // Идём по заполненным ячейкам «где»: пустые не подходят никогда.
    for (const e of where.filled()) {
      if (!matches(e.value, cond)) continue;
      const v = what.get(e.row - where.r1 + what.r1, e.col - where.c1 + what.c1);
      if (isError(v)) bad(v.code);
      if (typeof v === 'bigint') total = add(total, v);
    }
    return total;
  },
  MATCH: (args) => {
    const x = scalar(args[0]);
    if (isError(x)) bad(x.code);
    const r = rangeArg(args[1]);
    if (!(r.isSingleRow || r.isSingleCol)) bad('#VALUE!');
    const sample = x === null ? 0n : x;
    // Одномерный диапазон: по заполненным ячейкам, ровно первое совпадение.
    for (const e of r.filled()) {
      const v = e.value;
      if (isError(v)) continue;
      if (typeof v === typeof sample && compare(v, sample) === 0) {
        return BigInt(r.isSingleCol ? e.row - r.r1 + 1 : e.col - r.c1 + 1) * ONE;
      }
    }
    bad('#N/A');
  },
  INDEX: (args) => {
    const r = rangeArg(args[0]);
    const rowArg = scalar(args[1]);
    const colArg = args.length > 2 ? scalar(args[2]) : ONE;
    if (isError(rowArg)) bad(rowArg.code);
    if (isError(colArg)) bad(colArg.code);
    const row = intArg(rowArg);
    const col = intArg(colArg);
    if (row === null || col === null || row < 1 || col < 1 || row > r.height || col > r.width) bad('#REF!');
    return r.cell(row, col);
  },
};

const LAZY = { IF: true, IFERROR: true };

/** Вызов функции по имени с уже вычисленными аргументами (ленивые сюда не попадают). */
export function callFunction(name, args) {
  const fn = FN[name];
  if (!fn) return ERR['#NAME?'];
  try {
    return fn(args);
  } catch (e) {
    if (e instanceof Fail) return ERR[e.code] ?? new E(e.code);
    throw e;
  }
}

export const FUNCTIONS = Object.fromEntries([...Object.keys(FN), ...Object.keys(LAZY)].map((k) => [k, { lazy: !!LAZY[k] }]));
