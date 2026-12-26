// Перестройка ссылок в формулах и адресах при структурных правках.
import { MAX_COL, MAX_ROW, normalizeRangeEndpoints } from './address.js';
import { formatNumber } from './decimal.js';

const errorNode = () => ({ type: 'error', code: '#REF!' });

function copyCoord(c, row, col) {
  return { col: col ?? c.col, row: row ?? c.row, colAbs: c.colAbs, rowAbs: c.rowAbs };
}

function transformRowInsertSingle(row, at, count) {
  if (row < at) return { row, changed: false, force: false, error: false };
  const nr = row + count;
  if (nr > MAX_ROW) return { row, changed: true, force: true, error: true };
  return { row: nr, changed: true, force: false, error: false };
}

function transformRowInsertRange(r1, r2, at, count) {
  if (r2 < at) return { r1, r2, changed: false, force: false, error: false };
  if (at <= r1) {
    let nr1 = r1 + count;
    let nr2 = r2 + count;
    if (nr1 > MAX_ROW) return { r1, r2, changed: true, force: true, error: true };
    let force = false;
    if (nr2 > MAX_ROW) {
      nr2 = MAX_ROW;
      force = true;
    }
    return { r1: nr1, r2: nr2, changed: true, force, error: false };
  }
  // r1 < at <= r2: диапазон растёт
  let nr2 = r2 + count;
  let force = true;
  if (nr2 > MAX_ROW) nr2 = MAX_ROW;
  return { r1, r2: nr2, changed: true, force, error: false };
}

function transformRowDeleteSingle(row, at, delEnd, count) {
  if (row < at) return { row, changed: false, force: false, error: false };
  if (row <= delEnd) return { row, changed: true, force: true, error: true };
  const nr = row - count;
  if (nr < 1) return { row, changed: true, force: true, error: true };
  return { row: nr, changed: true, force: false, error: false };
}

function transformRowDeleteRange(r1, r2, at, delEnd, count) {
  if (r2 < at) return { r1, r2, changed: false, force: false, error: false };
  if (r1 > delEnd) {
    const nr1 = r1 - count;
    const nr2 = r2 - count;
    if (nr1 < 1) return { r1, r2, changed: true, force: true, error: false };
    const force = nr1 < 1 || nr2 < 1;
    return { r1: nr1, r2: nr2, changed: true, force: false, error: false };
  }
  const nr1 = r1 < at ? r1 : at;
  let nr2;
  if (r2 > delEnd) nr2 = r2 - count;
  else nr2 = at - 1;
  if (nr1 > nr2 || nr2 < 1) return { r1, r2, changed: true, force: true, error: true };
  return { r1: nr1, r2: nr2, changed: true, force: true, error: false };
}

function transformColInsertSingle(col, at, count) {
  if (col < at) return { col, changed: false, force: false, error: false };
  const nc = col + count;
  if (nc > MAX_COL) return { col, changed: true, force: true, error: true };
  return { col: nc, changed: true, force: false, error: false };
}

function transformColInsertRange(c1, c2, at, count) {
  if (c2 < at) return { c1, c2, changed: false, force: false, error: false };
  if (at <= c1) {
    let nc1 = c1 + count;
    let nc2 = c2 + count;
    if (nc1 > MAX_COL) return { c1, c2, changed: true, force: true, error: true };
    let force = false;
    if (nc2 > MAX_COL) {
      nc2 = MAX_COL;
      force = true;
    }
    return { c1: nc1, c2: nc2, changed: true, force, error: false };
  }
  let nc2 = c2 + count;
  const force = true;
  if (nc2 > MAX_COL) nc2 = MAX_COL;
  return { c1, c2: nc2, changed: true, force, error: false };
}

function transformColDeleteSingle(col, at, delEnd, count) {
  if (col < at) return { col, changed: false, force: false, error: false };
  if (col <= delEnd) return { col, changed: true, force: true, error: true };
  const nc = col - count;
  if (nc < 1) return { col, changed: true, force: true, error: true };
  return { col: nc, changed: true, force: false, error: false };
}

