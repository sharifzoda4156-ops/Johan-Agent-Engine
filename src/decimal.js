// Точная десятичная арифметика на BigInt: 12 знаков после запятой, |x| < 10^18.

export const DECIMALS = 12;
export const SCALE = 10n ** 12n;
export const LIMIT = 10n ** 30n; // 10^18 * 10^12
export const ZERO = 0n;
export const ONE = SCALE;

export function inLimit(v) {
  return v > -LIMIT && v < LIMIT;
}

/** Деление BigInt с округлением «половина от нуля» (den > 0n). */
export function divRoundHalfAway(num, den) {
  if (den <= 0n) throw new RangeError('den must be positive');
  const neg = num < 0n;
  const absNum = neg ? -num : num;
  const q = absNum / den;
  const r = absNum % den;
  const rounded = r * 2n >= den ? q + 1n : q;
  return neg ? -rounded : rounded;
}

/** Сравнение строк по кодовым точкам Unicode (а не UTF-16). */
export function compareCodePoints(a, b) {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const ca = a.codePointAt(i);
    const cb = b.codePointAt(j);
    if (ca !== cb) return ca - cb;
    i += ca > 0xffff ? 2 : 1;
    j += cb > 0xffff ? 2 : 1;
  }
  return (a.length - i) - (b.length - j);
}

/** Длина строки в символах (кодовых точках) Unicode. */
export function codePointLength(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const cp = s.codePointAt(i);
    if (cp > 0xffff) i++;
    n++;
  }
  return n;
}

/**
 * Разбор десятичной строки `цифры` или `цифры.цифры` (с опциональным знаком).
 * Возвращает { ok: true, value: BigInt } или { ok: false, reason: 'format' | 'overflow' }.
 */
export function parseDecimalString(str, { allowSign = true } = {}) {
  const re = allowSign
    ? /^([+-]?)([0-9]+)(?:\.([0-9]+))?$/
    : /^()([0-9]+)(?:\.([0-9]+))?$/;
  const m = re.exec(str);
  if (!m) return { ok: false, reason: 'format' };
  const neg = m[1] === '-';
  const intRaw = m[2].replace(/^0+/, '') || '0';
  const fracRaw = m[3] ?? '';

  // Быстрая проверка переполнения до создания огромного BigInt.
  if (intRaw.length > 18) return { ok: false, reason: 'overflow' };

  let frac12;
  let roundUp = false;
  if (fracRaw.length <= DECIMALS) {
    frac12 = fracRaw.padEnd(DECIMALS, '0');
  } else {
    frac12 = fracRaw.slice(0, DECIMALS);
    // Для «половина от нуля» достаточно проверить 13-ю цифру (>= 5).
    roundUp = fracRaw.charCodeAt(DECIMALS) >= 53; // '5'
  }

  let mag = BigInt(intRaw) * SCALE + BigInt(frac12);
  if (roundUp) mag += 1n;
  if (mag >= LIMIT) return { ok: false, reason: 'overflow' };
  const value = neg && mag !== 0n ? -mag : mag;
  return { ok: true, value };
}

/**
 * Преобразование числа JSON (IEEE-754) через кратчайшую десятичную запись String(n)
 * с округлением «половина от нуля» до 12 знаков и проверкой |x| < 10^18.
 */
export function parseJsonNumber(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return { ok: false, reason: 'format' };
  if (n === 0) return { ok: true, value: 0n };
  const s = String(n);
  const neg = s[0] === '-';
  const unsigned = neg ? s.slice(1) : s;
  const [mantissa, expStr] = unsigned.split(/[eE]/);
  const exp = expStr ? Number(expStr) : 0;
  const dot = mantissa.indexOf('.');
  let digits;
  let scale; // позиция десятичной точки от конца digits: value = digits * 10^(exp - scale)
  if (dot === -1) {
    digits = mantissa;
    scale = 0;
  } else {
    digits = mantissa.slice(0, dot) + mantissa.slice(dot + 1);
    scale = mantissa.length - dot - 1;
  }
  const shift = exp - scale; // итоговая степень 10 для целого числа digits
  // Переводим в строку без экспоненты (с учётом округления к 12 знакам)
  let decimalStr;
  if (shift >= 0) {
    // Целое число: digits * 10^shift
    const trimmed = digits.replace(/^0+/, '') || '0';
    if (trimmed !== '0' && trimmed.length + shift > 18) return { ok: false, reason: 'overflow' };
    decimalStr = trimmed === '0' ? '0' : trimmed + '0'.repeat(shift);
  } else {
    const fracLen = -shift;
    if (digits.length > fracLen) {
      const split = digits.length - fracLen;
      decimalStr = `${digits.slice(0, split)}.${digits.slice(split)}`;
    } else {
      const zeros = fracLen - digits.length;
      if (zeros > DECIMALS + 1) {
        // Меньше 0.5 * 10^-12, округляется к 0
        return { ok: true, value: 0n };
      }
      decimalStr = `0.${'0'.repeat(zeros)}${digits}`;
    }
  }
  return parseDecimalString((neg ? '-' : '') + decimalStr, { allowSign: true });
}

/** Обычная запись: без экспоненты, лишних нулей и -0. */
export function formatDecimal(v) {
  if (v === 0n) return '0';
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const intPart = abs / SCALE;
  const fracPart = abs % SCALE;
  let out = intPart.toString();
  if (fracPart !== 0n) {
    const frac = fracPart.toString().padStart(DECIMALS, '0').replace(/0+$/, '');
    out += `.${frac}`;
  }
  return neg ? `-${out}` : out;
}

export function decMul(a, b) {
  return divRoundHalfAway(a * b, SCALE);
}

export function decDiv(a, b) {
  if (b === 0n) return null; // caller maps to #DIV/0!
  const neg = (a < 0n) !== (b < 0n);
  const absA = a < 0n ? -a : a;
  const absB = b < 0n ? -b : b;
  const q = divRoundHalfAway(absA * SCALE, absB);
  return neg && q !== 0n ? -q : q;
}

/** Округление до n знаков (-12..12), половина от нуля. Возвращает null при выходе n или результата за пределы. */
export function decRound(v, nScaled) {
  if (nScaled % SCALE !== 0n) return null;
  const n = nScaled / SCALE;
  if (n < -12n || n > 12n) return null;
  if (n === 12n) return v;
  const step = 10n ** (12n - n);
  const res = divRoundHalfAway(v, step) * step;
  return inLimit(res) ? res : null;
}
