// Функции формул. Ошибки выражений — исключения Fail; диапазоны — RangeSource.
import { divRound, LIMIT, SCALE, absBig, inRange } from './decimal.js';
import { compareValues, toCondition, toNumber, toText, Fail, isError } from './values.js';

const numFromInt = (n) => BigInt(n) * SCALE;

function checkRange(total) {
  if (!inRange(total)) throw new Fail('#NUM!');
  return total;
}

function parseCriterionOperand(rem) {
  if (rem === '') return '';
  if (rem[0] === "'") return rem.slice(1);
  if (/^[+-]?[0-9]+(?:\.[0-9]+)?$/.test(rem)) {
    // Разбираем как десятичное число (даже вне предела, только для сравнения).
    const m = /^([+-]?)([0-9]+)(?:\.([0-9]+))?$/.exec(rem);
    const sign = m[1] === '-' ? -1n : 1n;
    const frac = m[3] ?? '';
    let scaled;
    if (frac.length <= 12) {
      scaled = BigInt(m[2] + frac) * 10n ** BigInt(12 - frac.length);
    } else {
      scaled = divRound(BigInt(m[2] + frac), 10n ** BigInt(frac.length - 12));
    }
    return sign * scaled;
  }
  const up = rem.toUpperCase();
  if (up === 'TRUE') return true;
  if (up === 'FALSE') return false;
  return rem;
}

function matcherFor(criterion) {
  let op;
  let operand;
  const asText = typeof criterion === 'string';
  if (asText) {
    const ops = ['<=', '>=', '<>', '=', '<', '>'];
    const found = ops.find((o) => criterion.startsWith(o));
    if (found) {
      op = found;
      operand = parseCriterionOperand(criterion.slice(found.length));
    } else if (criterion === '') {
      op = '=';
      operand = 0n;
    } else {
      op = '=';
      operand = criterion;
    }
  } else if (criterion === null) {
    op = '=';
    operand = 0n;
  } else {
    op = '=';
    operand = criterion;
  }
  return (v) => {
    if (v === null || isError(v)) return false;
    if (op === '=') {
      if (typeof v !== typeof operand) return false;
      return compareValues(v, operand) === 0;
    }
    if (op === '<>') {
      if (typeof v !== typeof operand) return true;
      return compareValues(v, operand) !== 0;
    }
    if (typeof v !== typeof operand) return false;
    const c = compareValues(v, operand);
    if (op === '<') return c < 0;
    if (op === '<=') return c <= 0;
    if (op === '>') return c > 0;
    return c >= 0;
  };
}

function numbersOf(ctx, args, sheet) {
  const out = [];
  for (const arg of args) {
    if (ctx.isRangeArg(arg)) {
      const r = ctx.range(arg, sheet);
      ctx.forEachInRange(r, (v) => {
        if (isError(v)) throw new Fail(v.code);
        if (typeof v === 'bigint') out.push(v);
      });
    } else {
      const v = ctx.eval(arg, sheet);
      if (isError(v)) throw new Fail(v.code);
      out.push(toNumber(v));
    }
  }
  return out;
}

function sumNumbers(list) {
  let total = 0n;
  for (const x of list) total += x;
  return checkRange(total);
}