function transformColDeleteRange(c1, c2, at, delEnd, count) {
  if (c2 < at) return { c1, c2, changed: false, force: false, error: false };
  if (c1 > delEnd) {
    const nc1 = c1 - count;
    const nc2 = c2 - count;
    if (nc1 < 1) return { c1, c2, changed: true, force: true, error: true };
    return { c1: nc1, c2: nc2, changed: true, force: false, error: false };
  }
  const nc1 = c1 < at ? c1 : at;
  let nc2;
  if (c2 > delEnd) nc2 = c2 - count;
  else nc2 = at - 1;
  if (nc1 > nc2 || nc2 < 1) return { c1, c2, changed: true, force: true, error: true };
  return { c1: nc1, c2: nc2, changed: true, force: true, error: false };
}

function rectsIntersect(a, b) {
  return !(a.r2 < b.r1 || b.r2 < a.r1 || a.c2 < b.c1 || b.c2 < a.c1);
}

function rectInside(inner, outer) {
  return inner.r1 >= outer.r1 && inner.r2 <= outer.r2 && inner.c1 >= outer.c1 && inner.c2 <= outer.c2;
}

function applyActionToRefNode(node, formulaSheetBefore, formulaSheetAfter, action) {
  if (action.type === 'insertRows' || action.type === 'deleteRows' || action.type === 'insertCols' || action.type === 'deleteCols') {
    const target = node.sheet ?? formulaSheetBefore;
    if (target !== action.sheet) return { node, changed: false, force: false, touchedSheet: null };
    if (node.type === 'ref') {
      if (action.type === 'insertRows') {
        const r = transformRowInsertSingle(node.row, action.at, action.count);
        if (r.error) return { node: errorNode(), changed: true, force: true };
        if (!r.changed) return { node, changed: false, force: false };
        return { node: { ...node, row: r.row }, changed: true, force: r.force };
      }
      if (action.type === 'deleteRows') {
        const delEnd = action.at + action.count - 1;
        const r = transformRowDeleteSingle(node.row, action.at, delEnd, action.count);
        if (r.error) return { node: errorNode(), changed: true, force: true };
        if (!r.changed) return { node, changed: false, force: false };
        return { node: { ...node, row: r.row }, changed: true, force: false };
      }
      if (action.type === 'insertCols') {
        const r = transformColInsertSingle(node.col, action.atCol, action.count);
        if (r.error) return { node: errorNode(), changed: true, force: true };
        if (!r.changed) return { node, changed: false, force: false };
        return { node: { ...node, col: r.col }, changed: true, force: r.force };
      }
      const delEnd = action.atCol + action.count - 1;
      const r = transformColDeleteSingle(node.col, action.atCol, delEnd, action.count);
      if (r.error) return { node: errorNode(), changed: true, force: true };
      if (!r.changed) return { node, changed: false, force: false };
      return { node: { ...node, col: r.col }, changed: true, force: false };
    }
    // range
    if (action.type === 'insertRows' || action.type === 'deleteRows') {
      const r1 = node.from.row;
      const r2 = node.to.row;
      const res = action.type === 'insertRows'
        ? transformRowInsertRange(r1, r2, action.at, action.count)
        : transformRowDeleteRange(r1, r2, action.at, action.at + action.count - 1, action.count);
      if (res.error) return { node: errorNode(), changed: true, force: true };
      if (!res.changed) return { node, changed: false, force: false };
      return {
        node: { ...node, from: { ...node.from, row: res.r1 }, to: { ...node.to, row: res.r2 } },
        changed: true,
        force: res.force,
      };
    }
    const c1 = node.from.col;
    const c2 = node.to.col;
    const res = action.type === 'insertCols'
      ? transformColInsertRange(c1, c2, action.atCol, action.count)
      : transformColDeleteRange(c1, c2, action.atCol, action.atCol + action.count - 1, action.count);
    if (res.error) return { node: errorNode(), changed: true, force: true };
    if (!res.changed) return { node, changed: false, force: false };
    return {
      node: { ...node, from: { ...node.from, col: res.c1 }, to: { ...node.to, col: res.c2 } },
      changed: true,
      force: res.force,
    };
  }

  if (action.type === 'renameSheet') {
    if (node.sheet === action.from) {
      return { node: { ...node, sheet: action.to }, changed: true, force: false };
    }
    return { node, changed: false, force: false };
  }

  if (action.type === 'removeSheet') {
    const target = node.sheet ?? formulaSheetBefore;
    if (target === action.sheet) {
      return { node: errorNode(), changed: true, force: true };
    }
    return { node, changed: false, force: false };
  }

  if (action.type === 'move') {
    const src = action.fromRect;
    const dst = action.toRect;
    const dr = action.toRect.r1 - action.fromRect.r1;
    const dc = action.toRect.c1 - action.fromRect.c1;
    let newSheet = node.sheet ?? formulaSheetBefore;
    let force = false;
    let newCoords = null;
    if (node.type === 'ref') {
      const rect = { r1: node.row, r2: node.row, c1: node.col, c2: node.col };
      if (newSheet === action.from.sheet && rectInside(rect, src)) {
        newSheet = action.to.sheet;
        newCoords = { ...node, row: node.row + dr, col: node.col + dc };
        force = true;
      } else if (newSheet === action.to.sheet && rectInside(rect, dst)) {
        return { node: errorNode(), changed: true, force: true };
      } else if (
        (newSheet === action.from.sheet && rectsIntersect(rect, src)) ||
        (newSheet === action.to.sheet && rectsIntersect(rect, dst))
      ) {
        force = true;
      }
    } else {
      const rect = { r1: node.from.row, r2: node.to.row, c1: node.from.col, c2: node.to.col };
      if (newSheet === action.from.sheet && rectInside(rect, src)) {
        newSheet = action.to.sheet;
        newCoords = {
          ...node,
          from: copyCoord(node.from, node.from.row + dr, node.from.col + dc),
          to: copyCoord(node.to, node.to.row + dr, node.to.col + dc),
        };
        force = true;
      } else if (newSheet === action.to.sheet && rectInside(rect, dst)) {
        return { node: errorNode(), changed: true, force: true };
      } else if (
        (newSheet === action.from.sheet && rectsIntersect(rect, src)) ||
        (newSheet === action.to.sheet && rectsIntersect(rect, dst))
      ) {
        force = true;
      }
    }
    const base = newCoords ?? node;
    let sheetField;
    if (base.sheet !== null) {
      sheetField = newSheet;
    } else {
      sheetField = newSheet === formulaSheetAfter ? null : newSheet;
    }
    const changed = newCoords !== null || sheetField !== node.sheet;
    const outNode = changed ? { ...base, sheet: sheetField } : node;
    return { node: outNode, changed, force };
  }

  return { node, changed: false, force: false };
}

