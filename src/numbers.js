// Точные десятичные числа: BigInt, масштаб 10^12, половина от нуля.
import { Fail } from './errors.js';

export const SCALE_DIGITS = 12;
export const SCALE = 10n ** 12n;
export const LIMIT_UNITS = 10n ** 30n; // 10^18 * SCALE
export const ZERO = 0n;

const PARSED = /^([+-]?)([0-9]+)(?:\.([0-9]+))?$/;

/** Строка по правилам числа -> BigInt в единицах 10^-12, либо null. */
export function parseDecimal(text) {
  const m = PARSED.exec(text);
  if (!m) return null;
  const neg = m[1] === '-';
  const intPart = m[2];
  const fracPart = m[3] ?? '';
  const digits = intPart + fracPart;
  const fracLen = fracPart.length;
  let units;
  if (fracLen <= 12) {
    units = BigInt(digits) * 10n ** BigInt(12 - fracLen);
  } else {
    const pow = 10n ** BigInt(fracLen - 12);
    const n = BigInt(digits);
    units = n / pow;
    const rem = n % pow;
    if (rem * 2n >= pow) units += 1n;
  }
  if (neg && units !== 0n) units = -units;
  return units;
}

export function inLimit(n) {
  return (n < 0n ? -n : n) < LIMIT_UNITS;
}

export function checkLimit(n) {
  if (!inLimit(n)) throw new Fail('#NUM!');
  return n;
}

/** Число в обычной записи: без экспоненты и лишних нулей. */
export function formatNumber(n) {
  if (n === 0n) return '0';
  const neg = n < 0n;
  let a = neg ? -n : n;
  const int = a / SCALE;
  const frac = a % SCALE;
  let fs = frac === 0n ? '' : frac.toString().padStart(12, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${int.toString()}${fs ? `.${fs}` : ''}`;
}

function roundHalfAway(num, den) {
  if (den === 0n) throw new Fail('#DIV/0!');
  let sign = 1n;
  if (num < 0n) { sign = -sign; num = -num; }
  if (den < 0n) { sign = -sign; den = -den; }
  let q = num / den;
  const r = num % den;
  if (r * 2n >= den) q += 1n;
  return sign < 0n && q !== 0n ? -q : q;
}

export function addNum(a, b) { return checkLimit(a + b); }
export function subNum(a, b) { return checkLimit(a - b); }
export function mulNum(a, b) { return checkLimit(roundHalfAway(a * b, SCALE)); }
export function divNum(a, b) {
  if (b === 0n) throw new Fail('#DIV/0!');
  return checkLimit(roundHalfAway(a * SCALE, b));
}
export function negNum(a) { return checkLimit(-a); }
export function absNum(a) { return checkLimit(a < 0n ? -a : a); }

/** Деление точной суммы на количество для AVERAGE. */
export function averageNum(sum, count) {
  if (count === 0n) throw new Fail('#DIV/0!');
  return checkLimit(roundHalfAway(sum, count));
}

/** ROUND(x, digits): digits уже проверен -12..12. */
export function roundNum(n, digits) {
  if (digits >= 12) return checkLimit(n);
  const factor = 10n ** BigInt(12 - digits);
  const neg = n < 0n;
  const a = neg ? -n : n;
  let q = a / factor;
  const r = a % factor;
  if (r * 2n >= factor) q += 1n;
  const res = (neg && q !== 0n ? -q : q) * factor;
  return checkLimit(res);
}
