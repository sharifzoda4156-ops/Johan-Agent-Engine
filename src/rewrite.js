// Правила изменения ссылок (раздел 4 ТЗ) — в виде функций map-Ref: одна и та же
// функция применяется к ссылкам формул (mapTree2), к именам и к полям операций
// (base.js). Возвращает прямоугольник или null (#REF!).
//
// ref = { sheet: string|null, r1, r2, c1, c2 }; sheet === null — ссылка без листа
// (значит, лист самой формулы; selfSheet — лист формулы).
import { MAX_COL, MAX_ROW, cellName } from './address.js';
import { mapTree } from './refs.js';

const inside = (ref, rect) => ref.r1 >= rect.r1 && ref.r2 <= rect.r2 && ref.c1 >= rect.c1 && ref.c2 <= rect.c2;

/** Вставка строк/столбцов. */
export function insertRef(ref, axis, at, count) {
  const [lo, hi] = axis === 'row' ? [ref.r1, ref.r2] : [ref.c1, ref.c2];
  const limit = axis === 'row' ? MAX_ROW : MAX_COL;
  let a = lo;
  let b = hi;
  if (at <= a) { a += count; b += count; } else if (at <= b) { b += count; }
  if (a > limit) return null;
  if (b > limit) b = limit;
  if (a === lo && b === hi) return ref;
  return axis === 'row' ? { ...ref, r1: a, r2: b } : { ...ref, c1: a, c2: b };
}

/** Удаление строк/столбцов. */
export function deleteRef(ref, axis, at, count) {
  const [lo, hi] = axis === 'row' ? [ref.r1, ref.r2] : [ref.c1, ref.c2];
  const end = at + count - 1;
  if (hi < at) return ref;
  if (lo > end) return axis === 'row' ? { ...ref, r1: lo - count, r2: hi - count } : { ...ref, c1: lo - count, c2: hi - count };
  const newLo = lo < at ? lo : at;
  const newHi = hi <= end ? at - 1 : hi - count;
  if (newHi < newLo) return null;
  if (newLo === lo && newHi === hi) return ref;
  return axis === 'row' ? { ...ref, r1: newLo, r2: newHi } : { ...ref, c1: newLo, c2: newHi };
}

/** Перенос прямоугольника from -> to (левый верхний угол назначения). */
export function moveRef(ref, from, to) {
  if (inside(ref, from)) {
    const dr = to.r1 - from.r1;
    const dc = to.c1 - from.c1;
    return { ...ref, r1: ref.r1 + dr, r2: ref.r2 + dr, c1: ref.c1 + dc, c2: ref.c2 + dc };
  }
  const dest = { r1: to.r1, r2: to.r1 + (from.r2 - from.r1), c1: to.c1, c2: to.c1 + (from.c2 - from.c1) };
  if (inside(ref, dest)) return null;
  return ref;
}

/** Переименование листа. */
export function renameRef(ref, from, to) {
  if (ref.sheet === null || ref.sheet !== from) return ref;
  if (from === to) return ref;
  return { ...ref, sheet: to };
}

/** Удаление листа. */
export function removeSheetRef(ref, sheet) {
  if (ref.sheet === null || ref.sheet !== sheet) return ref;
  return null;
}

export { inside };

/**
 * Обходит дерево формулы и переписывает ссылки через mapRef(ref, node) -> ref|null.
 * Возвращает { tree, changed, seed }, где seed — правка требует вычисления:
 * ссылка стала #REF! или размер диапазона изменился. Чистый сдвиг ссылок
 * (значение ссылки остаётся тем же) вычисления не требует (раздел 3).
 */
export function mapTree2(tree, mapRef) {
  let seed = false;
  const out = mapTree(tree, (ref, node) => {
    const wasRef = node.type === 'ref';
    const wasSize = (ref.r2 - ref.r1) * 1e6 + (ref.c2 - ref.c1);
    const r = mapRef(ref, node);
    if (r === null) { seed = true; return null; }
    if (r.sheet !== ref.sheet || r.r1 !== ref.r1 || r.r2 !== ref.r2 || r.c1 !== ref.c1 || r.c2 !== ref.c2) {
      const size = (r.r2 - r.r1) * 1e6 + (r.c2 - r.c1);
      if (size !== wasSize) seed = true;
      if (wasRef && (r.r1 !== r.r2 || r.c1 !== r.c2)) seed = true; // одна ячейка стала диапазоном
    }
    return r;
  });
  return { tree: out, changed: out !== tree, seed };
}