function mapAst(node, formulaSheetBefore, formulaSheetAfter, action, acc) {
  switch (node.type) {
    case 'number':
    case 'string':
    case 'bool':
    case 'error':
    case 'name':
      return node;
    case 'paren': {
      const inner = mapAst(node.inner, formulaSheetBefore, formulaSheetAfter, action, acc);
      return inner === node.inner ? node : { ...node, inner };
    }
    case 'unary': {
      const arg = mapAst(node.arg, formulaSheetBefore, formulaSheetAfter, action, acc);
      return arg === node.arg ? node : { ...node, arg };
    }
    case 'binary': {
      const args = node.args.map((a) => mapAst(a, formulaSheetBefore, formulaSheetAfter, action, acc));
      let changed = false;
      for (let i = 0; i < args.length; i++) if (args[i] !== node.args[i]) changed = true;
      return changed ? { ...node, args } : node;
    }
    case 'call': {
      const args = node.args.map((a) => mapAst(a, formulaSheetBefore, formulaSheetAfter, action, acc));
      let changed = false;
      for (let i = 0; i < args.length; i++) if (args[i] !== node.args[i]) changed = true;
      return changed ? { ...node, args } : node;
    }
    case 'ref':
    case 'range': {
      const res = applyActionToRefNode(node, formulaSheetBefore, formulaSheetAfter, action);
      if (res.force) acc.force = true;
      if (res.changed) acc.changed = true;
      return res.node;
    }
    default:
      throw new Error(`неизвестный узел ${node.type}`);
  }
}

