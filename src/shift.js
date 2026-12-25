// Перестройка ссылок в формулах и именах.
import { MAX_COL, MAX_ROW, canonicalRange } from './address.js';
import { formatFormula, walkAst } from './parser.js';

export function mapAst(node, fn) {
  switch (node.type) {
    case 'ref':
    case 'range': {
      const repl = fn(node);
      return repl === undefined || repl === null ? node : repl;
    }
    case 'paren': {
      const inner = mapAst(node.expr, fn);
      return inner === node.expr ? node : { ...node, expr: inner };
    }
    case 'unary': {
      const arg = mapAst(node.arg, fn);
      return arg === node.arg ? node : { ...node, arg };
    }
    case 'chain': {
      let changed = false;
      const items = node.items.map((it) => {
        const n = mapAst(it.node, fn);
        if (n !== it.node) changed = true;
        return n === it.node ? it : { ...it, node: n };
      });
      return changed ? { ...node, items } : node;
    }
    case 'call': {
      let changed = false;
      const args = node.args.map((a) => {
        const n = mapAst(a, fn);
        if (n !== a) changed = true;
        return n;
      });
      return changed ? { ...node, args } : node;
    }
    default:
      return node;
  }
}

export function astNames(ast) {
  const out = [];
  walkAst(ast, (n) => {
    if (n.type === 'name') out.push(n.name);
  });
  return out;
}

export function astExplicitSheets(ast) {
  const out = new Set();
  walkAst(ast, (n) => {
    if ((n.type === 'ref' || n.type === 'range') && n.sheet !== null) out.add(n.sheet);
  });
  return out;
}

export function errorNode() {
  return { type: 'error', code: '#REF!' };
}

function sameAddr(a, b) {
  return a.row === b.row && a.col === b.col && !!a.rowAbs === !!b.rowAbs && !!a.colAbs === !!b.colAbs;
}

export function transformRowRef(addr, at, mode, count) {
  let row = addr.row;
  if (mode === 'insert') {
    if (row >= at) row += count;
    if (row > MAX_ROW) return null;
  } else {
    if (row >= at && row < at + count) return null;
    if (row >= at + count) row -= count;
    if (row < 1) return null;
  }
  return { ...addr, row };
}

export function transformRowRange(from, to, at, mode, count) {
  let lo = from.row;
  let hi = to.row;
  const oldSize = hi - lo;
  if (mode === 'insert') {
    if (at <= lo) {
      lo += count;
      hi += count;
    } else if (at <= hi) {
      hi += count;
    }
    if (lo > MAX_ROW) return null;
    if (hi > MAX_ROW) hi = MAX_ROW;
  } else {
    if (hi < at) {
      // без изменений
    } else if (lo >= at + count) {
      lo -= count;
      hi -= count;
    } else {
      const nlo = lo < at ? lo : at;
      const nhi = hi >= at + count ? hi - count : at - 1;
      lo = nlo;
      hi = nhi;
    }
    if (lo > hi || lo < 1 || hi < 1) return null;
    if (hi > MAX_ROW) hi = MAX_ROW;
  }
  if (lo > hi) return null;
  return {
    from: { ...from, row: lo },
    to: { ...to, row: hi },
    sizeChanged: hi - lo !== oldSize,
  };
}

export function transformColRef(addr, at, mode, count) {
  let col = addr.col;
  if (mode === 'insert') {
    if (col >= at) col += count;
    if (col > MAX_COL) return null;
  } else {
    if (col >= at && col < at + count) return null;
    if (col >= at + count) col -= count;
    if (col < 1) return null;
  }
  return { ...addr, col };
}

export function transformColRange(from, to, at, mode, count) {
  let lo = from.col;
  let hi = to.col;
  const oldSize = hi - lo;
  if (mode === 'insert') {
    if (at <= lo) {
      lo += count;
      hi += count;
    } else if (at <= hi) {
      hi += count;
    }
    if (lo > MAX_COL) return null;
    if (hi > MAX_COL) hi = MAX_COL;
  } else {
    if (hi < at) {
      // без изменений
    } else if (lo >= at + count) {
      lo -= count;
      hi -= count;
    } else {
      const nlo = lo < at ? lo : at;
      const nhi = hi >= at + count ? hi - count : at - 1;
      lo = nlo;
      hi = nhi;
    }
    if (lo > hi || lo < 1 || hi < 1) return null;
    if (hi > MAX_COL) hi = MAX_COL;
  }
  if (lo > hi) return null;
  return {
    from: { ...from, col: lo },
    to: { ...to, col: hi },
    sizeChanged: hi - lo !== oldSize,
  };
}

