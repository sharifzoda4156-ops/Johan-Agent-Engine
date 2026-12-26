// Точные десятичные числа: BigInt с масштабом 10^12 (12 знаков после запятой),
// округление «половина от нуля», по модулю меньше 10^18, обычная запись.

export const SCALE = 12;
export const ONE = 10n ** BigInt(SCALE);
export const LIMIT = (10n ** 18n) * ONE; // |x| < LIMIT
export const ZERO = 0n;
export const DEC_RE = /^[+-]?[0-9]+(\.[0-9]+)?$/;

export const absScaled = (x) => (x < 0n ? -x : x);

/** Округляет рациональное n/d до целого, половина от нуля; d > 0. */
export function divRoundHalfAway(n, d) {
  const neg = n < 0n;
  const an = absScaled(n);
  const q = an / d;
  const r = an - q * d;
  return neg ? -(q + (r * 2n >= d ? 1n : 0n)) : q + (r * 2n >= d ? 1n : 0n);
}

/** (знак, целая часть, дробная строка) -> целое масштаба, округление половина от нуля. */
function fromParts(neg, intPart, fracAll) {
  const frac = fracAll.slice(0, SCALE).padEnd(SCALE, '0');
  let n = BigInt(intPart || '0') * ONE + BigInt(frac || '0');
  const rest = fracAll.slice(SCALE);
  if (rest.length && rest[0] >= '5') n += 1n;
  return neg ? -n : n;
}

/** Десятичная запись «цифры[.цифры]» (со знаком) -> целое масштаба, лишние знаки округляются; null, если не число. */
export function toScaled(value) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return numberToScaled(value);
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!DEC_RE.test(s)) return null;
  const neg = s[0] === '-';
  const body = s[0] === '+' || s[0] === '-' ? s.slice(1) : s;
  const dot = body.indexOf('.');
  return fromParts(neg, dot < 0 ? body : body.slice(0, dot), dot < 0 ? '' : body.slice(dot + 1));
}

/** Кратчайшая десятичная запись числа JSON (double) -> целое масштаба, округление половина от нуля. */
export function numberToScaled(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value === 0) return 0n;
  const neg = value < 0;
  const s = Math.abs(value).toString();
  const [mant, expText] = s.split(/e/i);
  const exp = expText ? Number(expText) : 0;
  const [ip, fp = ''] = mant.split('.');
  const digits = ip + fp;
  const point = ip.length + exp;
  let intPart;
  let fracPart;
  if (point <= 0) { intPart = '0'; fracPart = '0'.repeat(-point) + digits; }
  else if (point >= digits.length) { intPart = digits + '0'.repeat(point - digits.length); fracPart = ''; }
  else { intPart = digits.slice(0, point); fracPart = digits.slice(point); }
  return fromParts(neg, intPart, fracPart);
}

/** Целое масштаба -> обычная запись без экспоненты, лишних нулей и -0. */
export function scaledToString(x) {
  if (x === 0n) return '0';
  const neg = x < 0n;
  const a = absScaled(x);
  const fp = (a % ONE).toString().padStart(SCALE, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${a / ONE}${fp ? `.${fp}` : ''}`;
}

export const inLimit = (x) => absScaled(x) < LIMIT;
export const add = (a, b) => a + b;
export const sub = (a, b) => a - b;
export const negate = (a) => -a;
/** a * b, округлено до 12 знаков. */
export const mul = (a, b) => divRoundHalfAway(a * b, ONE);
/** a / b, округлено до 12 знаков; null при b = 0. */
export function div(a, b) {
  if (b === 0n) return null;
  const neg = (a < 0n) !== (b < 0n);
  const q = divRoundHalfAway(absScaled(a) * ONE, absScaled(b));
  return neg ? -q : q;
}
/** Частное n/d (d > 0) с округлением до 12 знаков, половина от нуля. */
export const divScaled = (n, d) => divRoundHalfAway(n, d < 0n ? -d : d * (d < 0n ? -1n : 1n));
/** Округлить a до n знаков после запятой (n от -12 до 12), половина от нуля. */
export function roundTo(a, n) {
  if (n >= SCALE) return a;
  const step = 10n ** BigInt(SCALE - n);
  return divRoundHalfAway(a, step) * step;
}
export const cmpScaled = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
