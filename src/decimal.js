// Число книги: десятичное с 12 знаками после запятой, |x| < 10^18.
// Хранится как BigInt, умноженный на 10^12.

export const PLACES = 12;
export const SCALE = 10n ** 12n;
const LIMIT = 10n ** 30n;
const PLAIN = /^([+-]?)([0-9]+)(?:\.([0-9]+))?$/;

export const abs = (v) => (v < 0n ? -v : v);

export const inRange = (v) => abs(v) < LIMIT;

/** n / d с округлением половины от нуля. */
export function divRound(n, d) {
  const q = n / d;
  const r = n % d;
  if (abs(r) * 2n < abs(d)) return q;
  return (n < 0n) === (d < 0n) ? q + 1n : q - 1n;
}

export const mul = (a, b) => divRound(a * b, SCALE);

/** Деление; делитель не ноль. */
export const div = (a, b) => divRound(a * SCALE, b);

/** Округление до `digits` знаков (от -12 до 12). */
export function round(v, digits) {
  const step = 10n ** BigInt(PLACES - digits);
  return divRound(v, step) * step;
}

/**
 * Разбирает `цифры` или `цифры.цифры` со знаком; лишние знаки округляются.
 * undefined — это не число, null — число вне предела.
 */
export function parseDecimal(text) {
  const m = PLAIN.exec(text);
  if (!m) return undefined;
  const [, sign, int, frac = ''] = m;
  const head = int.replace(/^0+(?=.)/, '');
  if (head.length > 18) return null;
  let v = BigInt(head) * SCALE + BigInt(frac.slice(0, PLACES).padEnd(PLACES, '0'));
  if (frac.length > PLACES && frac[PLACES] >= '5') v += 1n;
  if (!inRange(v)) return null;
  return sign === '-' ? -v : v;
}

/** Обычная запись: без экспоненты, лишних нулей и `-0`. */
export function formatDecimal(v) {
  const a = abs(v);
  const frac = a % SCALE;
  const tail = frac ? `.${String(frac).padStart(PLACES, '0').replace(/0+$/, '')}` : '';
  return `${v < 0n ? '-' : ''}${a / SCALE}${tail}`;
}

/** Число JSON по его кратчайшей десятичной записи; null — вне предела. */
export function fromNumber(n) {
  if (!Number.isFinite(n)) return null;
  const [mantissa, exponent] = String(n).split('e');
  if (exponent === undefined) return parseDecimal(mantissa);
  const sign = mantissa[0] === '-' ? '-' : '';
  const [int, frac = ''] = mantissa.slice(sign.length).split('.');
  const digits = int + frac;
  const point = int.length + Number(exponent);
  if (point > digits.length) return parseDecimal(sign + digits.padEnd(point, '0'));
  if (point > 0) return parseDecimal(`${sign}${digits.slice(0, point)}.${digits.slice(point) || '0'}`);
  return parseDecimal(`${sign}0.${'0'.repeat(-point)}${digits}`);
}
