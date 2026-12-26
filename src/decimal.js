// Точные десятичные числа: значение хранится как BigInt в единицах 10^-12.
// По модулю строго меньше 10^18; округление половины от нуля.

export const SCALE = 10n ** 12n;
export const LIMIT = 10n ** 30n; // 10^18 * SCALE
export const SCALE_HALF = SCALE / 2n;

export function inLimit(n) {
  return n > -LIMIT && n < LIMIT;
}

function pow10(n) {
  return 10n ** BigInt(n);
}

/** Разбирает десятичную строку (можно с экспонентой) и округляет до 12 знаков. */
export function parseDecimalRaw(str, { exponent = false } = {}) {
  const re = exponent
    ? /^([+-]?)([0-9]+)(?:\.([0-9]*))?(?:[eE]([+-]?[0-9]+))?$/
    : /^([+-]?)([0-9]+)(?:\.([0-9]+))?$/;
  const m = re.exec(str);
  if (!m) return null;
  const sign = m[1] === '-' ? -1n : 1n;
  const intPart = m[2];
  const fracPart = m[3] ?? '';
  if (!exponent && m[0].includes('.') && fracPart === '') return null;
  let exp = exponent && m[4] !== undefined ? Number(m[4]) : 0;
  if (!Number.isFinite(exp)) return null;
  if (Math.abs(exp) > 100000) {
    // Огромная экспонента: ноль или выход за предел.
    if (exp > 0) {
      if (/^0+$/.test(intPart + fracPart)) return 0n;
      return null;
    }
    return 0n;
  }
  let digits = intPart + fracPart;
  let pointPos = intPart.length + exp;
  const lead = digits.length - digits.replace(/^0+/, '').length;
  if (lead === digits.length) return 0n;
  digits = digits.slice(lead);
  pointPos -= lead;
  if (pointPos > 18) return null;
  if (pointPos < -100000) return 0n;
  const e = pointPos + 12 - digits.length;
  let mag;
  if (e >= 0) {
    mag = BigInt(digits) * pow10(e);
  } else {
    const k = -e;
    if (k > digits.length + 1) return 0n;
    const den = pow10(k);
    const num = BigInt(digits);
    let q = num / den;
    if ((num % den) * 2n >= den) q += 1n;
    mag = q;
  }
  if (mag === 0n) return 0n;
  return sign < 0n ? -mag : mag;
}

/** Строгая десятичная запись без экспоненты: цифры или цифры.цифры. */
export function isPlainDecimal(str) {
  return /^[0-9]+(?:\.[0-9]+)?$/.test(str);
}

export function formatNumber(n) {
  if (n === 0n) return '0';
  const neg = n < 0n;
  let a = neg ? -n : n;
  const int = a / SCALE;
  const frac = a % SCALE;
  let s = int.toString();
  if (frac !== 0n) {
    let f = frac.toString().padStart(12, '0').replace(/0+$/, '');
    if (f) s += `.${f}`;
  }
  return neg ? `-${s}` : s;
}

function roundDivPos(num, den) {
  let q = num / den;
  const r = num % den;
  if (r * 2n >= den) q += 1n;
  return q;
}

export function checkNum(n) {
  if (!inLimit(n)) return null;
  return n;
}

export function addNum(a, b) {
  return checkNum(a + b);
}
export function subNum(a, b) {
  return checkNum(a - b);
}
export function negNum(a) {
  return -a;
}
export function mulNum(a, b) {
  if (a === 0n || b === 0n) return 0n;
  const neg = (a < 0n) !== (b < 0n);
  const p = (a < 0n ? -a : a) * (b < 0n ? -b : b);
  let q = roundDivPos(p, SCALE);
  if (q === 0n) return 0n;
  if (neg) q = -q;
  return checkNum(q);
}
export function divNum(a, b) {
  if (b === 0n) return null;
  if (a === 0n) return 0n;
  const neg = (a < 0n) !== (b < 0n);
  const num = (a < 0n ? -a : a) * SCALE;
  const den = b < 0n ? -b : b;
  let q = roundDivPos(num, den);
  if (q === 0n) return 0n;
  if (neg) q = -q;
  return checkNum(q);
}

/** ROUND(x, n): n от -12 до 12, половина от нуля. */
export function roundNum(a, n) {
  if (n < -12 || n > 12 || !Number.isInteger(n)) return null;
  if (a === 0n) return 0n;
  const neg = a < 0n;
  const abs = neg ? -a : a;
  const unit = pow10(12 - n);
  let q = abs / unit;
  const r = abs % unit;
  if (r * 2n >= unit) q += 1n;
  let res = q * unit;
  if (res === 0n) return 0n;
  if (neg) res = -res;
  return checkNum(res);
}

export function absNum(a) {
  return a < 0n ? -a : a;
}

export function compareNum(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Для целого индекса функции: значение в виде обычного числа или null. */
export function toInteger(a) {
  const rest = a % SCALE;
  if (rest !== 0n) return null;
  const n = a / SCALE;
  if (n > 1000000000n || n < -1000000000n) return n > 0n ? Infinity : -Infinity;
  return Number(n);
}
