// Преобразование ссылок в AST формул и адресах.
import { MAX_COL, MAX_ROW } from './address.js';
import { normalizeRange } from './parser.js';

function mapNode(node, fn) {
  switch (node.type) {
    case 'ref':
    case 'range':
    case 'error':
    case 'literal':
    case 'name':
      return fn(node);
    case 'group': {
      const inner = mapNode(node.inner, fn);
      return inner === node.inner ? node : { type: 'group', inner };
    }
    case 'unary': {
      const arg = mapNode(node.arg, fn);
      return arg === node.arg ? node : { ...node, arg };
    }
    case 'chain': {
      let changed = false;
      const args = node.args.map((a) => {
        const r = mapNode(a, fn);
        if (r !== a) changed = true;
        return r;
      });
      return changed ? { ...node, args } : node;
    }
    case 'call': {
      let changed = false;
      const args = node.args.map((a) => {
        const r = mapNode(a, fn);
        if (r !== a) changed = true;
        return r;
      });
      return changed ? { ...node, args } : node;
    }
    default:
      return node;
  }
}

function insertRangeBound(r1, r2, at, count, max) {
  let a = r1;
  let b = r2;
  if (at <= r1) { a += count; b += count; }
  else if (at <= r2) { b += count; }
  if (a > max) return null;
  if (b > max) b = max;
  return { a, b, dirty: (b - a) !== (r2 - r1) };
}

function deleteRangeBound(r1, r2, at, count) {
  const end = at + count - 1;
  if (at <= r1 && r2 <= end) return null;
  let a = r1;
  let b = r2;
  if (a >= at && a <= end) a = at;
  else if (a > end) a -= count;
  if (b >= at && b <= end) b = at - 1;
  else if (b > end) b -= count;
  if (a > b) return null;
  return { a, b, dirty: (b - a) !== (r2 - r1) };
}

function transformRefStruct(node, formulaSheet, action) {
  const effective = node.sheet ?? formulaSheet;
  if (effective !== action.sheet) return { node, dirty: false };
  if (action.type === 'insertRows') {
    if (node.row < action.at) return { node, dirty: false };
    const row = node.row + action.count;
    if (row > MAX_ROW) return { node: { type: 'error', code: '#REF!' }, dirty: true };
    return { node: { ...node, row }, dirty: false };
  }
  if (action.type === 'deleteRows') {
    const end = action.at + action.count - 1;
    if (node.row >= action.at && node.row <= end) {
      return { node: { type: 'error', code: '#REF!' }, dirty: true };
    }
    if (node.row > end) return { node: { ...node, row: node.row - action.count }, dirty: false };
    return { node, dirty: false };
  }
  if (action.type === 'insertCols') {
    if (node.col < action.at) return { node, dirty: false };
    const col = node.col + action.count;
    if (col > MAX_COL) return { node: { type: 'error', code: '#REF!' }, dirty: true };
    return { node: { ...node, col }, dirty: false };
  }
  if (action.type === 'deleteCols') {
    const end = action.at + action.count - 1;
    if (node.col >= action.at && node.col <= end) {
      return { node: { type: 'error', code: '#REF!' }, dirty: true };
    }
    if (node.col > end) return { node: { ...node, col: node.col - action.count }, dirty: false };
    return { node, dirty: false };
  }
  return { node, dirty: false };
}

function transformRangeStruct(node, formulaSheet, action) {
  const effective = node.sheet ?? formulaSheet;
  if (effective !== action.sheet) return { node, dirty: false };
  let r1 = node.from.row;
  let r2 = node.to.row;
  let c1 = node.from.col;
  let c2 = node.to.col;
  let dirty = false;
  if (action.type === 'insertRows') {
    const res = insertRangeBound(r1, r2, action.at, action.count, MAX_ROW);
    if (!res) return { node: { type: 'error', code: '#REF!' }, dirty: true };
    r1 = res.a; r2 = res.b; dirty ||= res.dirty;
  } else if (action.type === 'deleteRows') {
    const res = deleteRangeBound(r1, r2, action.at, action.count);
    if (!res) return { node: { type: 'error', code: '#REF!' }, dirty: true };
    r1 = res.a; r2 = res.b; dirty ||= res.dirty;
  } else if (action.type === 'insertCols') {
    const res = insertRangeBound(c1, c2, action.at, action.count, MAX_COL);
    if (!res) return { node: { type: 'error', code: '#REF!' }, dirty: true };
    c1 = res.a; c2 = res.b; dirty ||= res.dirty;
  } else if (action.type === 'deleteCols') {
    const res = deleteRangeBound(c1, c2, action.at, action.count);
    if (!res) return { node: { type: 'error', code: '#REF!' }, dirty: true };
    c1 = res.a; c2 = res.b; dirty ||= res.dirty;
  }
  if (r1 === node.from.row && r2 === node.to.row && c1 === node.from.col && c2 === node.to.col) {
    return { node, dirty };
  }
  return {
    node: {
      ...node,
      from: { ...node.from, row: r1, col: c1 },
      to: { ...node.to, row: r2, col: c2 },
    },
    dirty,
  };
}

