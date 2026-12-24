// Точная целочисленная арифметика: произведения и доли могут превышать 2^53,
// поэтому считаем в BigInt, а наружу отдаём Number (итоги укладываются в 2^53 - 1).

export const mul = (a, b) => BigInt(a) * BigInt(b);

/** Делит целое на целое с округлением половины вверх (a >= 0, b > 0). */
export function divRoundHalfUp(a, b) {
  const num = BigInt(a);
  const den = BigInt(b);
  if (den <= 0n) throw new RangeError('делитель должен быть положительным');
  if (num < 0n) throw new RangeError('делимое должно быть неотрицательным');
  return (2n * num + den) / (2n * den);
}

/** Доля стоимости: round(C·q/Q), половина цента вверх. */
export function costShare(cost, qty, total) {
  return Number(divRoundHalfUp(BigInt(cost) * BigInt(qty), BigInt(total)));
}
