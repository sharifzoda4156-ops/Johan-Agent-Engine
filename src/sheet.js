import { cellName, parseCell } from './address.js';

/** Лист: разреженное хранилище ячеек и запрос по прямоугольнику построчно. */
export class Sheet {
  constructor(name, cells = new Map()) {
    this.name = name;
    this.cells = cells;
    this.version = 0;
    this.sorted = null;
    this.sortedVersion = -1;
  }

  get(addr) {
    return this.cells.get(addr);
  }

  set(addr, cell) {
    this.cells.set(addr, cell);
    this.version++;
  }

  delete(addr) {
    if (this.cells.delete(addr)) this.version++;
  }

  clone(name = this.name) {
    return new Sheet(name, new Map(this.cells));
  }

  #build() {
    if (this.sorted && this.sortedVersion === this.version) return this.sorted;
    const arr = [];
    for (const [addr, cell] of this.cells) {
      const { row, col } = parseCell(addr);
      arr.push({ addr, cell, row, col });
    }
    arr.sort((a, b) => a.row - b.row || a.col - b.col);
    this.sorted = arr;
    this.sortedVersion = this.version;
    return arr;
  }

  /** Заполненные ячейки прямоугольника r1..r2, c1..c2 построчно. */
  queryRect(r1, c1, r2, c2) {
    if (r1 > r2 || c1 > c2 || this.cells.size === 0) return [];
    const arr = this.#build();
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid].row < r1) lo = mid + 1;
      else hi = mid;
    }
    const out = [];
    for (let i = lo; i < arr.length; i++) {
      const e = arr[i];
      if (e.row > r2) break;
      if (e.col >= c1 && e.col <= c2) out.push(e);
    }
    return out;
  }

  cellAt(row, col) {
    return this.cells.get(cellName({ row, col }));
  }
}
