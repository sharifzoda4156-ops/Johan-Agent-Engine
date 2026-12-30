import { MAX_COL, MAX_ROW, normalize } from './address.js';

export const broken = Object.freeze({ type: 'error', code: '#REF!' });
export const dimensions = (ref) => {
  const end = ref.end ?? ref.start;
  return { height: end.row - ref.start.row + 1, width: end.col - ref.start.col + 1 };
};

export function contains(rect, ref) {
  const end = rect.end ?? rect.start;
  const last = ref.end ?? ref.start;
  return rect.start.row <= ref.start.row && rect.start.col <= ref.start.col
    && end.row >= last.row && end.col >= last.col;
}

export function intersects(a, b) {
  const endA = a.end ?? a.start;
  const endB = b.end ?? b.start;
  return a.start.row <= endB.row && b.start.row <= endA.row
    && a.start.col <= endB.col && b.start.col <= endA.col;
}

export const inBounds = ({ row, col }) => row >= 1 && row <= MAX_ROW && col >= 1 && col <= MAX_COL;
export const offset = (cell, row, col) => ({ ...cell, row: cell.row + row, col: cell.col + col });

export function destination(from, to) {
  const { height, width } = dimensions(from);
  return { ...to, end: offset(to.start, height - 1, width - 1) };
}

export function axisInterval(first, last, at, count, insert, limit) {
  if (insert) {
    const start = first >= at ? first + count : first;
    const end = last >= at ? Math.min(last + count, limit) : last;
    return start > end ? null : [start, end];
  }
  const after = at + count;
  if (last < at) return [first, last];
  if (first >= after) return [first - count, last - count];
  if (first >= at && last < after) return null;
  return [Math.min(first, at), last < after ? at - 1 : last - count];
}

export function copyReference(ref, rows, cols) {
  function cell(from) {
    return offset(from, from.lockRow ? 0 : rows, from.lockCol ? 0 : cols);
  }
  const start = cell(ref.start);
  const end = ref.end ? cell(ref.end) : null;
  return inBounds(start) && (!end || inBounds(end)) ? normalize({ ...ref, start, end }) : broken;
}

// hostAfter is relevant only when the formula itself crosses between sheets.
export function transformReference(ref, previousHost, hostAfter, event) {
  if (ref.type === 'error') return ref;
  const sheet = ref.sheet ?? previousHost;
  switch (event.kind) {
    case 'axis': {
      if (event.sheet !== sheet) return ref;
      const { axis, at, count, insert } = event;
      const limit = axis === 'row' ? MAX_ROW : MAX_COL;
      const interval = axisInterval(ref.start[axis], (ref.end ?? ref.start)[axis], at, count, insert, limit);
      if (!interval) return broken;
      return {
        ...ref, start: { ...ref.start, [axis]: interval[0] },
        end: ref.end ? { ...ref.end, [axis]: interval[1] } : null,
      };
    }
    case 'rename': return ref.sheet === event.sheet ? { ...ref, sheet: event.name } : ref;
    case 'remove': return sheet === event.sheet ? broken : ref;
    case 'move': {
      const { from, to } = event;
      if (sheet === from.sheet && contains(from, ref)) {
        const rows = to.start.row - from.start.row;
        const cols = to.start.col - from.start.col;
        return {
          ...ref, sheet: ref.sheet !== null || hostAfter !== to.sheet ? to.sheet : null,
          start: offset(ref.start, rows, cols), end: ref.end ? offset(ref.end, rows, cols) : null,
        };
      }
      if (sheet === to.sheet && contains(to, ref)) return broken;
      return ref.sheet === null && previousHost !== hostAfter ? { ...ref, sheet } : ref;
    }
    default: return ref;
  }
}

export function affectsValue(before, after, host, event) {
  if (before.type === 'error') return false;
  if (after.type === 'error') return true;
  const sheet = before.sheet ?? host;
  if (event.kind === 'rename') return sheet === event.name && event.sheet !== event.name;
  if (event.kind === 'move' || event.kind === 'copy') {
    return sheet === event.to.sheet && intersects(before, event.to)
      || event.kind === 'move' && sheet === event.from.sheet && intersects(before, event.from);
  }
  const size = dimensions(before);
  const next = dimensions(after);
  return size.height !== next.height || size.width !== next.width;
}
