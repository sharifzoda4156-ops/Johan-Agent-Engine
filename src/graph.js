// Граф зависимостей: кто ссылается на ячейку и какие формулы зависят друг от друга.
// Диапазон — отдельный узел, общий для всех формул с таким же прямоугольником,
// поэтому тысяча формул с одним большим диапазоном не даёт тысячу копий рёбер.
import { cellKey, keyCol, keyRow } from './coords.js';
import { visit } from './formula.js';

export class Graph {
  constructor() {
    this.clear();
  }

  clear() {
    this.formulas = new Set();
    this.points = new Map(); // лист -> ключ -> формулы
    this.ranges = new Map(); // лист -> прямоугольник -> узел диапазона
  }

  /** Записывает зависимости формулы; имена читаются из `names`. */
  add(cell, names) {
    this.formulas.add(cell);
    cell.deps = [];
    cell.names = new Set();
    visit(cell.tree, (node) => {
      let ref = node;
      if (node.t === 'name') {
        cell.names.add(node.name);
        ref = names.get(node.name);
        if (!ref) return;
      }
      cell.deps.push(this.#link(ref.sheet ?? cell.sheet.name, ref.a, ref.b ?? ref.a, cell));
    });
  }

  #link(sheet, a, b, cell) {
    if (a.r === b.r && a.c === b.c) {
      const key = cellKey(a.r, a.c);
      const points = entry(this.points, sheet, () => new Map());
      entry(points, key, () => new Set()).add(cell);
      return { sheet, key };
    }
    const id = `${a.r}:${a.c}:${b.r}:${b.c}`;
    const ranges = entry(this.ranges, sheet, () => new Map());
    const range = entry(ranges, id, () => ({ sheet, id, r1: a.r, c1: a.c, r2: b.r, c2: b.c, users: new Set() }));
    range.users.add(cell);
    return { sheet, range };
  }

  remove(cell) {
    if (!this.formulas.delete(cell)) return;
    for (const { sheet, key, range } of cell.deps) {
      if (range) {
        range.users.delete(cell);
        if (!range.users.size) this.ranges.get(sheet).delete(range.id);
      } else {
        const users = this.points.get(sheet).get(key);
        users?.delete(cell);
        if (users && !users.size) this.points.get(sheet).delete(key);
      }
    }
  }

  /**
   * Формулы, которые ссылаются на ячейку. Диапазон с отметкой `mark` уже обойдён
   * и второй раз не раскрывается.
   */
  users(sheet, key, mark, epoch, fn) {
    this.points.get(sheet)?.get(key)?.forEach(fn);
    const ranges = this.ranges.get(sheet);
    if (!ranges) return;
    const row = keyRow(key);
    const col = keyCol(key);
    for (const range of ranges.values()) {
      if (range[mark] === epoch || row < range.r1 || row > range.r2 || col < range.c1 || col > range.c2) continue;
      range[mark] = epoch;
      range.users.forEach(fn);
    }
  }
}

function entry(map, key, make) {
  let value = map.get(key);
  if (value === undefined) {
    value = make();
    map.set(key, value);
  }
  return value;
}

/**
 * Сильно связные компоненты без рекурсии. Компонента отдаётся после всех,
 * от которых зависит.
 */
export function components(vertices, successors, emit) {
  const state = new Map();
  const stack = [];
  const path = [];
  const open = (vertex) => {
    const s = { index: state.size, low: state.size, onStack: true, next: successors(vertex), at: 0, vertex };
    state.set(vertex, s);
    stack.push(s);
    path.push(s);
  };
  for (const root of vertices) {
    if (state.has(root)) continue;
    open(root);
    while (path.length) {
      const s = path.at(-1);
      if (s.at < s.next.length) {
        const vertex = s.next[s.at++];
        const seen = state.get(vertex);
        if (!seen) open(vertex);
        else if (seen.onStack) s.low = Math.min(s.low, seen.index);
        continue;
      }
      path.pop();
      const parent = path.at(-1);
      if (parent) parent.low = Math.min(parent.low, s.low);
      if (s.low !== s.index) continue;
      const group = [];
      let top;
      do {
        top = stack.pop();
        top.onStack = false;
        group.push(top.vertex);
      } while (top !== s);
      emit(group);
    }
  }
}
