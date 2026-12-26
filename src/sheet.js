// Лист: заполненные ячейки и их ключи по возрастанию (построчно).
import { MAX_COL, cellKey, keyCol, keyRow } from './coords.js';

export class Sheet {
  constructor(name) {
    this.name = name;
    this.cells = new Map(); // ключ -> ячейка
    this.keys = [];
  }

  #lower(key, from = 0) {
    let lo = from;
    let hi = this.keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.keys[mid] < key) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  put(key, cell) {
    if (!this.cells.has(key)) {
      if (!this.keys.length || this.keys.at(-1) < key) this.keys.push(key);
      else this.keys.splice(this.#lower(key), 0, key);
    }
    cell.sheet = this;
    cell.key = key;
    this.cells.set(key, cell);
  }

  delete(key) {
    if (this.cells.delete(key)) this.keys.splice(this.#lower(key), 1);
  }

  /** Ключи заполненных ячеек прямоугольника построчно; время не зависит от его площади. */
  rect(r1, c1, r2, c2) {
    const out = [];
    const end = cellKey(r2, c2);
    let i = this.#lower(cellKey(r1, c1));
    while (i < this.keys.length && this.keys[i] <= end) {
      const key = this.keys[i];
      const col = keyCol(key);
      if (col < c1) i = this.#lower(cellKey(keyRow(key), c1), i + 1);
      else if (col > c2) i = this.#lower(cellKey(keyRow(key), 1) + MAX_COL + c1 - 1, i + 1);
      else {
        out.push(key);
        i++;
      }
    }
    return out;
  }

  /** Сдвигает ячейки при вставке (delta > 0) или удалении опустевших строк или столбцов. */
  shift(axis, at, delta) {
    const cells = new Map();
    for (const key of this.keys) {
      const cell = this.cells.get(key);
      const coord = axis === 'r' ? keyRow(key) : keyCol(key);
      cell.key = coord < at ? key : key + delta * (axis === 'r' ? MAX_COL : 1);
      cells.set(cell.key, cell);
    }
    this.cells = cells;
    this.keys = [...cells.keys()];
  }
}
