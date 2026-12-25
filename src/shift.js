// Перестройка ссылок в формулах и именах.
import { MAX_COL, MAX_ROW, canonicalRange, colName, colNumber } from './address.js';
import { formatFormula, parseFormula, walkAst } from './parser.js';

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

function errorNode() {
  return { type: 'error', code: '#REF!' };
}

function makeRefOrRange(sheet, from, to, wasRange) {
  if (!wasRange) return { type: 'ref', sheet, addr: from };
  const c = canonicalRange(from, to);
  return { type: 'range', sheet, from: c.from, to: c.to };
}

function transformRowsAddr(from, to, isRange, at, mode, count) {
  // mode 'insert' | 'delete'
  if (!isRange) {
    let r = from.row;
    if (mode === 'insert') {
      if (r >= at) r += count;
      if (r > MAX_ROW) return { error: true };
    } else {
      if (r >= at && r < at + count) return { error: true };
      if (r >= at + count) r -= count;
      if (r < 1) return { error: true };
    }
    return { addr: { ...from, row: r }, sizeChanged: false };
  }
  let lo = Math.min(from.row, to.row);
  let hi = Math.max(from.row, to.row);
  const oldSize = hi - lo;
  if (mode === 'insert') {
    if (at <= lo) {
      lo += count;
      hi += count;
    } else if (at <= hi) {
      hi += count;
    }
    if (lo > MAX_ROW) return { error: true };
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
    if (lo > hi || lo < 1 || hi < 1) return { error: true };
    if (hi > MAX_ROW) hi = MAX_ROW;
  }
  if (lo > hi) return { error: true };
  const sizeChanged = hi - lo !== oldSize;
  // Сохраняем строковые $ у соответствующих углов.
  const targetFrom = from.row <= to.row ? from : to;
  const targetTo = from.row <= to.row ? to : from;
  const newFrom = { ...targetFrom, row: lo };
  const newTo = { ...targetTo, row: hi };
  return { addrFrom: newFrom, addrTo: newTo, sizeChanged };
}

/** Переписывает формулы и имена при вставке/удалении строк листа target. */
export function rewriteRows(book, targetName, at, mode, count, tx) {
  for (const sheet of book.sheets) {
    const entries = [...sheet.cells.entries()];
    for (const [addr, cell] of entries) {
      if (cell.kind !== 'formula') continue;
      let flags = { explicit: false };
      const newAst = mapAst(cell.ast, (node) => {
        const nodeSheet = node.sheet === null ? sheet.name : node.sheet;
        if (nodeSheet !== targetName) return node;
        if (node.type === 'ref') {
          const r = transformRowsAddr(node.addr, null, false, at, mode, count);
          if (r.error) {
            flags.explicit = true;
            return errorNode();
          }
          if (r.addr.row === node.addr.row) return node;
          return { type: 'ref', sheet: node.sheet, addr: r.addr };
        }
        const r = transformRowsAddr(node.from, node.to, true, at, mode, count);
        if (r.error) {
          flags.explicit = true;
          return errorNode();
        }
        if (r.sizeChanged) flags.explicit = true;
        if (r.addrFrom.row === node.from.row && r.addrTo.row === node.to.row && r.addrFrom.col === node.from.col && r.addrTo.col === node.to.col) {
          return node;
        }
        return { type: 'range', sheet: node.sheet, from: r.addrFrom, to: r.addrTo };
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
      const r = transformRowsAddr(def.from, null, false, at, mode, count);
      if (r.error) book.nameDefs.set(name, '#REF!');
      else if (r.addr.row !== def.from.row) book.nameDefs.set(name, { ...def, from: r.addr });
    } else {
      const r = transformRowsAddr(def.from, def.to, true, at, mode, count);
      if (r.error) book.nameDefs.set(name, '#REF!');
      else if (r.addrFrom.row !== def.from.row || r.addrTo.row !== def.to.row) {
        const c = canonicalRange({ ...def.from, row: r.addrFrom.row }, { ...def.to, row: r.addrTo.row });
        book.nameDefs.set(name, { sheet: def.sheet, from: { row: c.from.row, col: c.from.col }, to: { row: c.to.row, col: c.to.col } });
      }
    }
  }
}

export function rewriteRenameSheet(book, fromName, toName, tx) {
  for (const sheet of book.sheets) {
    for (const [addr, cell] of [...sheet.cells.entries()]) {
      if (cell.kind !== 'formula') continue;
      let flags = { explicit: false };
      const newAst = mapAst(cell.ast, (node) => {
        if ((node.type === 'ref' || node.type === 'range') && node.sheet === fromName) {
          return { ...node, sheet: toName };
        }
        return node;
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
    if (def.sheet === fromName) book.nameDefs.set(name, { ...def, sheet: toName });
  }
}