/** Сдвиг/удаление строк и столбцов в AST. */
export function transformAstStructural(ast, formulaSheet, action) {
  let dirty = false;
  const next = mapNode(ast, (node) => {
    if (node.type === 'ref') {
      const r = transformRefStruct(node, formulaSheet, action);
      dirty ||= r.dirty;
      return r.node;
    }
    if (node.type === 'range') {
      const r = transformRangeStruct(node, formulaSheet, action);
      dirty ||= r.dirty;
      return r.node;
    }
    return node;
  });
  return { ast: next, dirty };
}

export function transformAstRename(ast, from, to) {
  return mapNode(ast, (node) => {
    if ((node.type === 'ref' || node.type === 'range') && node.sheet === from) {
      return { ...node, sheet: to };
    }
    return node;
  });
}

export function transformAstRemove(ast, target) {
  let dirty = false;
  const next = mapNode(ast, (node) => {
    if ((node.type === 'ref' || node.type === 'range') && node.sheet === target) {
      dirty = true;
      return { type: 'error', code: '#REF!' };
    }
    return node;
  });
  return { ast: next, dirty };
}

function moveRefNode(node, formulaSheet, formulaMoved, move) {
  const formulaNewSheet = formulaMoved ? move.dstSheet : formulaSheet;
  const effective = node.sheet ?? formulaSheet;
  const inA = effective === move.srcSheet
    && node.row >= move.r1 && node.row <= move.r2
    && node.col >= move.c1 && node.col <= move.c2;
  let targetSheet = effective;
  let row = node.row;
  let col = node.col;
  if (inA) {
    targetSheet = move.dstSheet;
    row += move.dr;
    col += move.dc;
  } else if (effective === move.dstSheet
    && node.row >= move.destR1 && node.row <= move.destR2
    && node.col >= move.destC1 && node.col <= move.destC2) {
    return { node: { type: 'error', code: '#REF!' }, dirty: true };
  }
  const newSheet = node.sheet !== null
    ? targetSheet
    : (formulaNewSheet === targetSheet ? null : targetSheet);
  if (newSheet === node.sheet && row === node.row && col === node.col) {
    return { node, dirty: false };
  }
  return { node: { ...node, sheet: newSheet, row, col }, dirty: false };
}

function moveRangeNode(node, formulaSheet, formulaMoved, move) {
  const formulaNewSheet = formulaMoved ? move.dstSheet : formulaSheet;
  const effective = node.sheet ?? formulaSheet;
  const r1 = node.from.row; const r2 = node.to.row;
  const c1 = node.from.col; const c2 = node.to.col;
  const inA = effective === move.srcSheet
    && r1 >= move.r1 && r2 <= move.r2 && c1 >= move.c1 && c2 <= move.c2;
  let targetSheet = effective;
  let nr1 = r1; let nr2 = r2; let nc1 = c1; let nc2 = c2;
  if (inA) {
    targetSheet = move.dstSheet;
    nr1 += move.dr; nr2 += move.dr;
    nc1 += move.dc; nc2 += move.dc;
  } else if (effective === move.dstSheet
    && r1 >= move.destR1 && r2 <= move.destR2
    && c1 >= move.destC1 && c2 <= move.destC2) {
    return { node: { type: 'error', code: '#REF!' }, dirty: true };
  }
  const newSheet = node.sheet !== null
    ? targetSheet
    : (formulaNewSheet === targetSheet ? null : targetSheet);
  if (newSheet === node.sheet && nr1 === r1 && nr2 === r2 && nc1 === c1 && nc2 === c2) {
    return { node, dirty: false };
  }
  return {
    node: {
      ...node,
      sheet: newSheet,
      from: { ...node.from, row: nr1, col: nc1 },
      to: { ...node.to, row: nr2, col: nc2 },
    },
    dirty: false,
  };
}

export function transformAstMove(ast, formulaSheet, formulaMoved, move) {
  let dirty = false;
  const next = mapNode(ast, (node) => {
    if (node.type === 'ref') {
      const r = moveRefNode(node, formulaSheet, formulaMoved, move);
      dirty ||= r.dirty;
      return r.node;
    }
    if (node.type === 'range') {
      const r = moveRangeNode(node, formulaSheet, formulaMoved, move);
      dirty ||= r.dirty;
      return r.node;
    }
    return node;
  });
  return { ast: next, dirty };
}

