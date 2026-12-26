// Как структурные правки меняют ссылки. Одни правила для формул, имён и правок
// с устаревшей ревизии.
//
// Правка адресов:
//   ['ins', axis, sheet, at, count]      axis: 'r' строки, 'c' столбцы
//   ['del', axis, sheet, at, count]
//   ['mv', sheet, r1, c1, r2, c2, toSheet, toRow, toCol]
//   ['ren', from, to]
//   ['add', name]                        адресов не меняет; обратное — ['rm', name]
//   ['rm', name]
import { MAX_COL, MAX_ROW, insideSheet } from './coords.js';
import { orderCorners } from './formula.js';

/** Отрезок строк или столбцов [lo, hi] после вставки или удаления; null — пропал. */
export function shiftSpan(lo, hi, kind, at, count, max) {
  if (kind === 'ins') {
    if (lo >= at) [lo, hi] = [lo + count, hi + count];
    else if (hi >= at) hi += count;
    return lo > max ? null : [lo, Math.min(hi, max)];
  }
  const end = at + count - 1;
  if (lo >= at && hi <= end) return null;
  if (lo > end) lo -= count;
  else if (lo >= at) lo = at;
  if (hi > end) hi -= count;
  else if (hi >= at) hi = at - 1;
  return [lo, hi];
}

const within = (a, b, r1, c1, r2, c2) => a.r >= r1 && b.r <= r2 && a.c >= c1 && b.c <= c2;

/**
 * Ссылка на листе `sheet` после правки: {sheet, a, b, resized} или null (станет #REF!).
 * `a`, `b` — углы, `b === null` у одной ячейки.
 */
export function transformRef(sheet, a, b, change) {
  const same = { sheet, a, b, resized: false };
  switch (change[0]) {
    case 'ins':
    case 'del': {
      const [kind, axis, target, at, count] = change;
      if (sheet !== target) return same;
      const last = b ?? a;
      const span = shiftSpan(a[axis], last[axis], kind, at, count, axis === 'r' ? MAX_ROW : MAX_COL);
      if (!span) return null;
      return {
        sheet,
        a: { ...a, [axis]: span[0] },
        b: b && { ...b, [axis]: span[1] },
        resized: span[1] - span[0] !== last[axis] - a[axis],
      };
    }
    case 'mv': {
      const [, from, r1, c1, r2, c2, to, row, col] = change;
      const dr = row - r1;
      const dc = col - c1;
      if (sheet === from && within(a, b ?? a, r1, c1, r2, c2)) {
        const moved = (p) => p && { ...p, r: p.r + dr, c: p.c + dc };
        return { sheet: to, a: moved(a), b: moved(b), resized: false };
      }
      if (sheet === to && within(a, b ?? a, row, col, r2 + dr, c2 + dc)) return null;
      return same;
    }
    case 'ren':
      return sheet === change[1] ? { ...same, sheet: change[2] } : same;
    case 'rm':
      return sheet === change[1] ? null : same;
    default:
      return same;
  }
}

export function invertChange(change) {
  const [kind] = change;
  if (kind === 'ins') return ['del', ...change.slice(1)];
  if (kind === 'del') return ['ins', ...change.slice(1)];
  if (kind === 'ren') return ['ren', change[2], change[1]];
  if (kind === 'add') return ['rm', change[1]];
  if (kind === 'rm') return ['add', change[1]];
  const [, from, r1, c1, r2, c2, to, row, col] = change;
  return ['mv', to, row, col, row + r2 - r1, col + c2 - c1, from, r1, c1];
}

/** Дерево с заменёнными ссылками; нетронутые ветки остаются теми же объектами. */
export function mapRefs(node, fn) {
  switch (node.t) {
    case 'ref': return fn(node);
    case 'paren':
    case 'un': {
      const x = mapRefs(node.x, fn);
      return x === node.x ? node : { ...node, x };
    }
    case 'bin': {
      const first = mapRefs(node.first, fn);
      let changed = first !== node.first;
      const rest = node.rest.map((pair) => {
        const x = mapRefs(pair[1], fn);
        if (x === pair[1]) return pair;
        changed = true;
        return [pair[0], x];
      });
      return changed ? { ...node, first, rest } : node;
    }
    case 'call': {
      const args = node.args.map((arg) => mapRefs(arg, fn));
      return args.some((arg, i) => arg !== node.args[i]) ? { ...node, args } : node;
    }
    default:
      return node;
  }
}

const sameCorner = (p, q) => p === q || (p !== null && q !== null && p.r === q.r && p.c === q.c);

/**
 * Формула после правки. `host` — лист формулы до правки, `newHost` — после.
 * `loud` — ссылка пропала или диапазон изменил размер, то есть значение надо пересчитать.
 */
export function rewrite(tree, host, newHost, change) {
  let loud = false;
  const next = mapRefs(tree, (node) => {
    const sheet = node.sheet ?? host;
    const to = transformRef(sheet, node.a, node.b, change);
    if (!to) {
      loud = true;
      return { t: 'err' };
    }
    if (to.resized) loud = true;
    const explicit = node.sheet !== null ? to.sheet : (to.sheet === newHost ? null : to.sheet);
    if (explicit === node.sheet && sameCorner(to.a, node.a) && sameCorner(to.b, node.b)) return node;
    return { t: 'ref', sheet: explicit, a: to.a, b: to.b };
  });
  return { tree: next, changed: next !== tree, loud };
}

/** Формула, скопированная на dr строк и dc столбцов: сдвигаются координаты без `$`. */
export function copied(tree, dr, dc) {
  const move = (p) => ({ ...p, r: p.ar ? p.r : p.r + dr, c: p.ac ? p.c : p.c + dc });
  return mapRefs(tree, (node) => {
    let a = move(node.a);
    let b = node.b && move(node.b);
    if (!insideSheet(a.r, a.c) || (b && !insideSheet(b.r, b.c))) return { t: 'err' };
    if (b) [a, b] = orderCorners(a, b);
    return { ...node, a, b };
  });
}
