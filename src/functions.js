// Встроенные функции. Значения уже вычислены контекстом evaluator.
import { absNum, SCALE, divNum, inLimit, roundNum, toInteger } from './decimal.js';
import {
  CellError, Fail, compareSameType, isError, parseConditionValue, toCondition,
  toNumber, toText, typeOf,
} from './values.js';

function exactSum(values) {
  let total = 0n;
  for (const v of values) total += v;
  return total;
}

function roundDivInt(sum, count) {
  const neg = (sum < 0n) !== (count < 0n);
  let a = sum < 0n ? -sum : sum;
  const b = count < 0n ? -count : count;
  let q = a / b;
  const r = a % b;
  if (r * 2n >= b) q += 1n;
  if (q === 0n) return 0n;
  if (neg) q = -q;
  return q;
}

function numberList(ctx, args) {
  const out = [];
  for (const arg of args) {
    const a = ctx.arg(arg);
    if (a.range) {
      for (const v of ctx.rangeCells(a.range)) {
        if (isError(v)) throw new Fail(v.code);
        if (typeof v === 'bigint') out.push(v);
      }
    } else {
      out.push(toNumber(a.value));
    }
  }
  return out;
}

function compareForSumif(cellValue, op, sample) {
  const cellType = typeOf(cellValue);
  const sampleType = typeOf(sample);
  if (op === '<>') {
    if (cellType !== sampleType) return true;
    const cmp = compareSameType(cellValue, sample);
    return cmp === null ? true : cmp !== 0;
  }
  if (cellType !== sampleType) return false;
  const cmp = compareSameType(cellValue, sample);
  if (cmp === null) return false;
  switch (op) {
    case '=': return cmp === 0;
    case '<': return cmp < 0;
    case '<=': return cmp <= 0;
    case '>': return cmp > 0;
    case '>=': return cmp >= 0;
    default: return false;
  }
}

function makeSumifMatcher(cond) {
  if (cond === null || cond === '') return { op: '=', sample: 0n };
  if (typeof cond === 'string') {
    const ops = ['<>', '<=', '>=', '=', '<', '>'];
    for (const op of ops) {
      if (cond.startsWith(op)) {
        const rest = cond.slice(op.length);
        const sample = parseConditionValue(rest);
        return { op, sample };
      }
    }
    return { op: '=', sample: cond };
  }
  return { op: '=', sample: cond };
}

