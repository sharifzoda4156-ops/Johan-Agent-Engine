// Точные десятичные числа: значение хранится как BigInt в единицах 10^-12.
export const SCALE_DIGITS = 12;
export const SCALE = 10n ** 12n;
export const LIMIT = 10n ** 18n * SCALE; // |x| < 10^18
export const MAX_SCALED = LIMIT - 1n;

export function absBig(x) {
  return x < 0n ? -x : x;
}

/** Целое деление с округлением половины от нуля. */
export function divRound(num, den) {
  if (den <= 0n) throw new Error('divRound: denominator must be positive');
  const neg = num < 0n;
  const a = neg ? -num : num;
  let q = a / den;
  const r = a % den;
  if (r * 2n >= den) q += 1n;
  return neg ? -q : q;
}

export function inRange(x) {
  return absBig(x) < LIMIT;
}

/** Разбор десятичной записи (возможно с экспонентой); половина от нуля до 12 знаков. */
export function parseDecimal(text) {
  const m = /^([+-]?)([0-9]*)(?:\.([0-9]*))?(?:[eE]([+-]?[0-9]+))?$/.exec(text);
  if (!m) return null;
  const [, signText, intRaw, fracRaw = '', expText] = m;
  if (intRaw === '' && fracRaw === '') return null;
  let digitsStr = (intRaw || '') + fracRaw;
  let fracLen = fracRaw.length - Number(expText ?? 0);
  // Убираем ведущие нули, сохраняя длину дробной части.
  digitsStr = digitsStr.replace(/^0+(?=[0-9])/, '');
  if (fracLen < 0) {
    digitsStr += '0'.repeat(-fracLen);
    fracLen = 0;
  }
  digitsStr = digitsStr.replace(/^0+$/, '0');
  if (digitsStr.length > 5000) return null;
  const sign = signText === '-' ? -1n : 1n;
  const digits = BigInt(digitsStr || '0');
  let scaled;
  if (fracLen <= SCALE_DIGITS) {
    scaled = digits * 10n ** BigInt(SCALE_DIGITS - fracLen);
  } else {
    scaled = divRound(digits, 10n ** BigInt(fracLen - SCALE_DIGITS));
  }
  return sign * scaled;
}

/** Число из формулы: только цифры или цифры.цифры, без знака и экспоненты. */
export function parseFormulaNumber(text) {
  if (!/^[0-9]+(?:\.[0-9]+)?$/.test(text)) return null;
  return parseDecimal(text);
}

export function formatNumber(scaled) {
  if (scaled === 0n) return '0';
  const neg = scaled < 0n;
  const a = neg ? -scaled : scaled;
  const intPart = a / SCALE;
  const fracPart = a % SCALE;
  let out = intPart.toString();
  if (fracPart !== 0n) {
    let frac = fracPart.toString().padStart(SCALE_DIGITS, '0').replace(/0+$/, '');
    out += `.${frac}`;
  }
  return neg ? `-${out}` : out;
}

export function addNum(a, b) {
  const r = a + b;
  return inRange(r) ? r : null;
}

export function subNum(a, b) {
  const r = a - b;
  return inRange(r) ? r : null;
}

export function mulNum(a, b) {
  const r = divRound(a * b, SCALE);
  return inRange(r) ? r : null;
}

export function divNum(a, b) {
  if (b === 0n) return { error: '#DIV/0!' };
  const r = divRound(a * SCALE, b);
  return inRange(r) ? { value: r } : { error: '#NUM!' };
}

export function roundTo(a, digits) {
  let unit;
  if (digits >= 0) unit = 10n ** BigInt(SCALE_DIGITS - digits);
  else unit = 10n ** BigInt(SCALE_DIGITS - digits);
  const r = divRound(a, unit) * unit;
  return inRange(r) ? r : null;
}