export function transformAstCopy(ast, dRow, dCol) {
  return mapNode(ast, (node) => {
    if (node.type === 'ref') {
      const row = node.row + (node.rowAbs ? 0 : dRow);
      const col = node.col + (node.colAbs ? 0 : dCol);
      if (row < 1 || row > MAX_ROW || col < 1 || col > MAX_COL) {
        return { type: 'error', code: '#REF!' };
      }
      return { ...node, row, col };
    }
    if (node.type === 'range') {
      const r1 = node.from.row + (node.from.rowAbs ? 0 : dRow);
      const c1 = node.from.col + (node.from.colAbs ? 0 : dCol);
      const r2 = node.to.row + (node.to.rowAbs ? 0 : dRow);
      const c2 = node.to.col + (node.to.colAbs ? 0 : dCol);
      if ([r1, r2].some((r) => r < 1 || r > MAX_ROW) || [c1, c2].some((c) => c < 1 || c > MAX_COL)) {
        return { type: 'error', code: '#REF!' };
      }
      const a = { row: r1, col: c1, rowAbs: node.from.rowAbs, colAbs: node.from.colAbs };
      const b = { row: r2, col: c2, rowAbs: node.to.rowAbs, colAbs: node.to.colAbs };
      return normalizeRange(node.sheet, a, b);
    }
    return node;
  });
}

/** Преобразует адрес-ячейку/диапазон при вставке/удалении; null значит #REF. */
export function transformAddrStructural(addr, action) {
  if (addr.sheet !== action.sheet) return addr;
  let r1 = addr.from.row;
  let r2 = addr.to.row;
  let c1 = addr.from.col;
  let c2 = addr.to.col;
  if (!addr.isRange) {
    if (action.type === 'insertRows') {
      if (r1 >= action.at) r1 += action.count;
      if (r1 > MAX_ROW) return null;
    } else if (action.type === 'deleteRows') {
      const end = action.at + action.count - 1;
      if (r1 >= action.at && r1 <= end) return null;
      if (r1 > end) r1 -= action.count;
    } else if (action.type === 'insertCols') {
      if (c1 >= action.at) c1 += action.count;
      if (c1 > MAX_COL) return null;
    } else if (action.type === 'deleteCols') {
      const end = action.at + action.count - 1;
      if (c1 >= action.at && c1 <= end) return null;
      if (c1 > end) c1 -= action.count;
    }
    return {
      ...addr, from: { row: r1, col: c1 }, to: { row: r1, col: c1 },
    };
  }
  if (action.type === 'insertRows') {
    const res = insertRangeBound(r1, r2, action.at, action.count, MAX_ROW);
    if (!res) return null;
    r1 = res.a; r2 = res.b;
  } else if (action.type === 'deleteRows') {
    const res = deleteRangeBound(r1, r2, action.at, action.count);
    if (!res) return null;
    r1 = res.a; r2 = res.b;
  } else if (action.type === 'insertCols') {
    const res = insertRangeBound(c1, c2, action.at, action.count, MAX_COL);
    if (!res) return null;
    c1 = res.a; c2 = res.b;
  } else if (action.type === 'deleteCols') {
    const res = deleteRangeBound(c1, c2, action.at, action.count);
    if (!res) return null;
    c1 = res.a; c2 = res.b;
  }
  return {
    ...addr, from: { row: r1, col: c1 }, to: { row: r2, col: c2 },
  };
}

/** Адрес-ячейка/диапазон под действием move; null значит #REF. */
export function transformAddrMove(addr, move) {
  const sheet = addr.sheet;
  const r1 = addr.from.row; const r2 = addr.to.row;
  const c1 = addr.from.col; const c2 = addr.to.col;
  if (!addr.isRange) {
    if (sheet === move.srcSheet
      && r1 >= move.r1 && r1 <= move.r2 && c1 >= move.c1 && c1 <= move.c2) {
      return {
        ...addr,
        sheet: move.dstSheet,
        from: { row: r1 + move.dr, col: c1 + move.dc },
        to: { row: r1 + move.dr, col: c1 + move.dc },
      };
    }
    if (sheet === move.dstSheet
      && r1 >= move.destR1 && r1 <= move.destR2 && c1 >= move.destC1 && c1 <= move.destC2) {
      return null;
    }
    return addr;
  }
  if (sheet === move.srcSheet
    && r1 >= move.r1 && r2 <= move.r2 && c1 >= move.c1 && c2 <= move.c2) {
    return {
      ...addr,
      sheet: move.dstSheet,
      from: { row: r1 + move.dr, col: c1 + move.dc },
      to: { row: r2 + move.dr, col: c2 + move.dc },
    };
  }
  if (sheet === move.dstSheet
    && r1 >= move.destR1 && r2 <= move.destR2 && c1 >= move.destC1 && c2 <= move.destC2) {
    return null;
  }
  return addr;
}

export function rectsOverlap(a, b) {
  return a.sheet === b.sheet
    && a.r1 <= b.r2 && a.r2 >= b.r1 && a.c1 <= b.c2 && a.c2 >= b.c1;
}
