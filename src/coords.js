// Координаты листа: столбцы A…ZZ, строки 1…100000. Ячейка внутри книги — целое число,
// возрастающее построчно.

export const MAX_ROW = 100000;
export const MAX_COL = 702;

export function colName(col) {
  let s = '';
  while (col > 0) {
    s = String.fromCharCode(65 + ((col - 1) % 26)) + s;
    col = Math.floor((col - 1) / 26);
  }
  return s;
}

export function colNumber(name) {
  let n = 0;
  for (const ch of name.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64;
  return n;
}

export const cellKey = (r, c) => (r - 1) * MAX_COL + c - 1;
export const keyRow = (key) => Math.floor(key / MAX_COL) + 1;
export const keyCol = (key) => (key % MAX_COL) + 1;
export const keyName = (key) => colName(keyCol(key)) + keyRow(key);

export const insideSheet = (r, c) => r >= 1 && r <= MAX_ROW && c >= 1 && c <= MAX_COL;

/** 'B7' (без `$`, заглавными) -> ключ; null, если это не адрес листа. */
export function nameKey(name) {
  const m = /^([A-Z]{1,2})([1-9][0-9]{0,5})$/.exec(name);
  if (!m) return null;
  const r = Number(m[2]);
  const c = colNumber(m[1]);
  return insideSheet(r, c) ? cellKey(r, c) : null;
}
