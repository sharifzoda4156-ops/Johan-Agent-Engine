// Значения: число, строка, true/false, null (пустая ячейка) или CellError.

export class CellError {
  constructor(code) {
    this.code = code;
  }
}

export const isError = (v) => v instanceof CellError;

/** Прерывает вычисление формулы ошибкой. */
export class Fail extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function toNumber(v) {
  if (v === null) return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = Number(v);
  if (Number.isNaN(n)) throw new Fail('#VALUE!');
  return n;
}

export function toText(v) {
  if (v === null) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (isError(v)) return v.code;
  return String(v);
}

/** То, что ввёл человек, кроме формулы. */
export function parseInput(input) {
  if (input[0] === "'") return input.slice(1);
  if (input.trim() !== '' && !Number.isNaN(Number(input))) return Number(input);
  if (input.toUpperCase() === 'TRUE') return true;
  if (input.toUpperCase() === 'FALSE') return false;
  return input;
}

export function typeOf(v) {
  if (v === null) return 'empty';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'boolean') return 'bool';
  return isError(v) ? 'error' : 'text';
}