export const FUNCTIONS = {
  SUM: {
    call(ctx, args) {
      const nums = numberList(ctx, args);
      const total = exactSum(nums);
      if (!inLimit(total)) throw new Fail('#NUM!');
      return total;
    },
  },
  COUNT: {
    call(ctx, args) {
      let count = 0n;
      for (const arg of args) {
        let a;
        try {
          a = ctx.arg(arg);
        } catch (e) {
          if (e instanceof Fail) continue;
          throw e;
        }
        if (a.range) {
          for (const v of ctx.rangeCells(a.range)) {
            if (typeof v === 'bigint') count += SCALE;
          }
        } else if (typeof a.value === 'bigint') {
          count += SCALE;
        }
      }
      if (!inLimit(count)) throw new Fail('#NUM!');
      return count;
    },
  },
  AVERAGE: {
    call(ctx, args) {
      const nums = numberList(ctx, args);
      if (nums.length === 0) throw new Fail('#DIV/0!');
      const total = exactSum(nums);
      const avg = roundDivInt(total, BigInt(nums.length));
      if (!inLimit(avg)) throw new Fail('#NUM!');
      return avg;
    },
  },
  MIN: {
    call(ctx, args) {
      const nums = numberList(ctx, args);
      if (nums.length === 0) return 0n;
      let m = nums[0];
      for (const v of nums) if (v < m) m = v;
      return m;
    },
  },
  MAX: {
    call(ctx, args) {
      const nums = numberList(ctx, args);
      if (nums.length === 0) return 0n;
      let m = nums[0];
      for (const v of nums) if (v > m) m = v;
      return m;
    },
  },
  AND: {
    call(ctx, args) {
      const vals = [];
      for (const arg of args) {
        const a = ctx.arg(arg);
        if (a.range) {
          for (const v of ctx.rangeCells(a.range)) {
            if (isError(v)) throw new Fail(v.code);
            if (v === null || typeof v === 'string') continue;
            vals.push(toCondition(v));
          }
        } else {
          vals.push(toCondition(a.value));
        }
      }
      if (vals.length === 0) throw new Fail('#VALUE!');
      return vals.every(Boolean);
    },
  },
  OR: {
    call(ctx, args) {
      const vals = [];
      for (const arg of args) {
        const a = ctx.arg(arg);
        if (a.range) {
          for (const v of ctx.rangeCells(a.range)) {
            if (isError(v)) throw new Fail(v.code);
            if (v === null || typeof v === 'string') continue;
            vals.push(toCondition(v));
          }
        } else {
          vals.push(toCondition(a.value));
        }
      }
      if (vals.length === 0) throw new Fail('#VALUE!');
      return vals.some(Boolean);
    },
  },
  NOT: {
    call(ctx, args) {
      return !toCondition(ctx.scalar(args[0]));
    },
  },
  ROUND: {
    call(ctx, args) {
      const x = toNumber(ctx.scalar(args[0]));
      let n = 0;
      if (args.length > 1) {
        const nv = toNumber(ctx.scalar(args[1]));
        const ni = toInteger(nv);
        if (ni === null || !Number.isFinite(ni)) throw new Fail('#NUM!');
        n = ni;
      }
      if (!Number.isInteger(n) || n < -12 || n > 12) throw new Fail('#NUM!');
      const r = roundNum(x, n);
      if (r === null) throw new Fail('#NUM!');
      return r;
    },
  },
  ABS: {
    call(ctx, args) {
      return absNum(toNumber(ctx.scalar(args[0])));
    },
  },
  LEN: {
    call(ctx, args) {
      const s = toText(ctx.scalar(args[0]));
      return BigInt([...s].length) * SCALE;
    },
  },
  CONCAT: {
    call(ctx, args) {
      let out = '';
      for (const arg of args) {
        const a = ctx.arg(arg);
        if (a.range) {
          for (const v of ctx.rangeCells(a.range)) {
            if (isError(v)) throw new Fail(v.code);
            out += toText(v);
          }
        } else {
          out += toText(a.value);
        }
      }
      return out;
    },
  },
  SUMIF: {
    call(ctx, args) {
      const where = ctx.requireRange(args[0]);
      const cond = ctx.scalar(args[1]);
      const what = args.length > 2 ? ctx.requireRange(args[2]) : where;
      if (where.rows !== what.rows || where.cols !== what.cols) throw new Fail('#VALUE!');
      const matcher = makeSumifMatcher(cond);
      let total = 0n;
      for (const e of ctx.rangeCellEntries(where)) {
        if (isError(e.value) || e.value === null) continue;
        if (!compareForSumif(e.value, matcher.op, matcher.sample)) continue;
        const row = what.fromRow + (e.row - where.fromRow);
        const col = what.fromCol + (e.col - where.fromCol);
        const v = ctx.cellValue(what.sheetObj, row, col);
        if (v === null) continue;
        if (isError(v)) throw new Fail(v.code);
        if (typeof v === 'bigint') total += v;
      }
      if (!inLimit(total)) throw new Fail('#NUM!');
      return total;
    },
  },
  MATCH: {
    call(ctx, args) {
      let x = ctx.scalar(args[0]);
      if (x === null) x = 0n;
      const range = ctx.requireRange(args[1]);
      if (range.rows !== 1 && range.cols !== 1) throw new Fail('#VALUE!');
      const xt = typeOf(x);
      for (const e of ctx.rangeCellEntries(range)) {
        if (isError(e.value)) continue;
        if (typeOf(e.value) !== xt) continue;
        const cmp = compareSameType(e.value, x);
        if (cmp === 0) {
          const pos = range.rows === 1 ? e.col - range.fromCol + 1 : e.row - range.fromRow + 1;
          return BigInt(pos) * SCALE;
        }
      }
      throw new Fail('#N/A');
    },
  },
  INDEX: {
    call(ctx, args) {
      const range = ctx.requireRange(args[0]);
      const rv = toNumber(ctx.scalar(args[1]));
      const r = toInteger(rv);
      if (r === null || r < 1 || r > range.rows) throw new Fail('#REF!');
      let c = 1;
      if (args.length > 2) {
        const cv = toNumber(ctx.scalar(args[2]));
        const ci = toInteger(cv);
        if (ci === null || ci < 1 || ci > range.cols) throw new Fail('#REF!');
        c = ci;
      }
      return ctx.cellValue(range.sheetObj, range.fromRow + r - 1, range.fromCol + c - 1);
    },
  },
};