function rewriteSheetAxis(book, targetName, axis, at, mode, count, tx) {
  const transformRef = axis === 'row' ? transformRowRef : transformColRef;
  const transformRange = axis === 'row' ? transformRowRange : transformColRange;
  for (const sheet of book.sheetList) {
    const entries = [...sheet.cells.entries()];
    for (const [addr, cell] of entries) {
      if (cell.kind !== 'formula') continue;
      let flags = { explicit: false };
      const newAst = mapAst(cell.ast, (node) => {
        const nodeSheet = node.sheet === null ? sheet.name : node.sheet;
        if (nodeSheet !== targetName) return node;
        if (node.type === 'ref') {
          const a = transformRef(node.addr, at, mode, count);
          if (!a) {
            flags.explicit = true;
            return errorNode();
          }
          if (sameAddr(a, node.addr)) return node;
          return { ...node, addr: a };
        }
        const r = transformRange(node.from, node.to, at, mode, count);
        if (!r) {
          flags.explicit = true;
          return errorNode();
        }
        if (r.sizeChanged) flags.explicit = true;
        if (sameAddr(r.from, node.from) && sameAddr(r.to, node.to)) return node;
        return { ...node, from: r.from, to: r.to };
      });
      if (newAst !== cell.ast) {
        const newCell = { ...cell, ast: newAst, input: formatFormula(newAst), origin: cell };
        book.putCell(sheet, addr, newCell);
        if (flags.explicit) tx.rewriteExplicit.add(newCell);
      }
    }
  }
  for (const [name, def] of [...book.nameDefs.entries()]) {
    if (def === '#REF!' || !def) continue;
    if (def.sheet !== targetName) continue;
    if (def.to === null) {
      const a = transformRef(def.from, at, mode, count);
      if (!a) {
        book.nameDefs.set(name, '#REF!');
        tx.explicitChangedNames.add(name);
      } else if (a.row !== def.from.row || a.col !== def.from.col) {
        book.nameDefs.set(name, { ...def, from: { row: a.row, col: a.col } });
      }
    } else {
      const r = transformRange(def.from, def.to, at, mode, count);
      if (!r) {
        book.nameDefs.set(name, '#REF!');
        tx.explicitChangedNames.add(name);
      } else if (r.from.row !== def.from.row || r.from.col !== def.from.col
        || r.to.row !== def.to.row || r.to.col !== def.to.col) {
        book.nameDefs.set(name, {
          sheet: def.sheet,
          from: { row: r.from.row, col: r.from.col },
          to: { row: r.to.row, col: r.to.col },
        });
      }
    }
  }
}

export function rewriteRows(book, targetName, at, mode, count, tx) {
  rewriteSheetAxis(book, targetName, 'row', at, mode, count, tx);
}

export function rewriteCols(book, targetName, atCol, mode, count, tx) {
  rewriteSheetAxis(book, targetName, 'col', atCol, mode, count, tx);
}

export function rewriteRenameSheet(book, fromName, toName, tx) {
  for (const sheet of book.sheetList) {
    for (const [addr, cell] of [...sheet.cells.entries()]) {
      if (cell.kind !== 'formula') continue;
      const newAst = mapAst(cell.ast, (node) => {
        if ((node.type === 'ref' || node.type === 'range') && node.sheet === fromName) {
          return { ...node, sheet: toName };
        }
        return node;
      });
      if (newAst !== cell.ast) {
        const newCell = { ...cell, ast: newAst, input: formatFormula(newAst), origin: cell };
        book.putCell(sheet, addr, newCell);
      }
    }
  }
  for (const [name, def] of [...book.nameDefs.entries()]) {
    if (def === '#REF!' || !def) continue;
    if (def.sheet === fromName) book.nameDefs.set(name, { ...def, sheet: toName });
  }
}

function shiftCopyAddr(addr, dRow, dCol) {
  let row = addr.row;
  let col = addr.col;
  if (!addr.rowAbs) row += dRow;
  if (!addr.colAbs) col += dCol;
  if (row < 1 || row > MAX_ROW || col < 1 || col > MAX_COL) return null;
  return { ...addr, row, col };
}

export function rewriteCopyAst(ast, dRow, dCol) {
  const flags = { explicit: false };
  const newAst = mapAst(ast, (node) => {
    if (node.type === 'ref') {
      const a = shiftCopyAddr(node.addr, dRow, dCol);
      if (!a) {
        flags.explicit = true;
        return errorNode();
      }
      if (a.row === node.addr.row && a.col === node.addr.col) return node;
      return { ...node, addr: a };
    }
    const a = shiftCopyAddr(node.from, dRow, dCol);
    const b = shiftCopyAddr(node.to, dRow, dCol);
    if (!a || !b) {
      flags.explicit = true;
      return errorNode();
    }
    const c = canonicalRange(a, b);
    if (sameAddr(c.from, node.from) && sameAddr(c.to, node.to)) return node;
    return { ...node, from: c.from, to: c.to };
  });
  return { ast: newAst, flags };
}

export function insideRect(addr, r) {
  return addr.row >= r.r1 && addr.row <= r.r2 && addr.col >= r.c1 && addr.col <= r.c2;
}

export function rangeInsideRect(from, to, r) {
  return from.row >= r.r1 && to.row <= r.r2 && from.col >= r.c1 && to.col <= r.c2;
}

function makeSheetField(originalField, targetSheetName, finalOwnerName) {
  if (originalField !== null) return targetSheetName;
  return finalOwnerName === targetSheetName ? null : targetSheetName;
}

