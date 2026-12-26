// Все 17 функций формул (docs/functions.md и раздел 3 ТЗ) на точной арифметике и разреженных диапазонах.
import { codePointLength, decRound, divRoundHalfAway, inLimit, ONE, parseDecimalString, SCALE, ZERO } from './decimal.js';
import {
  boolVal,
  compareValues,
  EMPTY,
  errVal,
  Fail,
  FALSE_VAL,
  isError,
  numVal,
  textVal,
  toBool,
  toNumber,
  toText,
  TRUE_VAL,
} from './values.js';

function unwrapParens(node) {
  let cur = node;
  while (cur.type === 'paren') cur = cur.expr;
  return cur;
}

/**
 * Разбирает аргумент функции, умеющей работать с диапазонами:
 * - если аргумент (возможно в скобках) это ref, range или name -> возвращает { kind: 'range', sheet, r1, c1, r2, c2 } или errVal
 * - иначе вычисляет как скаляр и возвращает { kind: 'scalar', value } или errVal
 */
function evalRangeOrScalar(argNode, ctx) {
  const inner = unwrapParens(argNode);
  if (inner.type === 'ref') {
    const sheetName = inner.explicitSheet ? inner.sheet : ctx.sheetName;
    const sheet = ctx.getSheet(sheetName);
    if (!sheet) return errVal('#REF!');
    return { kind: 'range', sheet, r1: inner.r, c1: inner.c, r2: inner.r, c2: inner.c };
  }
  if (inner.type === 'range') {
    const sheetName = inner.explicitSheet ? inner.sheet : ctx.sheetName;
    const sheet = ctx.getSheet(sheetName);
    if (!sheet) return errVal('#REF!');
    return { kind: 'range', sheet, r1: inner.r1, c1: inner.c1, r2: inner.r2, c2: inner.c2 };
  }
  if (inner.type === 'name') {
    const resolved = ctx.resolveName(inner.name);
    if (isError(resolved)) return resolved;
    const sheet = ctx.getSheet(resolved.sheet);
    if (!sheet) return errVal('#REF!');
    if (resolved.kind === 'cell') {
      return { kind: 'range', sheet, r1: resolved.r, c1: resolved.c, r2: resolved.r, c2: resolved.c };
    }
    return { kind: 'range', sheet, r1: resolved.r1, c1: resolved.c1, r2: resolved.r2, c2: resolved.c2 };
  }
  const val = ctx.evalScalarSafe(argNode);
  if (isError(val)) return val;
  return { kind: 'scalar', value: val };
}

/** Проверяет аргументы слева направо на ошибки (включая ячейки диапазонов построчно). */
function findFirstError(items) {
  for (const item of items) {
    if (isError(item)) return item;
    if (item.kind === 'range') {
      for (const cell of item.sheet.iterRange(item.r1, item.c1, item.r2, item.c2)) {
        if (isError(cell.val)) return cell.val;
      }
    }
  }
  return null;
}

/** Собирает числа для SUM / MIN / MAX / AVERAGE с учётом правил распространения ошибок. */
function collectNumbers(argNodes, ctx) {
  const items = argNodes.map((n) => evalRangeOrScalar(n, ctx));
  const err = findFirstError(items);
  if (err) throw new Fail(err.value);
  const nums = [];
  for (const item of items) {
    if (item.kind === 'range') {
      for (const cell of item.sheet.iterRange(item.r1, item.c1, item.r2, item.c2)) {
        if (cell.val.type === 'number') nums.push(cell.val.value);
      }
    } else {
      nums.push(toNumber(item.value));
    }
  }
  return nums;
}

function parseSumifCriteria(critVal) {
  if (critVal.type === 'empty') {
    return { op: '=', sample: numVal(ZERO) };
  }
  if (critVal.type === 'number' || critVal.type === 'bool') {
    return { op: '=', sample: critVal };
  }
  const s = critVal.value;
  let op = null;
  let rest = null;
  if (s.startsWith('<>')) { op = '<>'; rest = s.slice(2); }
  else if (s.startsWith('<=')) { op = '<='; rest = s.slice(2); }
  else if (s.startsWith('>=')) { op = '>='; rest = s.slice(2); }
  else if (s.startsWith('=')) { op = '='; rest = s.slice(1); }
  else if (s.startsWith('<')) { op = '<'; rest = s.slice(1); }
  else if (s.startsWith('>')) { op = '>'; rest = s.slice(1); }

  if (op === null) {
    return { op: '=', sample: critVal };
  }
  if (rest === '') {
    return { op, sample: textVal('') };
  }
  if (rest[0] === "'") return { op, sample: textVal(rest.slice(1)) };
  const dec = parseDecimalString(rest, { allowSign: true });
  if (dec.ok) return { op, sample: numVal(dec.value) };
  if (dec.reason === 'overflow') throw new Fail('#NUM!');
  const up = rest.toUpperCase();
  if (up === 'TRUE') return { op, sample: TRUE_VAL };
  if (up === 'FALSE') return { op, sample: FALSE_VAL };
  return { op, sample: textVal(rest) };
}