export function rewriteAst(ast, formulaSheet, action, { formulaSheetAfter = formulaSheet } = {}) {
  const acc = { changed: false, force: false };
  const out = mapAst(ast, formulaSheet, formulaSheetAfter, action, acc);
  return { ast: out, changed: acc.changed, force: acc.force };
}

/** Сдвиг относительных ссылок при copy. */
export function rewriteCopyAst(ast, dr, dc) {
  const walk = (node) => {
    switch (node.type) {
      case 'number':
      case 'string':
      case 'bool':
      case 'error':
      case 'name':
        return node;
      case 'paren': {
        const inner = walk(node.inner);
        return inner === node.inner ? node : { ...node, inner };
      }
      case 'unary': {
        const arg = walk(node.arg);
        return arg === node.arg ? node : { ...node, arg };
      }
      case 'binary': {
        const args = node.args.map(walk);
        return args.some((a, i) => a !== node.args[i]) ? { ...node, args } : node;
      }
      case 'call': {
        const args = node.args.map(walk);
        return args.some((a, i) => a !== node.args[i]) ? { ...node, args } : node;
      }
      case 'ref': {
        const col = node.colAbs ? node.col : node.col + dc;
        const row = node.rowAbs ? node.row : node.row + dr;
        if (col < 1 || col > MAX_COL || row < 1 || row > MAX_ROW) return errorNode();
        if (col === node.col && row === node.row) return node;
        return { ...node, col, row };
      }
      case 'range': {
        const a = {
          col: node.from.colAbs ? node.from.col : node.from.col + dc,
          row: node.from.rowAbs ? node.from.row : node.from.row + dr,
          colAbs: node.from.colAbs,
          rowAbs: node.from.rowAbs,
        };
        const b = {
          col: node.to.colAbs ? node.to.col : node.to.col + dc,
          row: node.to.rowAbs ? node.to.row : node.to.row + dr,
          colAbs: node.to.colAbs,
          rowAbs: node.to.rowAbs,
        };
        if (
          a.col < 1 || a.col > MAX_COL || a.row < 1 || a.row > MAX_ROW ||
          b.col < 1 || b.col > MAX_COL || b.row < 1 || b.row > MAX_ROW
        ) {
          return errorNode();
        }
        const { from, to } = normalizeRangeEndpoints(a, b);
        if (
          from.col === node.from.col && from.row === node.from.row &&
          to.col === node.to.col && to.row === node.to.row &&
          from.colAbs === node.from.colAbs && from.rowAbs === node.from.rowAbs &&
          to.colAbs === node.to.colAbs && to.rowAbs === node.to.rowAbs
        ) return node;
        return { ...node, from, to };
      }
      default:
        throw new Error(`неизвестный узел ${node.type}`);
    }
  };
  return walk(ast);
}

/** Преобразование адреса/диапазона операции через действие истории; null при конфликте. */
export function transformAddressAction(sheet, from, to, action) {
  const node = to
    ? { type: 'range', sheet, from: { ...from }, to: { ...to } }
    : { type: 'ref', sheet, col: from.col, row: from.row, colAbs: false, rowAbs: false };
  const { ast } = rewriteAst(node, sheet, action);
  if (ast.type === 'error') return null;
  if (ast.type === 'ref') {
    return { sheet: ast.sheet, from: { col: ast.col, row: ast.row }, to: null };
  }
  if (ast.type === 'range') {
    return {
      sheet: ast.sheet,
      from: { col: ast.from.col, row: ast.from.row },
      to: { col: ast.to.col, row: ast.to.row },
    };
  }
  return null;
}

export function transformFormulaTextThroughActions(input, startSheet, startFrom, actions) {
  if (input === null || input[0] !== '=') return { input, sheet: startSheet, movedFrom: startFrom };
  // Импортируем parse/render здесь, чтобы не было цикла модулей.
  return { input, sheet: startSheet };
}
