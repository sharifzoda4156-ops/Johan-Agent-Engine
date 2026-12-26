// Разреженное хранение ячеек листа с индексами по строкам, столбцам и формулам.
import { cellKey, cellName } from './address.js';

function lowerBound(arr, target) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export class Sheet {
  constructor(name) {
    this.name = name;
    this.cells = new Map(); // cellKey -> CellRecord
    this.byRow = new Map(); // r -> { map: Map<c, CellRecord>, sorted: number[] | null }
    this.byCol = new Map(); // c -> { map: Map<r, CellRecord>, sorted: number[] | null }
    this.formulas = new Set(); // Set<CellRecord>
    this._sortedRows = null;
  }

  get(r, c) {
    return this.cells.get(cellKey(r, c));
  }

  setCell(cell) {
    const { r, c, key } = cell;
    const prev = this.cells.get(key);
    if (prev && prev.ast) this.formulas.delete(prev);

    this.cells.set(key, cell);
    if (cell.ast) this.formulas.add(cell);

    let rowBucket = this.byRow.get(r);
    if (!rowBucket) {
      rowBucket = { map: new Map(), sorted: null };
      this.byRow.set(r, rowBucket);
      this._sortedRows = null;
    }
    if (!rowBucket.map.has(c)) rowBucket.sorted = null;
    rowBucket.map.set(c, cell);

    let colBucket = this.byCol.get(c);
    if (!colBucket) {
      colBucket = { map: new Map(), sorted: null };
      this.byCol.set(c, colBucket);
    }
    if (!colBucket.map.has(r)) colBucket.sorted = null;
    colBucket.map.set(r, cell);
  }

  delete(r, c) {
    const key = cellKey(r, c);
    const prev = this.cells.get(key);
    if (!prev) return undefined;
    this.cells.delete(key);
    if (prev.ast) this.formulas.delete(prev);

    const rowBucket = this.byRow.get(r);
    if (rowBucket) {
      rowBucket.map.delete(c);
      rowBucket.sorted = null;
      if (rowBucket.map.size === 0) {
        this.byRow.delete(r);
        this._sortedRows = null;
      }
    }

    const colBucket = this.byCol.get(c);
    if (colBucket) {
      colBucket.map.delete(r);
      colBucket.sorted = null;
      if (colBucket.map.size === 0) {
        this.byCol.delete(c);
      }
    }
    return prev;
  }

  /** Полная перестройка индексов после массового сдвига координат. */
  rebuildFromList(cellList) {
    this.cells.clear();
    this.byRow.clear();
    this.byCol.clear();
    this.formulas.clear();
    this._sortedRows = null;
    for (const cell of cellList) {
      cell.sheet = this;
      cell.key = cellKey(cell.r, cell.c);
      cell.addr = cellName({ row: cell.r, col: cell.c });
      this.setCell(cell);
    }
  }

  getSortedRows() {
    if (this._sortedRows === null) {
      this._sortedRows = Array.from(this.byRow.keys()).sort((a, b) => a - b);
    }
    return this._sortedRows;
  }

  /** Все заполненные ячейки листа в построчном порядке. */
  *iterAll() {
    const rows = this.getSortedRows();
    for (let i = 0; i < rows.length; i++) {
      const bucket = this.byRow.get(rows[i]);
      if (bucket.sorted === null) {
        bucket.sorted = Array.from(bucket.map.keys()).sort((a, b) => a - b);
      }
      const cols = bucket.sorted;
      for (let j = 0; j < cols.length; j++) {
        yield bucket.map.get(cols[j]);
      }
    }
  }

  /** Заполненные ячейки в прямоугольнике [r1..r2, c1..c2] строго построчно. */
  *iterRange(r1, c1, r2, c2) {
    if (this.cells.size === 0) return;

    // 1x1 быстрый путь
    if (r1 === r2 && c1 === c2) {
      const cell = this.cells.get(cellKey(r1, c1));
      if (cell) yield cell;
      return;
    }

    // Одна строка
    if (r1 === r2) {
      const bucket = this.byRow.get(r1);
      if (!bucket) return;
      if (bucket.sorted === null) {
        bucket.sorted = Array.from(bucket.map.keys()).sort((a, b) => a - b);
      }
      const cols = bucket.sorted;
      for (let i = lowerBound(cols, c1); i < cols.length && cols[i] <= c2; i++) {
        yield bucket.map.get(cols[i]);
      }
      return;
    }

    // Один столбец (уже в построчном порядке!)
    if (c1 === c2) {
      const bucket = this.byCol.get(c1);
      if (!bucket) return;
      if (bucket.sorted === null) {
        bucket.sorted = Array.from(bucket.map.keys()).sort((a, b) => a - b);
      }
      const rows = bucket.sorted;
      for (let i = lowerBound(rows, r1); i < rows.length && rows[i] <= r2; i++) {
        yield bucket.map.get(rows[i]);
      }
      return;
    }

    // Узкий диапазон столбцов на листе с большим числом строк
    const colSpan = c2 - c1 + 1;
    if (colSpan <= 16) {
      let colTotal = 0;
      for (let c = c1; c <= c2; c++) {
        const cb = this.byCol.get(c);
        if (cb) colTotal += cb.map.size;
      }
      if (colTotal === 0) return;
      if (colTotal * 2 < this.byRow.size) {
        const found = [];
        for (let c = c1; c <= c2; c++) {
          const cb = this.byCol.get(c);
          if (!cb) continue;
          if (cb.sorted === null) {
            cb.sorted = Array.from(cb.map.keys()).sort((a, b) => a - b);
          }
          const rows = cb.sorted;
          for (let i = lowerBound(rows, r1); i < rows.length && rows[i] <= r2; i++) {
            found.push(cb.map.get(rows[i]));
          }
        }
        found.sort((a, b) => a.r - b.r || a.c - b.c);
        for (let i = 0; i < found.length; i++) yield found[i];
        return;
      }
    }

    // Общий 2D случай: обход только непустых строк в [r1..r2]
    const rows = this.getSortedRows();
    for (let i = lowerBound(rows, r1); i < rows.length && rows[i] <= r2; i++) {
      const bucket = this.byRow.get(rows[i]);
      if (bucket.sorted === null) {
        bucket.sorted = Array.from(bucket.map.keys()).sort((a, b) => a - b);
      }
      const cols = bucket.sorted;
      for (let j = lowerBound(cols, c1); j < cols.length && cols[j] <= c2; j++) {
        yield bucket.map.get(cols[j]);
      }
    }
  }
}
