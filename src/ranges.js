// Диапазон — прямоугольник на листе книги. Ячеек не хранит: значения берутся через
// вычислитель (get) по требованию, поэтому память не зависит от площади.
export class Range {
  /**
   * get(row, col) -> значение ячейки;
   * entries(sheetName, r1, r2, c1, c2) -> перебор заполненных ячеек прямоугольника ([row, col, value]).
   */
  constructor(sheet, r1, r2, c1, c2, get, entries) {
    this.kind = 'range';
    this.sheet = sheet; // имя листа, на котором лежит диапазон
    this.r1 = r1; this.r2 = r2; this.c1 = c1; this.c2 = c2;
    this.get = get;
    this.entries = entries;
  }
  get isSingleRow() { return this.r1 === this.r2; }
  get isSingleCol() { return this.c1 === this.c2; }
  get width() { return this.c2 - this.c1 + 1; }
  get height() { return this.r2 - this.r1 + 1; }
  contains(row, col) { return row >= this.r1 && row <= this.r2 && col >= this.c1 && col <= this.c2; }
  /** Значение ячейки диапазона по номеру (с 1). */
  cell(row, col) { return this.get(this.r1 + row - 1, this.c1 + col - 1); }
  /** Значения построчно (по всей площади). */
  *cells() {
    for (let row = this.r1; row <= this.r2; row++) {
      for (let col = this.c1; col <= this.c2; col++) yield this.get(row, col);
    }
  }
  /** Заполненные ячейки диапазона: [row, col, value] в порядке построчно, без перебора площади. */
  filled() {
    return this.entries(this.sheet, this.r1, this.r2, this.c1, this.c2);
  }
}

export const isRange = (v) => v instanceof Range;