export function rewriteMoveAst(ast, opts) {
  const { ownerOldName, ownerNewName, sourceSheetName, toSheetName, src, dest } = opts;
  const flags = { explicit: false };
  const newAst = mapAst(ast, (node) => {
    if (node.type === 'ref') {
      const targetSheet = node.sheet === null ? ownerOldName : node.sheet;
      const a = node.addr;
      if (targetSheet === sourceSheetName && insideRect(a, src)) {
        const newRow = dest.r1 + (a.row - src.r1);
        const newCol = dest.c1 + (a.col - src.c1);
        const sheet = makeSheetField(node.sheet, toSheetName, ownerNewName);
        if (newRow === a.row && newCol === a.col && sheet === node.sheet) return node;
        return { ...node, addr: { ...a, row: newRow, col: newCol }, sheet };
      }
      if (targetSheet === toSheetName && insideRect(a, dest)) {
        flags.explicit = true;
        return errorNode();
      }
      const sheet = makeSheetField(node.sheet, targetSheet, ownerNewName);
      if (sheet === node.sheet) return node;
      return { ...node, sheet };
    }
    const targetSheet = node.sheet === null ? ownerOldName : node.sheet;
    if (targetSheet === sourceSheetName && rangeInsideRect(node.from, node.to, src)) {
      const dRow = dest.r1 - src.r1;
      const dCol = dest.c1 - src.c1;
      const nf = { ...node.from, row: node.from.row + dRow, col: node.from.col + dCol };
      const nt = { ...node.to, row: node.to.row + dRow, col: node.to.col + dCol };
      const c = canonicalRange(nf, nt);
      const sheet = makeSheetField(node.sheet, toSheetName, ownerNewName);
      if (sameAddr(c.from, node.from) && sameAddr(c.to, node.to) && sheet === node.sheet) return node;
      return { ...node, from: c.from, to: c.to, sheet };
    }
    if (targetSheet === toSheetName && rangeInsideRect(node.from, node.to, dest)) {
      flags.explicit = true;
      return errorNode();
    }
    const sheet = makeSheetField(node.sheet, targetSheet, ownerNewName);
    if (sheet === node.sheet) return node;
    return { ...node, sheet };
  });
  return { ast: newAst, flags };
}

export function rewriteMoveNameDef(def, opts) {
  if (def === '#REF!' || !def) return def;
  const { sourceSheetName, toSheetName, src, dest } = opts;
  const from = def.from;
  const to = def.to;
  if (def.sheet === sourceSheetName) {
    if (to === null) {
      if (insideRect(from, src)) {
        return {
          sheet: toSheetName,
          from: { row: dest.r1 + (from.row - src.r1), col: dest.c1 + (from.col - src.c1) },
          to: null,
        };
      }
    } else if (rangeInsideRect(from, to, src)) {
      const dRow = dest.r1 - src.r1;
      const dCol = dest.c1 - src.c1;
      return {
        sheet: toSheetName,
        from: { row: from.row + dRow, col: from.col + dCol },
        to: { row: to.row + dRow, col: to.col + dCol },
      };
    }
  }
  if (def.sheet === toSheetName) {
    if (to === null) {
      if (insideRect(from, dest)) return '#REF!';
    } else if (rangeInsideRect(from, to, dest)) {
      return '#REF!';
    }
  }
  return def;
}


export function transformRowsAst(ast, ownerSheetName, targetName, at, mode, count) {
  return mapAst(ast, (node) => {
    const nodeSheet = node.sheet === null ? ownerSheetName : node.sheet;
    if (nodeSheet !== targetName) return node;
    if (node.type === 'ref') {
      const a = transformRowRef(node.addr, at, mode, count);
      if (!a) return errorNode();
      if (sameAddr(a, node.addr)) return node;
      return { ...node, addr: a };
    }
    const r = transformRowRange(node.from, node.to, at, mode, count);
    if (!r) return errorNode();
    if (sameAddr(r.from, node.from) && sameAddr(r.to, node.to)) return node;
    return { ...node, from: r.from, to: r.to };
  });
}

export function transformColsAst(ast, ownerSheetName, targetName, at, mode, count) {
  return mapAst(ast, (node) => {
    const nodeSheet = node.sheet === null ? ownerSheetName : node.sheet;
    if (nodeSheet !== targetName) return node;
    if (node.type === 'ref') {
      const a = transformColRef(node.addr, at, mode, count);
      if (!a) return errorNode();
      if (sameAddr(a, node.addr)) return node;
      return { ...node, addr: a };
    }
    const r = transformColRange(node.from, node.to, at, mode, count);
    if (!r) return errorNode();
    if (sameAddr(r.from, node.from) && sameAddr(r.to, node.to)) return node;
    return { ...node, from: r.from, to: r.to };
  });
}

export function transformRenameAst(ast, fromName, toName) {
  return mapAst(ast, (node) => {
    if ((node.type === 'ref' || node.type === 'range') && node.sheet === fromName) {
      return { ...node, sheet: toName };
    }
    return node;
  });
}

export function transformRemoveSheetAst(ast, sheetName) {
  return mapAst(ast, (node) => {
    if ((node.type === 'ref' || node.type === 'range') && node.sheet === sheetName) {
      return errorNode();
    }
    return node;
  });
}