/** Текст прямоугольника «Лист!A1» или «Лист!A1:C3» (для names() и полей операций). */
export function rectAddr(sheetName, r) {
  const a = cellName({ row: r.r1, col: r.c1 });
  const b = cellName({ row: r.r2, col: r.c2 });
  return a === b ? { sheet: sheetName, addr: a } : { sheet: sheetName, from: a, to: b };
}

/** Дерево -> прямоугольник узла (для имён). */
export const refOf = (r) => ({ sheet: r.sheet, r1: r.r1, r2: r.r2, c1: r.c1, c2: r.c2 });

import { mapNodes } from './refs.js';

/** Лист ссылки (null — лист самой формулы). */
export const refSheet = (ref, self) => (ref.sheet === null ? self : ref.sheet);

/**
 * Переписывает ссылки дерева через mapRef(ref) -> ref|null.
 * Возвращает { tree, changed, seed }: seed — правка требует вычисления (#REF! или
 * размер диапазона изменился; чистый сдвиг ссылок вычисления не требует).
 */
export function mapTreeWithSeed(tree, mapRef) {
  let seed = false;
  const out = mapTree(tree, (ref, node) => {
    const r = mapRef(ref, node);
    if (r === null) { seed = true; return null; }
    if (r.sheet !== ref.sheet || r.r1 !== ref.r1 || r.r2 !== ref.r2 || r.c1 !== ref.c1 || r.c2 !== ref.c2) {
      const wasSize = (ref.r2 - ref.r1) !== (r.r2 - r.r1) || (ref.c2 - ref.c1) !== (r.c2 - r.c1);
      if (wasSize) seed = true;
    }
    return r;
  });
  return { tree: out, changed: out !== tree, seed };
}

/** copy: сдвиг относительных координат (не закреплённых $) на (dr, dc); за край — #REF!. */
export function shiftTree(tree, dr, dc) {
  let seed = false;
  const { tree: out } = mapNodes(tree, (node) => {
    const corner = (c, dRow, dCol) => {
      const row = c.absRow ? c.row : c.row + dRow;
      const col = c.absCol ? c.col : c.col + dCol;
      return { row, col, absRow: c.absRow, absCol: c.absCol };
    };
    if (node.type === 'ref') {
      const a = corner(node.a, dr, dc);
      if (a.row < 1 || a.row > MAX_ROW || a.col < 1 || a.col > MAX_COL) { seed = true; return null; }
      return { type: 'ref', sheet: node.sheet, a };
    }
    const a = corner(node.a, dr, dc);
    const b = corner(node.b, dr, dc);
    // после сдвига углы могут переставиться — снова «левый верхний : правый нижний», $ при своей координате
    const p = { ...a };
    const q = { ...b };
    if (p.row > q.row) { [p.row, q.row] = [q.row, p.row]; [p.absRow, q.absRow] = [q.absRow, p.absRow]; }
    if (p.col > q.col) { [p.col, q.col] = [q.col, p.col]; [p.absCol, q.absCol] = [q.absCol, p.absCol]; }
    if (p.row < 1 || p.row > MAX_ROW || q.row < 1 || q.row > MAX_ROW || p.col < 1 || p.col > MAX_COL || q.col < 1 || q.col > MAX_COL) {
      seed = true;
      return null;
    }
    if (p.row === q.row && p.col === q.col) return { type: 'ref', sheet: node.sheet, a: p };
    return { type: 'range', sheet: node.sheet, a: p, b: q };
  });
  return { tree: out, seed };
}

/** Есть ли в дереве ссылки без листа (для copy их лист — лист, куда скопировали: тот же). */
export { };