function matchesCriteria(v, { op, sample }) {
  if (v.type === 'empty' || v.type === 'error') return false;
  if (v.type !== sample.type) return op === '<>';
  const cmp = compareValues(v, sample);
  switch (op) {
    case '=': return cmp === 0;
    case '<>': return cmp !== 0;
    case '<': return cmp < 0;
    case '<=': return cmp <= 0;
    case '>': return cmp > 0;
    case '>=': return cmp >= 0;
    default: return false;
  }
}

export const FUNCTIONS = {
  SUM(args, ctx) {
    const nums = collectNumbers(args, ctx);
    let total = ZERO;
    for (let i = 0; i < nums.length; i++) total += nums[i];
    if (!inLimit(total)) throw new Fail('#NUM!');
    return numVal(total);
  },

  MIN(args, ctx) {
    const nums = collectNumbers(args, ctx);
    if (nums.length === 0) return numVal(ZERO);
    let best = nums[0];
    for (let i = 1; i < nums.length; i++) if (nums[i] < best) best = nums[i];
    return numVal(best);
  },

  MAX(args, ctx) {
    const nums = collectNumbers(args, ctx);
    if (nums.length === 0) return numVal(ZERO);
    let best = nums[0];
    for (let i = 1; i < nums.length; i++) if (nums[i] > best) best = nums[i];
    return numVal(best);
  },

  AVERAGE(args, ctx) {
    const nums = collectNumbers(args, ctx);
    if (nums.length === 0) throw new Fail('#DIV/0!');
    let total = ZERO;
    for (let i = 0; i < nums.length; i++) total += nums[i];
    const avg = divRoundHalfAway(total, BigInt(nums.length));
    if (!inLimit(avg)) throw new Fail('#NUM!');
    return numVal(avg);
  },

  COUNT(args, ctx) {
    let count = 0;
    for (const arg of args) {
      const item = evalRangeOrScalar(arg, ctx);
      if (isError(item)) continue;
      if (item.kind === 'range') {
        for (const cell of item.sheet.iterRange(item.r1, item.c1, item.r2, item.c2)) {
          if (cell.val.type === 'number') count++;
        }
      } else if (item.value.type === 'number') {
        count++;
      }
    }
    return numVal(BigInt(count) * SCALE);
  },

  IF(args, ctx) {
    const condVal = ctx.evalScalarSafe(args[0]);
    if (isError(condVal)) return condVal;
    const cond = toBool(condVal);
    if (cond) return ctx.evalScalarSafe(args[1]);
    return args.length >= 3 ? ctx.evalScalarSafe(args[2]) : FALSE_VAL;
  },

  IFERROR(args, ctx) {
    const v = ctx.evalScalarSafe(args[0]);
    if (isError(v)) return ctx.evalScalarSafe(args[1]);
    return v;
  },

  AND(args, ctx) {
    const items = args.map((n) => evalRangeOrScalar(n, ctx));
    const err = findFirstError(items);
    if (err) throw new Fail(err.value);
    let count = 0;
    let result = true;
    for (const item of items) {
      if (item.kind === 'range') {
        for (const cell of item.sheet.iterRange(item.r1, item.c1, item.r2, item.c2)) {
          if (cell.val.type === 'bool' || cell.val.type === 'number') {
            count++;
            if (!toBool(cell.val)) result = false;
          }
        }
      } else {
        count++;
        if (!toBool(item.value)) result = false;
      }
    }
    if (count === 0) throw new Fail('#VALUE!');
    return boolVal(result);
  },

  OR(args, ctx) {
    const items = args.map((n) => evalRangeOrScalar(n, ctx));
    const err = findFirstError(items);
    if (err) throw new Fail(err.value);
    let count = 0;
    let result = false;
    for (const item of items) {
      if (item.kind === 'range') {
        for (const cell of item.sheet.iterRange(item.r1, item.c1, item.r2, item.c2)) {
          if (cell.val.type === 'bool' || cell.val.type === 'number') {
            count++;
            if (toBool(cell.val)) result = true;
          }
        }
      } else {
        count++;
        if (toBool(item.value)) result = true;
      }
    }
    if (count === 0) throw new Fail('#VALUE!');
    return boolVal(result);
  },

  NOT(args, ctx) {
    const v = ctx.evalScalarSafe(args[0]);
    if (isError(v)) return v;
    return boolVal(!toBool(v));
  },

  ROUND(args, ctx) {
    const v = ctx.evalScalarSafe(args[0]);
    const d = args.length >= 2 ? ctx.evalScalarSafe(args[1]) : numVal(ZERO);
    if (isError(v)) return v;
    if (isError(d)) return d;
    const x = toNumber(v);
    const n = toNumber(d);
    const res = decRound(x, n);
    if (res === null) throw new Fail('#NUM!');
    return numVal(res);
  },

  ABS(args, ctx) {
    const v = ctx.evalScalarSafe(args[0]);
    if (isError(v)) return v;
    const x = toNumber(v);
    return numVal(x < ZERO ? -x : x);
  },

  LEN(args, ctx) {
    const v = ctx.evalScalarSafe(args[0]);
    if (isError(v)) return v;
    return numVal(BigInt(codePointLength(toText(v))) * SCALE);
  },

  CONCAT(args, ctx) {
    const items = args.map((n) => evalRangeOrScalar(n, ctx));
    const err = findFirstError(items);
    if (err) throw new Fail(err.value);
    const parts = [];
    for (const item of items) {
      if (item.kind === 'range') {
        for (const cell of item.sheet.iterRange(item.r1, item.c1, item.r2, item.c2)) {
          parts.push(toText(cell.val));
        }
      } else {
        parts.push(toText(item.value));
      }
    }
    return textVal(parts.join(''));
  },

  SUMIF(args, ctx) {
    const whereArg = evalRangeOrScalar(args[0], ctx);
    const critVal = ctx.evalScalarSafe(args[1]);
    const whatArg = args.length >= 3 ? evalRangeOrScalar(args[2], ctx) : whereArg;
    if (isError(whereArg)) return whereArg;
    if (isError(critVal)) return critVal;
    if (isError(whatArg)) return whatArg;
    if (whereArg.kind !== 'range' || whatArg.kind !== 'range') throw new Fail('#VALUE!');

    const h1 = whereArg.r2 - whereArg.r1;
    const w1 = whereArg.c2 - whereArg.c1;
    const h2 = whatArg.r2 - whatArg.r1;
    const w2 = whatArg.c2 - whatArg.c1;
    if (h1 !== h2 || w1 !== w2) throw new Fail('#VALUE!');

    const criteria = parseSumifCriteria(critVal);
    let total = ZERO;
    const sameRange = whereArg === whatArg;
    for (const cell of whereArg.sheet.iterRange(whereArg.r1, whereArg.c1, whereArg.r2, whereArg.c2)) {
      if (!matchesCriteria(cell.val, criteria)) continue;
      let targetVal;
      if (sameRange) {
        targetVal = cell.val;
      } else {
        const tr = whatArg.r1 + (cell.r - whereArg.r1);
        const tc = whatArg.c1 + (cell.c - whereArg.c1);
        const tCell = whatArg.sheet.get(tr, tc);
        targetVal = tCell ? tCell.val : EMPTY;
      }
      if (isError(targetVal)) return targetVal;
      if (targetVal.type === 'number') total += targetVal.value;
    }
    if (!inLimit(total)) throw new Fail('#NUM!');
    return numVal(total);
  },

  MATCH(args, ctx) {
    const needleRaw = ctx.evalScalarSafe(args[0]);
    const rangeArg = evalRangeOrScalar(args[1], ctx);
    if (isError(needleRaw)) return needleRaw;
    if (isError(rangeArg)) return rangeArg;
    if (rangeArg.kind !== 'range') throw new Fail('#VALUE!');
    if (rangeArg.r1 !== rangeArg.r2 && rangeArg.c1 !== rangeArg.c2) throw new Fail('#VALUE!');

    const needle = needleRaw.type === 'empty' ? numVal(ZERO) : needleRaw;
    for (const cell of rangeArg.sheet.iterRange(rangeArg.r1, rangeArg.c1, rangeArg.r2, rangeArg.c2)) {
      const v = cell.val;
      if (v.type === 'error' || v.type === 'empty') continue;
      if (v.type === needle.type && v.value === needle.value) {
        const pos = (cell.r - rangeArg.r1) + (cell.c - rangeArg.c1) + 1;
        return numVal(BigInt(pos) * SCALE);
      }
    }
    throw new Fail('#N/A');
  },

  INDEX(args, ctx) {
    const rangeArg = evalRangeOrScalar(args[0], ctx);
    const rowVal = ctx.evalScalarSafe(args[1]);
    const colVal = args.length >= 3 ? ctx.evalScalarSafe(args[2]) : numVal(ONE);
    if (isError(rangeArg)) return rangeArg;
    if (isError(rowVal)) return rowVal;
    if (isError(colVal)) return colVal;
    if (rangeArg.kind !== 'range') throw new Fail('#VALUE!');

    const rScaled = toNumber(rowVal);
    const cScaled = toNumber(colVal);
    if (rScaled % SCALE !== ZERO || cScaled % SCALE !== ZERO) throw new Fail('#REF!');
    const ri = rScaled / SCALE;
    const ci = cScaled / SCALE;
    const height = BigInt(rangeArg.r2 - rangeArg.r1 + 1);
    const width = BigInt(rangeArg.c2 - rangeArg.c1 + 1);
    if (ri < 1n || ri > height || ci < 1n || ci > width) throw new Fail('#REF!');

    const tr = rangeArg.r1 + Number(ri) - 1;
    const tc = rangeArg.c1 + Number(ci) - 1;
    const cell = rangeArg.sheet.get(tr, tc);
    return cell ? cell.val : EMPTY;
  },
};
