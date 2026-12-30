import { SCALE, Fail, checked, compare, isError, parseInput, relation, rounded, toNumber, toText, typeOf } from './values.js';

export function scalar(value) {
  if (isError(value)) throw new Fail(value.code);
  if (value instanceof Range) throw new Fail('#VALUE!');
  return value;
}

export class Range {
  constructor(start, end, get, entries) {
    this.start = start;
    this.end = end;
    this.get = get;
    this.entries = entries;
    this.height = end.row - start.row + 1;
    this.width = end.col - start.col + 1;
  }
}

function* flatten(args) {
  for (const arg of args) {
    if (arg instanceof Range) {
      for (const { value } of arg.entries()) yield { value, fromRange: true };
    } else yield { value: arg, fromRange: false };
  }
}

function aggregate(name, args) {
  let total = 0n;
  let count = 0n;
  let extreme;
  let logic = name === 'AND';
  let typeError = false;
  for (const { value, fromRange } of flatten(args)) {
    if (name === 'COUNT') {
      if (typeof value === 'bigint') count++;
      continue;
    }
    if (isError(value)) throw new Fail(value.code);
    if (name === 'AND' || name === 'OR') {
      if (fromRange && (value === null || typeof value === 'string')) continue;
      if (typeof value === 'string') { typeError = true; continue; }
      const truth = toNumber(value) !== 0n;
      logic = name === 'AND' ? logic && truth : logic || truth;
      count++;
      continue;
    }
    if (fromRange && typeof value !== 'bigint' || value === null) continue;
    if (typeof value === 'string') { typeError = true; continue; }
    const number = toNumber(value);
    total += number;
    count++;
    if (extreme === undefined || (name === 'MIN' ? number < extreme : number > extreme)) extreme = number;
  }
  if (typeError) throw new Fail('#VALUE!');
  switch (name) {
    case 'COUNT': return count * SCALE;
    case 'SUM': return checked(total);
    case 'AVERAGE': return checked(rounded(total, count));
    case 'MIN':
    case 'MAX': return extreme ?? 0n;
    default:
      if (!count) throw new Fail('#VALUE!');
      return logic;
  }
}

const needsRange = (value) => {
  if (!(value instanceof Range)) { scalar(value); throw new Fail('#VALUE!'); }
  return value;
};

function sumIf([where, condition, what = where]) {
  const criteria = needsRange(where);
  const target = needsRange(what);
  if (criteria.height !== target.height || criteria.width !== target.width) throw new Fail('#VALUE!');
  let sample = scalar(condition) ?? 0n;
  let op = '=';
  if (typeof sample === 'string') {
    const prefix = /^(<>|<=|>=|[=<>])/u.exec(sample);
    if (prefix) {
      op = prefix[0];
      sample = parseInput(sample.slice(op.length));
    }
  }
  let sum = 0n;
  for (const { row, col, value } of criteria.entries()) {
    if (value === null || isError(value)) continue;
    const matches = typeOf(value) === typeOf(sample)
      ? relation(op, compare(value, sample)) : op === '<>';
    if (!matches) continue;
    const result = target.get(target.start.row + row - criteria.start.row, target.start.col + col - criteria.start.col);
    if (isError(result)) throw new Fail(result.code);
    if (typeof result === 'bigint') sum += result;
  }
  return checked(sum);
}

function match([value, region]) {
  const needle = scalar(value) ?? 0n;
  const range = needsRange(region);
  if (range.width > 1 && range.height > 1) throw new Fail('#VALUE!');
  for (const { row, col, value } of range.entries()) {
    if (value !== null && !isError(value) && typeOf(value) === typeOf(needle) && compare(value, needle) === 0) {
      return BigInt(row - range.start.row + col - range.start.col + 1) * SCALE;
    }
  }
  throw new Fail('#N/A');
}

function index([region, row, col = SCALE]) {
  const range = needsRange(region);
  const r = toNumber(scalar(row));
  const c = toNumber(scalar(col));
  if (r % SCALE || c % SCALE || r < SCALE || c < SCALE
      || r > BigInt(range.height) * SCALE || c > BigInt(range.width) * SCALE) throw new Fail('#REF!');
  return range.get(range.start.row + Number(r / SCALE) - 1, range.start.col + Number(c / SCALE) - 1);
}

const aggregates = new Set(['SUM', 'MIN', 'MAX', 'AVERAGE', 'COUNT', 'AND', 'OR', 'CONCAT']);
const rangePositions = new Map([['SUMIF', [0, 2]], ['MATCH', [1]], ['INDEX', [0]]]);
export const acceptsRange = (name, i) => aggregates.has(name) || rangePositions.get(name)?.includes(i);
export const knownFunction = (name) => aggregates.has(name) || rangePositions.has(name)
  || ['NOT', 'ROUND', 'ABS', 'LEN', 'IF', 'IFERROR'].includes(name);

export function call(name, args) {
  if (name === 'CONCAT') {
    const parts = [];
    for (const { value } of flatten(args)) parts.push(toText(scalar(value)));
    return parts.join('');
  }
  if (aggregates.has(name)) return aggregate(name, args);
  for (const arg of args) if (isError(arg)) throw new Fail(arg.code);
  switch (name) {
    case 'SUMIF': return sumIf(args);
    case 'MATCH': return match(args);
    case 'INDEX': return index(args);
    case 'NOT': return toNumber(scalar(args[0])) === 0n;
    case 'ABS': {
      const n = toNumber(scalar(args[0]));
      return n < 0n ? -n : n;
    }
    case 'LEN': return BigInt([...toText(scalar(args[0]))].length) * SCALE;
    case 'ROUND': {
      const n = toNumber(scalar(args[0]));
      const digits = toNumber(scalar(args.length === 2 ? args[1] : 0n));
      if (digits % SCALE || digits < -12n * SCALE || digits > 12n * SCALE) throw new Fail('#NUM!');
      const unit = 10n ** (12n - digits / SCALE);
      return checked(rounded(n, unit) * unit);
    }
    default: throw new Fail('#NAME?');
  }
}