export const FUNCTIONS = {
  SUM(ctx, args, sheet) {
    return sumNumbers(numbersOf(ctx, args, sheet));
  },

  MIN(ctx, args, sheet) {
    const list = numbersOf(ctx, args, sheet);
    if (!list.length) return 0n;
    let m = list[0];
    for (const x of list) if (x < m) m = x;
    return m;
  },

  MAX(ctx, args, sheet) {
    const list = numbersOf(ctx, args, sheet);
    if (!list.length) return 0n;
    let m = list[0];
    for (const x of list) if (x > m) m = x;
    return m;
  },

  AVERAGE(ctx, args, sheet) {
    const list = numbersOf(ctx, args, sheet);
    if (!list.length) throw new Fail('#DIV/0!');
    let total = 0n;
    for (const x of list) total += x;
    const r = divRound(total, BigInt(list.length));
    return checkRange(r);
  },

  COUNT(ctx, args, sheet) {
    let count = 0;
    for (const arg of args) {
      if (ctx.isRangeArg(arg)) {
        const r = ctx.range(arg, sheet);
        ctx.forEachInRange(r, (v) => {
          if (typeof v === 'bigint') count++;
        });
      } else {
        try {
          const v = ctx.eval(arg, sheet);
          if (typeof v === 'bigint') count++;
        } catch (e) {
          if (!(e instanceof Fail)) throw e;
        }
      }
    }
    return numFromInt(count);
  },

  IF(ctx, args, sheet) {
    const test = ctx.eval(args[0], sheet);
    if (toCondition(test)) return ctx.eval(args[1], sheet);
    return args[2] ? ctx.eval(args[2], sheet) : false;
  },

  IFERROR(ctx, args, sheet) {
    try {
      return ctx.eval(args[0], sheet);
    } catch (e) {
      if (e instanceof Fail) return ctx.eval(args[1], sheet);
      throw e;
    }
  },

  AND(ctx, args, sheet) {
    return andOr(ctx, args, sheet, true);
  },

  OR(ctx, args, sheet) {
    return andOr(ctx, args, sheet, false);
  },

  NOT(ctx, args, sheet) {
    return !toCondition(ctx.eval(args[0], sheet));
  },

  ROUND(ctx, args, sheet) {
    const x = toNumber(ctx.eval(args[0], sheet));
    let digits = 0n;
    if (args[1]) {
      digits = toNumber(ctx.eval(args[1], sheet));
    }
    if (digits % SCALE !== 0n) throw new Fail('#NUM!');
    const d = Number(digits / SCALE);
    if (!Number.isInteger(d) || d < -12 || d > 12) throw new Fail('#NUM!');
    let unit;
    if (d >= 0) unit = 10n ** BigInt(12 - d);
    else unit = 10n ** BigInt(12 - d);
    const r = divRound(x, unit) * unit;
    return checkRange(r);
  },

  ABS(ctx, args, sheet) {
    return absBig(toNumber(ctx.eval(args[0], sheet)));
  },

  LEN(ctx, args, sheet) {
    return numFromInt([...toText(ctx.eval(args[0], sheet))].length);
  },

  CONCAT(ctx, args, sheet) {
    let out = '';
    for (const arg of args) {
      if (ctx.isRangeArg(arg)) {
        const r = ctx.range(arg, sheet);
        ctx.forEachInRange(r, (v) => {
          if (isError(v)) throw new Fail(v.code);
          out += toText(v);
        });
      } else {
        const v = ctx.eval(arg, sheet);
        if (isError(v)) throw new Fail(v.code);
        out += toText(v);
      }
    }
    return out;
  },

  SUMIF(ctx, args, sheet) {
    const where = ctx.range(args[0], sheet);
    const criterion = ctx.eval(args[1], sheet);
    if (isError(criterion)) throw new Fail(criterion.code);
    const what = args[2] ? ctx.range(args[2], sheet) : where;
    const rw = ctx.rangeSize(where);
    const rt = ctx.rangeSize(what);
    if (rw.rows !== rt.rows || rw.cols !== rt.cols) throw new Fail('#VALUE!');
    const match = matcherFor(criterion);
    let total = 0n;
    ctx.forEachInRange(where, (v, row, col) => {
      if (!match(v)) return;
      const wv = ctx.cellAt(what, what.r1 + (row - where.r1), what.c1 + (col - where.c1));
      if (isError(wv)) throw new Fail(wv.code);
      if (typeof wv === 'bigint') total += wv;
    });
    return checkRange(total);
  },

  MATCH(ctx, args, sheet) {
    let x = ctx.eval(args[0], sheet);
    if (isError(x)) throw new Fail(x.code);
    if (x === null) x = 0n;
    const r = ctx.range(args[1], sheet);
    const size = ctx.rangeSize(r);
    if (size.rows !== 1 && size.cols !== 1) throw new Fail('#VALUE!');
    let found = 0;
    ctx.forEachInRange(r, (v, row, col) => {
      if (found) return;
      if (isError(v) || v === null) return;
      if (typeof v !== typeof x) return;
      if (compareValues(v, x) !== 0) return;
      found = (row - r.r1) * size.cols + (col - r.c1) + 1;
    });
    if (!found) throw new Fail('#N/A');
    return numFromInt(found);
  },

  INDEX(ctx, args, sheet) {
    const r = ctx.range(args[0], sheet);
    const size = ctx.rangeSize(r);
    const rv = toNumber(ctx.eval(args[1], sheet));
    const cv = args[2] ? toNumber(ctx.eval(args[2], sheet)) : SCALE;
    if (rv % SCALE !== 0n || cv % SCALE !== 0n) throw new Fail('#REF!');
    const row = Number(rv / SCALE);
    const col = Number(cv / SCALE);
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 1 || row > size.rows || col < 1 || col > size.cols) {
      throw new Fail('#REF!');
    }
    const v = ctx.cellAt(r, r.r1 + row - 1, r.c1 + col - 1);
    if (isError(v)) throw new Fail(v.code);
    return v;
  },
};

function andOr(ctx, args, sheet, isAnd) {
  let values = 0;
  let result = isAnd;
  let firstError = null;
  const recordError = (code) => {
    if (!firstError) firstError = code;
  };
  for (const arg of args) {
    if (ctx.isRangeArg(arg)) {
      let r;
      try {
        r = ctx.range(arg, sheet);
      } catch (e) {
        if (e instanceof Fail) {
          recordError(e.code);
          continue;
        }
        throw e;
      }
      ctx.forEachInRange(r, (v) => {
        if (isError(v)) {
          recordError(v.code);
          return;
        }
        if (v === null || typeof v === 'string') return;
        values++;
        const truth = v === true || (typeof v === 'bigint' && v !== 0n);
        if (isAnd) {
          if (!truth) result = false;
        } else if (truth) result = true;
      });
    } else {
      try {
        const v = ctx.eval(arg, sheet);
        if (isError(v)) recordError(v.code);
        else if (typeof v === 'string') recordError('#VALUE!');
        else {
          values++;
          const truth = v === null ? false : v === true || (typeof v === 'bigint' && v !== 0n);
          if (isAnd) {
            if (!truth) result = false;
          } else if (truth) result = true;
        }
      } catch (e) {
        if (e instanceof Fail) recordError(e.code);
        else throw e;
      }
    }
  }
  if (firstError) throw new Fail(firstError);
  if (values === 0) throw new Fail('#VALUE!');
  return result;
}

export { LIMIT };
