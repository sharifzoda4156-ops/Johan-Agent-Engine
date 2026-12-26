import {
  MAX_COL, MAX_ROW, canonicalRange, cellName, colName, colNumber, compareCells,
  formatCellNoAbs, formatNameRef, formatOpAddress, isIdentifier, isSheetName,
  parseCell, parseOpAddress, quoteSheet,
} from './address.js';
import { formatNumber } from './decimal.js';
import { BookError } from './errors.js';
import { Evaluator } from './evaluator.js';
import { formatFormula, parseFormula, walkAst } from './parser.js';
import {
  astExplicitSheets, astNames, insideRect, mapAst, rangeInsideRect, rewriteCols, rewriteCopyAst,
  rewriteMoveAst, rewriteMoveNameDef, rewriteRenameSheet, rewriteRows, transformColRange,
  transformColRef, transformColsAst, transformRemoveSheetAst, transformRenameAst,
  transformRowRange, transformRowRef, transformRowsAst,
} from './shift.js';
import { readBook, writeV2 } from './storage.js';
import {
  CellError, ERRORS, Fail, compareStrings, isError, parseInput, serializeValue, toText, typeOf, valueEquals,
} from './values.js';

const STRUCTURAL_OPS = new Set([
  'insertRows', 'deleteRows', 'insertCols', 'deleteCols', 'move', 'addSheet', 'renameSheet', 'removeSheet',
]);

function failValidation(msg = 'неверная операция') {
  throw new BookError('VALIDATION', msg);
}

function validateFields(op, required, optional = []) {
  if (!op || typeof op !== 'object' || Array.isArray(op)) failValidation();
  const allowed = new Set(['op', ...required, ...optional]);
  for (const k of Object.keys(op)) {
    if (!allowed.has(k)) failValidation(`лишнее поле ${k}`);
  }
  for (const k of required) {
    if (op[k] === undefined) failValidation(`нет поля ${k}`);
  }
}

function compareCodePoints(a, b) {
  return compareStrings(a, b);
}

function tokEq(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!tokEq(a[i], b[i])) return false;
    return true;
  }
  if (isError(a) || isError(b)) return isError(a) && isError(b) && a.code === b.code;
  if (a === null || b === null) return a === b;
  if (typeof a === 'bigint' || typeof b === 'bigint') return typeof a === 'bigint' && typeof b === 'bigint' && a === b;
  return a === b;
}

function signatureEqual(a, b) {
  return tokEq(a, b);
}

function rectsOverlap(a, b) {
  return a.sheetId === b.sheetId
    && a.r1 <= b.r2 && a.r2 >= b.r1
    && a.c1 <= b.c2 && a.c2 >= b.c1;
}

export class Book {
  constructor(options = {}) {
    const { onEvaluate } = options || {};
    this.sheetList = [{ id: 1, name: 'Sheet1', cells: new Map() }];
    this.nameDefs = new Map();
    this.revNum = 0;
    this.undoStack = [];
    this.redoStack = [];
    this.revisions = [{ ops: [] }];
    this.nextSheetId = 2;
    this.cycleCells = new Set();
    this.cycleDirty = false;
    this.tx = null;
    this.onEvaluate = typeof onEvaluate === 'function' ? onEvaluate : null;
  }

  get rev() {
    return this.revNum;
  }

  getSheetByName(name) {
    return this.sheetList.find((s) => s.name === name) ?? null;
  }

  putCell(sheet, addr, newCell) {
    const tx = this.tx;
    if (tx) {
      const key = `${sheet.id}|${addr}`;
      if (!tx.patch.cellChanges.has(key)) {
        tx.patch.cellChanges.set(key, {
          sheet,
          addr,
          before: sheet.cells.get(addr) ?? null,
          after: null,
        });
      }
    }
    if (newCell === null || newCell === undefined) sheet.cells.delete(addr);
    else sheet.cells.set(addr, newCell);
  }

  // ---- чтение API

  sheets() {
    return this.sheetList.map((s) => s.name);
  }

  names() {
    return [...this.nameDefs.keys()].sort(compareCodePoints).map((name) => {
      const def = this.nameDefs.get(name);
      if (def === '#REF!' || def === null || def === undefined) return { name, ref: '#REF!' };
      return { name, ref: formatNameRef(def.sheet, def.from, def.to) };
    });
  }

  nameRef(name) {
    return this.nameDefs.get(name);
  }

  sheetCells(name) {
    return this.getSheetByName(name)?.cells ?? null;
  }

  #parseAt(at, { range = false } = {}) {
    const { sheet: sheetName, from, to } = parseOpAddress(at, { range });
    const sheet = this.getSheetByName(sheetName);
    if (!sheet) throw new BookError('NO_SHEET', `нет листа ${sheetName}`);
    return { sheet, addr: formatCellNoAbs(from), to };
  }

  get(at) {
    const { sheet, addr } = this.#parseAt(at, { range: false });
    const cell = sheet.cells.get(addr);
    if (!cell) return { input: '', type: 'empty', value: null };
    const type = typeOf(cell.value);
    let value;
    if (type === 'number') value = formatNumber(cell.value);
    else if (type === 'bool') value = cell.value;
    else if (type === 'error') value = cell.value.code;
    else if (type === 'empty') value = null;
    else value = cell.value;
    return { input: cell.input, type, value };
  }

  display(at) {
    const { sheet, addr } = this.#parseAt(at, { range: false });
    const cell = sheet.cells.get(addr);
    return toText(cell ? cell.value : null);
  }

  cells(sheetName) {
    const sheet = this.getSheetByName(sheetName);
    if (!sheet) throw new BookError('NO_SHEET', `нет листа ${sheetName}`);
    const addrs = [...sheet.cells.keys()].sort(compareCells);
    return addrs.map((addr) => {
      const cell = sheet.cells.get(addr);
      const type = typeOf(cell.value);
      let value;
      if (type === 'number') value = formatNumber(cell.value);
      else if (type === 'bool') value = cell.value;
      else if (type === 'error') value = cell.value.code;
      else if (type === 'empty') value = null;
      else value = cell.value;
      return { at: addr, input: cell.input, type, value, text: toText(cell.value) };
    });
  }

  // ---- транзакции и пересчёт

  beginTx() {
    if (this.cycleDirty) {
      const { descriptors, cycleKeys } = this.buildGraphAndCycles();
      const cells = new Set();
      for (const key of cycleKeys) {
        const desc = descriptors.get(key);
        const cell = desc.sheet.cells.get(desc.addr) ?? desc.cell;
        cells.add(cell);
      }
      this.cycleCells = cells;
      this.cycleDirty = false;
    }
    const tx = {
      patch: {
        cellChanges: new Map(),
        metaBefore: this.sheetList.map((s) => ({ sheet: s, name: s.name })),
        namesBefore: new Map(this.nameDefs),
        metaAfter: null,
        namesAfter: null,
      },
      oldSig: new Map(),
      oldCycleCells: new Set(this.cycleCells),
      oldNames: new Map(this.nameDefs),
      oldSheetNames: new Set(this.sheetList.map((s) => s.name)),
      oldSheetNameById: new Map(this.sheetList.map((s) => [s.id, s.name])),
      oldSheetByIdName: new Map(this.sheetList.map((s) => [s.name, s])),
      nextSheetIdBefore: this.nextSheetId,
      preAstByCell: new Map(),
      rewriteExplicit: new Set(),
      explicitChangedNames: new Set(),
      touchedRects: [],
      keepValues: null,
    };
    const sheetByName = new Map(this.sheetList.map((s) => [s.name, s]));
    const sortedCache = new Map();
    const sortedFor = (sheetObj) => {
      let arr = sortedCache.get(sheetObj);
      if (!arr) {
        arr = [];
        for (const addr of sheetObj.cells.keys()) {
          const { row, col } = parseCell(addr);
          arr.push({ addr, row, col });
        }
        arr.sort((a, b) => a.row - b.row || a.col - b.col);
        sortedCache.set(sheetObj, arr);
      }
      return arr;
    };
    for (const sheet of this.sheetList) {
      for (const cell of sheet.cells.values()) {
        if (cell.kind !== 'formula') continue;
        const sig = this.depSignature(cell.ast, sheet, {
          sheetByName,
          names: this.nameDefs,
          sortedFor,
          getValue: (sh, addr) => sh.cells.get(addr)?.value ?? null,
        });
        tx.oldSig.set(cell, sig);
        tx.preAstByCell.set(cell, cell.ast);
        let o = cell.origin;
        while (o) {
          if (!tx.oldSig.has(o)) tx.oldSig.set(o, sig);
          if (!tx.preAstByCell.has(o)) tx.preAstByCell.set(o, cell.ast);
          o = o.origin;
        }
      }
    }
    this.tx = tx;
    return tx;
  }

  finalizePatch(patch) {
    for (const e of patch.cellChanges.values()) {
      e.after = e.sheet.cells.get(e.addr) ?? null;
    }
    patch.metaAfter = this.sheetList.map((s) => ({ sheet: s, name: s.name }));
    patch.namesAfter = new Map(this.nameDefs);
    return patch;
  }

  restoreBefore(patch) {
    this.sheetList = patch.metaBefore.map(({ sheet, name }) => {
      sheet.name = name;
      return sheet;
    });
    this.nameDefs = new Map(patch.namesBefore);
    for (const e of patch.cellChanges.values()) {
      if (e.before) e.sheet.cells.set(e.addr, e.before);
      else e.sheet.cells.delete(e.addr);
    }
  }

  restoreAfter(patch) {
    this.sheetList = patch.metaAfter.map(({ sheet, name }) => {
      sheet.name = name;
      return sheet;
    });
    this.nameDefs = new Map(patch.namesAfter);
    for (const e of patch.cellChanges.values()) {
      if (e.after) e.sheet.cells.set(e.addr, e.after);
      else e.sheet.cells.delete(e.addr);
    }
  }

  resolveSigTarget(sheetNameOrNull, ownerSheet, state) {
    if (sheetNameOrNull === null) return ownerSheet;
    return state.sheetByName.get(sheetNameOrNull) ?? null;
  }

  pushSigRect(sig, sheetObj, sheetLabel, from, to, state) {
    if (!sheetObj) {
      sig.push(['missing', sheetLabel]);
      return;
    }
    const r1 = Math.min(from.row, to.row);
    const r2 = Math.max(from.row, to.row);
    const c1 = Math.min(from.col, to.col);
    const c2 = Math.max(from.col, to.col);
    sig.push(['rect', r2 - r1 + 1, c2 - c1 + 1]);
    for (const e of state.sortedFor(sheetObj)) {
      if (e.row >= r1 && e.row <= r2 && e.col >= c1 && e.col <= c2) {
        sig.push(['v', e.row - r1, e.col - c1, state.getValue(sheetObj, e.addr)]);
      }
    }
  }

  depSignature(ast, ownerSheet, state) {
    const sig = [];
    const visit = (node) => {
      switch (node.type) {
        case 'paren': visit(node.expr); break;
        case 'unary': visit(node.arg); break;
        case 'chain': for (const it of node.items) visit(it.node); break;
        case 'call': for (const a of node.args) visit(a); break;
        case 'ref': {
          const target = this.resolveSigTarget(node.sheet, ownerSheet, state);
          if (!target) sig.push(['missing', node.sheet]);
          else sig.push(['v', state.getValue(target, formatCellNoAbs(node.addr))]);
          break;
        }
        case 'range': {
          const target = this.resolveSigTarget(node.sheet, ownerSheet, state);
          this.pushSigRect(sig, target, node.sheet, node.from, node.to, state);
          break;
        }
        case 'name': {
          const def = state.names.get(node.name);
          if (def === undefined) sig.push(['name-missing', node.name]);
          else if (def === '#REF!' || def === null) sig.push(['ref-error']);
          else {
            const target = state.sheetByName.get(def.sheet) ?? null;
            if (!target) sig.push(['missing', def.sheet]);
            else if (def.to) this.pushSigRect(sig, target, def.sheet, def.from, def.to, state);
            else sig.push(['v', state.getValue(target, formatCellNoAbs(def.from))]);
          }
          break;
        }
        default:
          break;
      }
    };
    visit(ast);
    return sig;
  }

  findOldSig(tx, cell) {
    if (tx.oldSig.has(cell)) return tx.oldSig.get(cell);
    let o = cell.origin;
    while (o) {
      if (tx.oldSig.has(o)) return tx.oldSig.get(o);
      o = o.origin;
    }
    return null;
  }

  usesChangedName(tx, cell) {
    if (tx.explicitChangedNames.size === 0) return false;
    for (const n of astNames(cell.ast)) {
      if (tx.explicitChangedNames.has(n)) return true;
    }
    return false;
  }

  preTxAst(tx, cell) {
    let o = cell;
    while (o) {
      if (tx.preAstByCell.has(o)) return tx.preAstByCell.get(o);
      o = o.origin;
    }
    return cell.ast;
  }

  referencesAppearedSheet(tx, cell, sheetByName) {
    for (const s of astExplicitSheets(cell.ast)) {
      if (tx.oldSheetNames.has(s)) continue;
      const sheet = sheetByName.get(s);
      if (!sheet) continue;
      const oldName = tx.oldSheetNameById.get(sheet.id);
      if (oldName === undefined) return true;
      const oldSheets = astExplicitSheets(this.preTxAst(tx, cell));
      if (!oldSheets.has(oldName)) return true;
    }
    return false;
  }

  wasInOldCycle(tx, cell) {
    if (tx.oldCycleCells.has(cell)) return true;
    let o = cell.origin;
    while (o) {
      if (tx.oldCycleCells.has(o)) return true;
      o = o.origin;
    }
    return false;
  }

  touchesRects(tx, cell, ownerSheet, state) {
    if (tx.touchedRects.length === 0) return false;
    let touched = false;
    const checkRect = (sheetObj, from, to) => {
      if (touched || !sheetObj) return;
      const depRect = {
        sheetId: sheetObj.id,
        r1: Math.min(from.row, to.row),
        r2: Math.max(from.row, to.row),
        c1: Math.min(from.col, to.col),
        c2: Math.max(from.col, to.col),
      };
      for (const r of tx.touchedRects) {
        if (rectsOverlap(depRect, r)) { touched = true; return; }
      }
    };
    walkAst(cell.ast, (node) => {
      if (touched) return;
      if (node.type === 'ref') {
        const target = this.resolveSigTarget(node.sheet, ownerSheet, state);
        checkRect(target, node.addr, node.addr);
      } else if (node.type === 'range') {
        const target = this.resolveSigTarget(node.sheet, ownerSheet, state);
        checkRect(target, node.from, node.to);
      } else if (node.type === 'name') {
        const def = state.names.get(node.name);
        if (def && def !== '#REF!') {
          const target = state.sheetByName.get(def.sheet) ?? null;
          if (def.to) checkRect(target, def.from, def.to);
          else checkRect(target, def.from, def.from);
        }
      }
    });
    return touched;
  }

  buildGraphAndCycles() {
    const sheetByName = new Map(this.sheetList.map((s) => [s.name, s]));
    const descriptors = new Map();
    const entryCache = new Map();
    const entriesOf = (sheet) => {
      let arr = entryCache.get(sheet);
      if (!arr) {
        arr = [];
        for (const addr of sheet.cells.keys()) {
          const { row, col } = parseCell(addr);
          arr.push({ addr, row, col });
        }
        entryCache.set(sheet, arr);
      }
      return arr;
    };
    for (const sheet of this.sheetList) {
      for (const [addr, cell] of sheet.cells.entries()) {
        if (cell.kind !== 'formula') continue;
        const key = `${sheet.id}|${addr}`;
        descriptors.set(key, { key, sheet, addr, cell });
      }
    }
    const deps = new Map();
    for (const key of descriptors.keys()) deps.set(key, new Set());
    const addCellDep = (set, sheetObj, row, col) => {
      const addr = `${colName(col)}${row}`;
      const cell = sheetObj.cells.get(addr);
      if (cell && cell.kind === 'formula') {
        const k = `${sheetObj.id}|${addr}`;
        if (descriptors.has(k)) set.add(k);
      }
    };
    const addRectDeps = (set, sheetObj, from, to) => {
      const r1 = Math.min(from.row, to.row);
      const r2 = Math.max(from.row, to.row);
      const c1 = Math.min(from.col, to.col);
      const c2 = Math.max(from.col, to.col);
      for (const e of entriesOf(sheetObj)) {
        if (e.row >= r1 && e.row <= r2 && e.col >= c1 && e.col <= c2) {
          const cell = sheetObj.cells.get(e.addr);
          if (cell && cell.kind === 'formula') {
            const k = `${sheetObj.id}|${e.addr}`;
            if (descriptors.has(k)) set.add(k);
          }
        }
      }
    };
    for (const desc of descriptors.values()) {
      const set = deps.get(desc.key);
      const ownerSheet = desc.sheet;
      const visit = (node) => {
        switch (node.type) {
          case 'paren': visit(node.expr); break;
          case 'unary': visit(node.arg); break;
          case 'chain': for (const it of node.items) visit(it.node); break;
          case 'call': for (const a of node.args) visit(a); break;
          case 'ref': {
            const target = node.sheet === null ? ownerSheet : sheetByName.get(node.sheet);
            if (target) addCellDep(set, target, node.addr.row, node.addr.col);
            break;
          }
          case 'range': {
            const target = node.sheet === null ? ownerSheet : sheetByName.get(node.sheet);
            if (target) addRectDeps(set, target, node.from, node.to);
            break;
          }
          case 'name': {
            const def = this.nameDefs.get(node.name);
            if (def && def !== '#REF!') {
              const target = sheetByName.get(def.sheet);
              if (target) {
                if (def.to) addRectDeps(set, target, def.from, def.to);
                else addCellDep(set, target, def.from.row, def.from.col);
              }
            }
            break;
          }
          default:
            break;
        }
      };
      visit(desc.cell.ast);
    }
    const keys = [...descriptors.keys()];
    // Косараджу итеративно
    const revAdj = new Map();
    for (const k of keys) revAdj.set(k, []);
    for (const k of keys) {
      for (const d of deps.get(k)) {
        if (revAdj.has(d)) revAdj.get(d).push(k);
      }
    }
    const visited = new Set();
    const order = [];
    for (const start of keys) {
      if (visited.has(start)) continue;
      visited.add(start);
      const stack = [{ k: start, it: deps.get(start).values() }];
      while (stack.length) {
        const frame = stack[stack.length - 1];
        const nxt = frame.it.next();
        if (nxt.done) {
          order.push(frame.k);
          stack.pop();
        } else if (!visited.has(nxt.value)) {
          visited.add(nxt.value);
          stack.push({ k: nxt.value, it: deps.get(nxt.value).values() });
        }
      }
    }
    const comp = new Map();
    const compSize = [];
    const compNodes = [];
    let cid = 0;
    for (let idx = order.length - 1; idx >= 0; idx--) {
      const start = order[idx];
      if (comp.has(start)) continue;
      const stack = [start];
      comp.set(start, cid);
      const nodes = [];
      while (stack.length) {
        const k = stack.pop();
        nodes.push(k);
        for (const nb of revAdj.get(k)) {
          if (!comp.has(nb)) {
            comp.set(nb, cid);
            stack.push(nb);
          }
        }
      }
      compNodes.push(nodes);
      compSize.push(nodes.length);
      cid++;
    }
    const cycleKeys = new Set();
    for (let c = 0; c < compNodes.length; c++) {
      const nodes = compNodes[c];
      let cyclic = nodes.length > 1;
      if (!cyclic) {
        const k = nodes[0];
        if (deps.get(k).has(k)) cyclic = true;
      }
      if (cyclic) for (const k of nodes) cycleKeys.add(k);
    }
    const topoOrder = [];
    const nonCycle = keys.filter((k) => !cycleKeys.has(k));
    const indeg = new Map();
    const dependents = new Map();
    for (const k of nonCycle) {
      indeg.set(k, 0);
      dependents.set(k, []);
    }
    for (const k of nonCycle) {
      for (const d of deps.get(k)) {
        if (!cycleKeys.has(d) && descriptors.has(d)) {
          indeg.set(k, indeg.get(k) + 1);
          dependents.get(d).push(k);
        }
      }
    }
    const queue = nonCycle.filter((k) => indeg.get(k) === 0);
    let qi = 0;
    while (qi < queue.length) {
      const k = queue[qi++];
      topoOrder.push(k);
      for (const dep of dependents.get(k)) {
        indeg.set(dep, indeg.get(dep) - 1);
        if (indeg.get(dep) === 0) queue.push(dep);
      }
    }
    if (topoOrder.length !== nonCycle.length) {
      const seen = new Set(topoOrder);
      for (const k of nonCycle) if (!seen.has(k)) topoOrder.push(k);
    }
    return { descriptors, deps, cycleKeys, topoOrder, sheetByName };
  }

  runRecalc(tx) {
    const { descriptors, cycleKeys, topoOrder, sheetByName } = this.buildGraphAndCycles();
    const cycleNow = new Set();
    for (const key of cycleKeys) {
      const desc = descriptors.get(key);
      let cell = desc.sheet.cells.get(desc.addr) ?? desc.cell;
      if (!isError(cell.value) || cell.value.code !== '#CYCLE!') {
        cell = { ...cell, value: new CellError('#CYCLE!') };
        this.putCell(desc.sheet, desc.addr, cell);
      }
      desc.cell = cell;
      cycleNow.add(cell);
    }
    const sortedCache = new Map();
    const sortedFor = (sheetObj) => {
      let arr = sortedCache.get(sheetObj);
      if (!arr) {
        arr = [];
        for (const addr of sheetObj.cells.keys()) {
          const { row, col } = parseCell(addr);
          arr.push({ addr, row, col });
        }
        arr.sort((a, b) => a.row - b.row || a.col - b.col);
        sortedCache.set(sheetObj, arr);
      }
      return arr;
    };
    const state = {
      sheetByName,
      names: this.nameDefs,
      sortedFor,
      getValue: (sh, addr) => sh.cells.get(addr)?.value ?? null,
    };
    const evaluator = new Evaluator(this);
    for (const key of topoOrder) {
      const desc = descriptors.get(key);
      let cell = desc.sheet.cells.get(desc.addr) ?? desc.cell;
      const oldSig = this.findOldSig(tx, cell);
      let shouldEval = false;
      if (!oldSig) shouldEval = true;
      if (!shouldEval && tx.rewriteExplicit.has(cell)) shouldEval = true;
      if (!shouldEval && cell.origin && tx.rewriteExplicit.has(cell.origin)) shouldEval = true;
      if (!shouldEval) {
        if (this.usesChangedName(tx, cell)) shouldEval = true;
        else if (this.referencesAppearedSheet(tx, cell, sheetByName)) shouldEval = true;
        else if (this.wasInOldCycle(tx, cell) && !cycleKeys.has(key)) shouldEval = true;
        else if (!cycleKeys.has(key) && isError(cell.value) && cell.value.code === '#CYCLE!') shouldEval = true;
        else if (this.touchesRects(tx, cell, desc.sheet, state)) shouldEval = true;
        else {
          const curSig = this.depSignature(cell.ast, desc.sheet, state);
          if (!signatureEqual(oldSig, curSig)) shouldEval = true;
        }
      }
      if (!shouldEval) continue;
      if (this.onEvaluate) this.onEvaluate(desc.sheet.name, desc.addr);
      const val = evaluator.evaluateFormula(cell.ast, desc.sheet);
      if (cell.value !== val) {
        const newCell = { ...cell, value: val };
        this.putCell(desc.sheet, desc.addr, newCell);
        desc.cell = newCell;
      }
    }
    this.cycleCells = cycleNow;
  }

  evaluateAll() {
    const { descriptors, cycleKeys, topoOrder } = this.buildGraphAndCycles();
    const evaluator = new Evaluator(this);
    const cycleNow = new Set();
    for (const key of cycleKeys) {
      const desc = descriptors.get(key);
      const cell = { ...desc.cell, value: new CellError('#CYCLE!') };
      desc.sheet.cells.set(desc.addr, cell);
      cycleNow.add(cell);
    }
    for (const key of topoOrder) {
      const desc = descriptors.get(key);
      const cell = desc.sheet.cells.get(desc.addr);
      if (!cell) continue;
      if (this.onEvaluate) this.onEvaluate(desc.sheet.name, desc.addr);
      const val = evaluator.evaluateFormula(cell.ast, desc.sheet);
      if (cell.value !== val) desc.sheet.cells.set(desc.addr, { ...cell, value: val });
    }
    this.cycleCells = cycleNow;
  }

  // ---- операции

  applyOne(op, tx) {
    if (op.op === 'set') return this.opSet(op, tx);
    if (op.op === 'insertRows' || op.op === 'deleteRows') return this.opRows(op, tx);
    if (op.op === 'insertCols' || op.op === 'deleteCols') return this.opCols(op, tx);
    if (op.op === 'copy') return this.opCopy(op, tx);
    if (op.op === 'move') return this.opMove(op, tx);
    if (op.op === 'addSheet') return this.opAddSheet(op, tx);
    if (op.op === 'renameSheet') return this.opRenameSheet(op, tx);
    if (op.op === 'removeSheet') return this.opRemoveSheet(op, tx);
    if (op.op === 'defineName') return this.opDefineName(op, tx);
    if (op.op === 'removeName') return this.opRemoveName(op, tx);
    throw new BookError('VALIDATION', `неизвестная операция ${op.op}`);
  }

  opSet(op, tx) {
    validateFields(op, ['at', 'input']);
    if (typeof op.at !== 'string') failValidation();
    if (typeof op.input !== 'string') failValidation();
    const { sheet, addr } = this.#parseAt(op.at, { range: false });
    const input = op.input;
    let canonicalInput = input;
    if (input === '') {
      if (sheet.cells.has(addr)) this.putCell(sheet, addr, null);
    } else if (input[0] === '=') {
      const ast = parseFormula(input);
      canonicalInput = formatFormula(ast);
      const old = sheet.cells.get(addr);
      if (!(old && old.kind === 'formula' && old.input === canonicalInput)) {
        const cell = { input: canonicalInput, kind: 'formula', ast, value: null };
        this.putCell(sheet, addr, cell);
      }
    } else {
      const parsed = parseInput(input);
      const old = sheet.cells.get(addr);
      if (!(old && old.kind === parsed.kind && old.input === input && valueEquals(old.value, parsed.value))) {
        const cell = { input, kind: parsed.kind, value: parsed.value };
        this.putCell(sheet, addr, cell);
      }
    }
    return { op: 'set', at: formatOpAddress(sheet.name, parseCell(addr)), input: canonicalInput };
  }

  validateRowColCount(op) {
    if (!Number.isInteger(op.at) || op.at < 1) failValidation('неверный at');
    const count = op.count === undefined ? 1 : op.count;
    if (!Number.isInteger(count) || count < 1) failValidation('неверный count');
    return count;
  }

  opRows(op, tx) {
    validateFields(op, ['sheet', 'at'], ['count']);
    if (typeof op.sheet !== 'string') failValidation();
    const sheet = this.getSheetByName(op.sheet);
    if (!sheet) throw new BookError('NO_SHEET', `нет листа ${op.sheet}`);
    if (op.at > MAX_ROW) failValidation('at за краем листа');
    const count = this.validateRowColCount(op);
    const mode = op.op === 'insertRows' ? 'insert' : 'delete';
    if (mode === 'delete' && op.at + count - 1 > MAX_ROW) failValidation('удаление за краем листа');
    if (mode === 'insert') {
      for (const [addr] of sheet.cells) {
        const { row } = parseCell(addr);
        if (row >= op.at && row + count > MAX_ROW) {
          throw new BookError('LIMIT', 'вставка выталкивает заполненные ячейки');
        }
      }
    }
    // Переписываем формулы и имена по старым адресам
    rewriteRows(this, sheet.name, op.at, mode, count, tx);
    // Переносим ячейки листа
    const oldCells = [...sheet.cells.entries()];
    const newCells = new Map();
    for (const [addr, cell] of oldCells) {
      const { row, col } = parseCell(addr);
      let newRow = row;
      if (mode === 'insert') {
        if (row >= op.at) newRow = row + count;
      } else {
        if (row >= op.at && row < op.at + count) continue;
        if (row >= op.at + count) newRow = row - count;
      }
      const newAddr = `${colName(col)}${newRow}`;
      newCells.set(newAddr, cell);
    }
    for (const addr of [...sheet.cells.keys()]) {
      if (!newCells.has(addr)) this.putCell(sheet, addr, null);
    }
    for (const [addr, cell] of newCells) {
      if (sheet.cells.get(addr) !== cell) this.putCell(sheet, addr, cell);
    }
    return { op: op.op, sheet: sheet.name, at: op.at, count };
  }

  opCols(op, tx) {
    validateFields(op, ['sheet', 'at'], ['count']);
    if (typeof op.sheet !== 'string' || typeof op.at !== 'string') failValidation();
    const sheet = this.getSheetByName(op.sheet);
    if (!sheet) throw new BookError('NO_SHEET', `нет листа ${op.sheet}`);
    const atCol = colNumber(op.at);
    if (atCol === null) failValidation('неверный столбец');
    const count = op.count === undefined ? 1 : op.count;
    if (!Number.isInteger(count) || count < 1) failValidation('неверный count');
    const mode = op.op === 'insertCols' ? 'insert' : 'delete';
    if (mode === 'delete' && atCol + count - 1 > MAX_COL) failValidation('удаление за краем листа');
    const atName = colName(atCol);
    if (mode === 'insert') {
      for (const [addr] of sheet.cells) {
        const { col } = parseCell(addr);
        if (col >= atCol && col + count > MAX_COL) {
          throw new BookError('LIMIT', 'вставка выталкивает заполненные ячейки');
        }
      }
    }
    rewriteCols(this, sheet.name, atCol, mode, count, tx);
    const oldCells = [...sheet.cells.entries()];
    const newCells = new Map();
    for (const [addr, cell] of oldCells) {
      const { row, col } = parseCell(addr);
      let newCol = col;
      if (mode === 'insert') {
        if (col >= atCol) newCol = col + count;
      } else {
        if (col >= atCol && col < atCol + count) continue;
        if (col >= atCol + count) newCol = col - count;
      }
      const newAddr = `${colName(newCol)}${row}`;
      newCells.set(newAddr, cell);
    }
    for (const addr of [...sheet.cells.keys()]) {
      if (!newCells.has(addr)) this.putCell(sheet, addr, null);
    }
    for (const [addr, cell] of newCells) {
      if (sheet.cells.get(addr) !== cell) this.putCell(sheet, addr, cell);
    }
    return { op: op.op, sheet: sheet.name, at: atName, count };
  }

  opCopy(op, tx) {
    validateFields(op, ['from', 'to']);
    if (typeof op.from !== 'string' || typeof op.to !== 'string') failValidation();
    const frm = parseOpAddress(op.from, { range: true });
    const dst = parseOpAddress(op.to, { range: false });
    const fromSheet = this.getSheetByName(frm.sheet);
    if (!fromSheet) throw new BookError('NO_SHEET', `нет листа ${frm.sheet}`);
    const toSheet = this.getSheetByName(dst.sheet);
    if (!toSheet) throw new BookError('NO_SHEET', `нет листа ${dst.sheet}`);
    const srcRect = {
      r1: frm.from.row, c1: frm.from.col,
      r2: frm.to ? frm.to.row : frm.from.row,
      c2: frm.to ? frm.to.col : frm.from.col,
    };
    const rows = srcRect.r2 - srcRect.r1 + 1;
    const cols = srcRect.c2 - srcRect.c1 + 1;
    const destR1 = dst.from.row;
    const destC1 = dst.from.col;
    const destR2 = destR1 + rows - 1;
    const destC2 = destC1 + cols - 1;
    if (destR2 > MAX_ROW || destC2 > MAX_COL) throw new BookError('LIMIT', 'копия не помещается на лист');
    const dRow = destR1 - srcRect.r1;
    const dCol = destC1 - srcRect.c1;
    const snapshot = [];
    for (let dr = 0; dr < rows; dr++) {
      const rowArr = [];
      for (let dc = 0; dc < cols; dc++) {
        const srcAddr = `${colName(srcRect.c1 + dc)}${srcRect.r1 + dr}`;
        rowArr.push(fromSheet.cells.get(srcAddr) ?? null);
      }
      snapshot.push(rowArr);
    }
    const computed = [];
    for (let dr = 0; dr < rows; dr++) {
      const rowArr = [];
      for (let dc = 0; dc < cols; dc++) {
        const srcCell = snapshot[dr][dc];
        if (!srcCell) { rowArr.push(null); continue; }
        if (srcCell.kind === 'formula') {
          const res = rewriteCopyAst(srcCell.ast, dRow, dCol);
          const newCell = {
            input: formatFormula(res.ast),
            kind: 'formula',
            ast: res.ast,
            value: srcCell.value,
          };
          rowArr.push(newCell);
        } else {
          rowArr.push({ input: srcCell.input, kind: srcCell.kind, value: srcCell.value });
        }
      }
      computed.push(rowArr);
    }
    for (let dr = 0; dr < rows; dr++) {
      for (let dc = 0; dc < cols; dc++) {
        const destAddr = `${colName(destC1 + dc)}${destR1 + dr}`;
        const cell = computed[dr][dc];
        if (cell) this.putCell(toSheet, destAddr, cell);
        else if (toSheet.cells.has(destAddr)) this.putCell(toSheet, destAddr, null);
      }
    }
    tx.touchedRects.push({
      sheetId: toSheet.id, r1: destR1, r2: destR2, c1: destC1, c2: destC2,
    });
    return {
      op: 'copy',
      from: formatOpAddress(fromSheet.name, frm.from, frm.to),
      to: formatOpAddress(toSheet.name, dst.from),
    };
  }

  opMove(op, tx) {
    validateFields(op, ['from', 'to']);
    if (typeof op.from !== 'string' || typeof op.to !== 'string') failValidation();
    const frm = parseOpAddress(op.from, { range: true });
    const dst = parseOpAddress(op.to, { range: false });
    const sourceSheet = this.getSheetByName(frm.sheet);
    if (!sourceSheet) throw new BookError('NO_SHEET', `нет листа ${frm.sheet}`);
    const toSheet = this.getSheetByName(dst.sheet);
    if (!toSheet) throw new BookError('NO_SHEET', `нет листа ${dst.sheet}`);
    const src = {
      r1: frm.from.row, c1: frm.from.col,
      r2: frm.to ? frm.to.row : frm.from.row,
      c2: frm.to ? frm.to.col : frm.from.col,
    };
    const rows = src.r2 - src.r1 + 1;
    const cols = src.c2 - src.c1 + 1;
    const dest = {
      r1: dst.from.row, c1: dst.from.col,
      r2: dst.from.row + rows - 1, c2: dst.from.col + cols - 1,
    };
    if (dest.r2 > MAX_ROW || dest.c2 > MAX_COL) throw new BookError('LIMIT', 'перенос не помещается на лист');
    if (sourceSheet === toSheet && src.r1 === dest.r1 && src.r2 === dest.r2
      && src.c1 === dest.c1 && src.c2 === dest.c2) {
      return {
        op: 'move',
        from: formatOpAddress(sourceSheet.name, frm.from, frm.to),
        to: formatOpAddress(toSheet.name, dst.from),
      };
    }
    const opts = {
      sourceSheetName: sourceSheet.name,
      toSheetName: toSheet.name,
      src,
      dest,
    };
    const snapshot = [];
    for (let dr = 0; dr < rows; dr++) {
      const rowArr = [];
      for (let dc = 0; dc < cols; dc++) {
        const srcAddr = `${colName(src.c1 + dc)}${src.r1 + dr}`;
        rowArr.push(sourceSheet.cells.get(srcAddr) ?? null);
      }
      snapshot.push(rowArr);
    }
    const moved = [];
    for (let dr = 0; dr < rows; dr++) {
      const rowArr = [];
      for (let dc = 0; dc < cols; dc++) {
        const srcCell = snapshot[dr][dc];
        if (!srcCell) { rowArr.push(null); continue; }
        if (srcCell.kind === 'formula') {
          const res = rewriteMoveAst(srcCell.ast, {
            ...opts, ownerOldName: sourceSheet.name, ownerNewName: toSheet.name,
          });
          let newCell;
          if (res.ast === srcCell.ast) newCell = srcCell;
          else newCell = { ...srcCell, ast: res.ast, input: formatFormula(res.ast), origin: srcCell };
          if (res.ast !== srcCell.ast || res.flags.explicit) tx.rewriteExplicit.add(newCell);
          rowArr.push(newCell);
        } else {
          rowArr.push(srcCell);
        }
      }
      moved.push(rowArr);
    }
    // Переписываем формулы вне источника.
    for (const sheet of this.sheetList) {
      const entries = [...sheet.cells.entries()];
      for (const [addr, cell] of entries) {
        if (cell.kind !== 'formula') continue;
        if (sheet === sourceSheet) {
          const { row, col } = parseCell(addr);
          if (row >= src.r1 && row <= src.r2 && col >= src.c1 && col <= src.c2) continue;
        }
        const res = rewriteMoveAst(cell.ast, {
          ...opts, ownerOldName: sheet.name, ownerNewName: sheet.name,
        });
        if (res.ast !== cell.ast) {
          const newCell = { ...cell, ast: res.ast, input: formatFormula(res.ast), origin: cell };
          this.putCell(sheet, addr, newCell);
          if (res.flags.explicit || res.ast !== cell.ast) tx.rewriteExplicit.add(newCell);
        }
      }
    }
    // Имена
    for (const [name, def] of [...this.nameDefs.entries()]) {
      const nd = rewriteMoveNameDef(def, opts);
      if (nd !== def) {
        this.nameDefs.set(name, nd);
        if (nd === '#REF!') tx.explicitChangedNames.add(name);
      }
    }
    // Чистим источник
    for (let dr = 0; dr < rows; dr++) {
      for (let dc = 0; dc < cols; dc++) {
        if (!snapshot[dr][dc]) continue;
        const addr = `${colName(src.c1 + dc)}${src.r1 + dr}`;
        if (sourceSheet.cells.has(addr)) this.putCell(sourceSheet, addr, null);
      }
    }
    // Пишем приёмник
    for (let dr = 0; dr < rows; dr++) {
      for (let dc = 0; dc < cols; dc++) {
        const destAddr = `${colName(dest.c1 + dc)}${dest.r1 + dr}`;
        const cell = moved[dr][dc];
        if (cell) this.putCell(toSheet, destAddr, cell);
        else if (toSheet.cells.has(destAddr)) this.putCell(toSheet, destAddr, null);
      }
    }
    tx.touchedRects.push({ sheetId: sourceSheet.id, r1: src.r1, r2: src.r2, c1: src.c1, c2: src.c2 });
    tx.touchedRects.push({ sheetId: toSheet.id, r1: dest.r1, r2: dest.r2, c1: dest.c1, c2: dest.c2 });
    return {
      op: 'move',
      from: formatOpAddress(sourceSheet.name, frm.from, frm.to),
      to: formatOpAddress(toSheet.name, dst.from),
    };
  }

  opAddSheet(op, tx) {
    validateFields(op, ['name'], ['index']);
    if (typeof op.name !== 'string' || !isSheetName(op.name)) failValidation('неверное имя листа');
    if (this.getSheetByName(op.name)) throw new BookError('SHEET_EXISTS', `лист ${op.name} уже есть`);
    let index = this.sheetList.length;
    if (op.index !== undefined) {
      if (!Number.isInteger(op.index) || op.index < 0) failValidation('неверный index');
      if (op.index <= this.sheetList.length) index = op.index;
    }
    const sheet = { id: this.nextSheetId++, name: op.name, cells: new Map() };
    this.sheetList.splice(index, 0, sheet);
    return { op: 'addSheet', name: op.name, index };
  }

  opRenameSheet(op, tx) {
    validateFields(op, ['sheet', 'name']);
    if (typeof op.sheet !== 'string' || typeof op.name !== 'string') failValidation();
    if (!isSheetName(op.name)) failValidation('неверное имя листа');
    const sheet = this.getSheetByName(op.sheet);
    if (!sheet) throw new BookError('NO_SHEET', `нет листа ${op.sheet}`);
    if (this.getSheetByName(op.name)) throw new BookError('SHEET_EXISTS', `лист ${op.name} уже есть`);
    const oldName = sheet.name;
    sheet.name = op.name;
    rewriteRenameSheet(this, oldName, op.name, tx);
    return { op: 'renameSheet', sheet: oldName, name: op.name };
  }

  opRemoveSheet(op, tx) {
    validateFields(op, ['sheet']);
    if (typeof op.sheet !== 'string') failValidation();
    const sheet = this.getSheetByName(op.sheet);
    if (!sheet) throw new BookError('NO_SHEET', `нет листа ${op.sheet}`);
    if (this.sheetList.length === 1) throw new BookError('LAST_SHEET', 'нельзя удалить единственный лист');
    const oldName = sheet.name;
    for (const other of this.sheetList) {
      if (other === sheet) continue;
      for (const [addr, cell] of [...other.cells.entries()]) {
        if (cell.kind !== 'formula') continue;
        let flag = { explicit: false };
        const newAst = mapAst(cell.ast, (node) => {
          if (node.type !== 'ref' && node.type !== 'range') return node;
          if (node.sheet === oldName) {
            flag.explicit = true;
            return { type: 'error', code: '#REF!' };
          }
          return node;
        });
        if (newAst !== cell.ast) {
          const newCell = { ...cell, ast: newAst, input: formatFormula(newAst), origin: cell };
          this.putCell(other, addr, newCell);
          if (flag.explicit) tx.rewriteExplicit.add(newCell);
        }
      }
    }
    for (const [name, def] of [...this.nameDefs.entries()]) {
      if (def === '#REF!' || !def) continue;
      if (def.sheet === oldName) {
        this.nameDefs.set(name, '#REF!');
        tx.explicitChangedNames.add(name);
      }
    }
    const idx = this.sheetList.indexOf(sheet);
    this.sheetList.splice(idx, 1);
    return { op: 'removeSheet', sheet: oldName };
  }

  opDefineName(op, tx) {
    validateFields(op, ['name', 'ref']);
    if (typeof op.name !== 'string' || !isIdentifier(op.name)) failValidation('неверное имя');
    const up = op.name.toUpperCase();
    if (up === 'TRUE' || up === 'FALSE') failValidation('неверное имя');
    if (typeof op.ref !== 'string') failValidation();
    const { sheet: sheetName, from, to } = parseOpAddress(op.ref, { range: true });
    if (!this.getSheetByName(sheetName)) throw new BookError('NO_SHEET', `нет листа ${sheetName}`);
    const def = { sheet: sheetName, from: { row: from.row, col: from.col }, to: to ? { row: to.row, col: to.col } : null };
    const oldDef = this.nameDefs.get(op.name);
    this.nameDefs.set(op.name, def);
    let same = false;
    if (oldDef && oldDef !== '#REF!') {
      same = oldDef.sheet === def.sheet
        && oldDef.from.row === def.from.row && oldDef.from.col === def.from.col
        && ((oldDef.to === null && def.to === null)
          || (oldDef.to && def.to && oldDef.to.row === def.to.row && oldDef.to.col === def.to.col));
    }
    if (!same) tx.explicitChangedNames.add(op.name);
    return { op: 'defineName', name: op.name, ref: formatOpAddress(sheetName, from, to) };
  }

  opRemoveName(op, tx) {
    validateFields(op, ['name']);
    if (typeof op.name !== 'string' || !isIdentifier(op.name)) failValidation('неверное имя');
    const upper = op.name.toUpperCase();
    if (upper === 'TRUE' || upper === 'FALSE') failValidation('неверное имя');
    if (!this.nameDefs.has(op.name)) throw new BookError('NO_NAME', `нет имени ${op.name}`);
    this.nameDefs.delete(op.name);
    tx.explicitChangedNames.add(op.name);
    return { op: 'removeName', name: op.name };
  }

  // ---- трансформация устаревших операций

  expandedHistory(base) {
    const history = [];
    for (let r = base + 1; r <= this.revNum; r++) {
      const rev = this.revisions[r];
      if (!rev) continue;
      for (const op of rev.ops) {
        if (op.op === 'move') {
          const f = parseOpAddress(op.from, { range: true });
          const t = parseOpAddress(op.to, { range: false });
          const rows = f.to ? f.to.row - f.from.row + 1 : 1;
          const cols = f.to ? f.to.col - f.from.col + 1 : 1;
          const src = { r1: f.from.row, r2: f.from.row + rows - 1, c1: f.from.col, c2: f.from.col + cols - 1 };
          const dest = { r1: t.from.row, r2: t.from.row + rows - 1, c1: t.from.col, c2: t.from.col + cols - 1 };
          history.push({ ...op, sourceSheetName: f.sheet, toSheetName: t.sheet, src, dest });
        } else {
          history.push(op);
        }
      }
    }
    return history;
  }

  transformAddrState(state, history) {
    let { sheet, from, to } = state;
    for (const hop of history) {
      if (hop.op === 'insertRows' || hop.op === 'deleteRows') {
        if (sheet !== hop.sheet) continue;
        const mode = hop.op === 'insertRows' ? 'insert' : 'delete';
        const count = hop.count ?? 1;
        if (to === null) {
          const r = transformRowRef({ row: from.row, col: from.col, rowAbs: false, colAbs: false }, hop.at, mode, count);
          if (!r) return null;
          from = { row: r.row, col: from.col };
        } else {
          const r = transformRowRange(from, to, hop.at, mode, count);
          if (!r) return null;
          from = { row: r.from.row, col: from.col };
          to = { row: r.to.row, col: to.col };
        }
      } else if (hop.op === 'insertCols' || hop.op === 'deleteCols') {
        if (sheet !== hop.sheet) continue;
        const mode = hop.op === 'insertCols' ? 'insert' : 'delete';
        const atCol = colNumber(hop.at);
        const count = hop.count ?? 1;
        if (to === null) {
          const r = transformColRef({ row: from.row, col: from.col, rowAbs: false, colAbs: false }, atCol, mode, count);
          if (!r) return null;
          from = { row: from.row, col: r.col };
        } else {
          const r = transformColRange(from, to, atCol, mode, count);
          if (!r) return null;
          from = { row: from.row, col: r.from.col };
          to = { row: to.row, col: r.to.col };
        }
      } else if (hop.op === 'renameSheet') {
        if (sheet === hop.sheet) sheet = hop.name;
      } else if (hop.op === 'removeSheet') {
        if (sheet === hop.sheet) return null;
      } else if (hop.op === 'move') {
        if (to === null) {
          if (sheet === hop.sourceSheetName && insideRect(from, hop.src)) {
            from = {
              row: hop.dest.r1 + (from.row - hop.src.r1),
              col: hop.dest.c1 + (from.col - hop.src.c1),
            };
            sheet = hop.toSheetName;
          } else if (sheet === hop.toSheetName && insideRect(from, hop.dest)) {
            return null;
          }
        } else {
          if (sheet === hop.sourceSheetName && rangeInsideRect(from, to, hop.src)) {
            const dRow = hop.dest.r1 - hop.src.r1;
            const dCol = hop.dest.c1 - hop.src.c1;
            from = { row: from.row + dRow, col: from.col + dCol };
            to = { row: to.row + dRow, col: to.col + dCol };
            sheet = hop.toSheetName;
          } else if (sheet === hop.toSheetName && rangeInsideRect(from, to, hop.dest)) {
            return null;
          }
        }
      }
    }
    return { sheet, from, to };
  }

  transformSheetField(sheet, history) {
    let current = sheet;
    for (const hop of history) {
      if (hop.op === 'renameSheet') {
        if (current === hop.sheet) current = hop.name;
      } else if (hop.op === 'removeSheet') {
        if (current === hop.sheet) return null;
      }
    }
    return current;
  }

  transformSetOp(raw, history) {
    if (typeof raw.at !== 'string' || typeof raw.input !== 'string') return { ...raw };
    const at = parseOpAddress(raw.at, { range: false });
    const owner = { sheet: at.sheet, row: at.from.row, col: at.from.col };
    let ast = raw.input[0] === '=' ? parseFormula(raw.input) : null;
    let conflict = false;
    for (const hop of history) {
      if (hop.op === 'insertRows' || hop.op === 'deleteRows') {
        const mode = hop.op === 'insertRows' ? 'insert' : 'delete';
        const count = hop.count ?? 1;
        if (ast) ast = transformRowsAst(ast, owner.sheet, hop.sheet, hop.at, mode, count);
        if (owner.sheet === hop.sheet) {
          const r = transformRowRef({ row: owner.row, col: owner.col, rowAbs: false, colAbs: false }, hop.at, mode, count);
          if (!r) { conflict = true; break; }
          owner.row = r.row;
        }
      } else if (hop.op === 'insertCols' || hop.op === 'deleteCols') {
        const mode = hop.op === 'insertCols' ? 'insert' : 'delete';
        const atCol = colNumber(hop.at);
        const count = hop.count ?? 1;
        if (ast) ast = transformColsAst(ast, owner.sheet, hop.sheet, atCol, mode, count);
        if (owner.sheet === hop.sheet) {
          const r = transformColRef({ row: owner.row, col: owner.col, rowAbs: false, colAbs: false }, atCol, mode, count);
          if (!r) { conflict = true; break; }
          owner.col = r.col;
        }
      } else if (hop.op === 'renameSheet') {
        if (ast) ast = transformRenameAst(ast, hop.sheet, hop.name);
        if (owner.sheet === hop.sheet) owner.sheet = hop.name;
      } else if (hop.op === 'removeSheet') {
        if (owner.sheet === hop.sheet) { conflict = true; break; }
        if (ast) ast = transformRemoveSheetAst(ast, hop.sheet);
      } else if (hop.op === 'move') {
        const oldSheet = owner.sheet;
        let newSheet = oldSheet;
        let newRow = owner.row;
        let newCol = owner.col;
        if (oldSheet === hop.sourceSheetName && insideRect({ row: owner.row, col: owner.col }, hop.src)) {
          newSheet = hop.toSheetName;
          newRow = hop.dest.r1 + (owner.row - hop.src.r1);
          newCol = hop.dest.c1 + (owner.col - hop.src.c1);
        } else if (oldSheet === hop.toSheetName && insideRect({ row: owner.row, col: owner.col }, hop.dest)) {
          conflict = true;
          break;
        }
        if (ast) {
          ast = rewriteMoveAst(ast, {
            ownerOldName: oldSheet,
            ownerNewName: newSheet,
            sourceSheetName: hop.sourceSheetName,
            toSheetName: hop.toSheetName,
            src: hop.src,
            dest: hop.dest,
          }).ast;
        }
        owner.sheet = newSheet;
        owner.row = newRow;
        owner.col = newCol;
      }
    }
    if (conflict) throw new BookError('CONFLICT', 'адрес операции пропал при перестройке');
    const res = { ...raw };
    res.at = formatOpAddress(owner.sheet, { row: owner.row, col: owner.col });
    if (ast) res.input = formatFormula(ast);
    return res;
  }

  transformOne(raw, history) {
    const kind = raw.op;
    if (kind === 'set') return this.transformSetOp(raw, history);
    if (kind === 'defineName') {
      if (typeof raw.ref !== 'string') return { ...raw };
      const ref = parseOpAddress(raw.ref, { range: true });
      const st = this.transformAddrState({
        sheet: ref.sheet,
        from: { row: ref.from.row, col: ref.from.col },
        to: ref.to ? { row: ref.to.row, col: ref.to.col } : null,
      }, history);
      if (!st) throw new BookError('CONFLICT', 'ссылка имени пропала при перестройке');
      const res = { ...raw };
      res.ref = formatOpAddress(st.sheet, st.from, st.to);
      return res;
    }
    if (kind === 'copy' || kind === 'move') {
      if (typeof raw.from !== 'string' || typeof raw.to !== 'string') return { ...raw };
      const f = parseOpAddress(raw.from, { range: true });
      const t = parseOpAddress(raw.to, { range: false });
      const fst = this.transformAddrState({
        sheet: f.sheet,
        from: { row: f.from.row, col: f.from.col },
        to: f.to ? { row: f.to.row, col: f.to.col } : null,
      }, history);
      const tst = this.transformAddrState({
        sheet: t.sheet,
        from: { row: t.from.row, col: t.from.col },
        to: null,
      }, history);
      if (!fst || !tst) throw new BookError('CONFLICT', 'адрес операции пропал при перестройке');
      const res = { ...raw };
      res.from = formatOpAddress(fst.sheet, fst.from, fst.to);
      res.to = formatOpAddress(tst.sheet, tst.from);
      return res;
    }
    if (kind === 'insertRows' || kind === 'deleteRows') {
      if (typeof raw.sheet !== 'string' || !Number.isInteger(raw.at) || raw.at < 1 || raw.at > MAX_ROW) return { ...raw };
      let count = raw.count === undefined ? 1 : raw.count;
      if (!Number.isInteger(count) || count < 1) return { ...raw };
      if (kind === 'deleteRows' && raw.at + count - 1 > MAX_ROW) return { ...raw };
      let sheet = raw.sheet;
      let at = raw.at;
      let conflict = false;
      for (const hop of history) {
        if (hop.op === 'renameSheet') {
          if (sheet === hop.sheet) sheet = hop.name;
        } else if (hop.op === 'removeSheet') {
          if (sheet === hop.sheet) { conflict = true; break; }
        } else if ((hop.op === 'insertRows' || hop.op === 'deleteRows') && hop.sheet === sheet) {
          const mode = hop.op === 'insertRows' ? 'insert' : 'delete';
          const hCount = hop.count ?? 1;
          if (kind === 'insertRows') {
            const r = transformRowRef({ row: at, col: 1, rowAbs: false, colAbs: false }, hop.at, mode, hCount);
            if (!r) { conflict = true; break; }
            at = r.row;
          } else {
            const r = transformRowRange(
              { row: at, col: 1 }, { row: at + count - 1, col: 1 }, hop.at, mode, hCount,
            );
            if (!r) { conflict = true; break; }
            at = r.from.row;
            count = r.to.row - r.from.row + 1;
          }
        }
      }
      if (conflict) throw new BookError('CONFLICT', 'строка операции пропала при перестройке');
      const res = { ...raw };
      res.sheet = sheet;
      res.at = at;
      res.count = count;
      return res;
    }
    if (kind === 'insertCols' || kind === 'deleteCols') {
      if (typeof raw.sheet !== 'string' || typeof raw.at !== 'string') return { ...raw };
      const atCol0 = colNumber(raw.at);
      if (atCol0 === null) return { ...raw };
      let count = raw.count === undefined ? 1 : raw.count;
      if (!Number.isInteger(count) || count < 1) return { ...raw };
      if (kind === 'deleteCols' && atCol0 + count - 1 > MAX_COL) return { ...raw };
      let sheet = raw.sheet;
      let atCol = atCol0;
      let conflict = false;
      for (const hop of history) {
        if (hop.op === 'renameSheet') {
          if (sheet === hop.sheet) sheet = hop.name;
        } else if (hop.op === 'removeSheet') {
          if (sheet === hop.sheet) { conflict = true; break; }
        } else if ((hop.op === 'insertCols' || hop.op === 'deleteCols') && hop.sheet === sheet) {
          const mode = hop.op === 'insertCols' ? 'insert' : 'delete';
          const atH = colNumber(hop.at);
          const hCount = hop.count ?? 1;
          if (kind === 'insertCols') {
            const r = transformColRef({ row: 1, col: atCol, rowAbs: false, colAbs: false }, atH, mode, hCount);
            if (!r) { conflict = true; break; }
            atCol = r.col;
          } else {
            const r = transformColRange(
              { row: 1, col: atCol }, { row: 1, col: atCol + count - 1 }, atH, mode, hCount,
            );
            if (!r) { conflict = true; break; }
            atCol = r.from.col;
            count = r.to.col - r.from.col + 1;
          }
        }
      }
      if (conflict || atCol < 1 || atCol > MAX_COL) {
        throw new BookError('CONFLICT', 'столбец операции пропал при перестройке');
      }
      const res = { ...raw };
      res.sheet = sheet;
      res.at = colName(atCol);
      res.count = count;
      return res;
    }
    if (kind === 'renameSheet' || kind === 'removeSheet') {
      if (typeof raw.sheet !== 'string') return { ...raw };
      const sheet = this.transformSheetField(raw.sheet, history);
      if (sheet === null) throw new BookError('CONFLICT', 'лист операции пропал при перестройке');
      const res = { ...raw };
      res.sheet = sheet;
      return res;
    }
    return { ...raw };
  }

  transformStale(rawOps, base) {
    const history = this.expandedHistory(base);
    return rawOps.map((raw) => this.transformOne(raw, history));
  }

  // ---- публичный apply / undo / redo

  apply(opOrOps, options = {}) {
    let base = this.revNum;
    if (options && typeof options === 'object' && 'base' in options) {
      base = options.base;
    }
    if (!Number.isInteger(base) || base < 0 || base > this.revNum) {
      throw new BookError('BAD_BASE', 'неверный base');
    }
    const rawOps = Array.isArray(opOrOps) ? opOrOps : [opOrOps];
    if (rawOps.length === 0) failValidation('пустая пачка');
    for (const op of rawOps) {
      if (!op || typeof op !== 'object' || Array.isArray(op) || typeof op.op !== 'string') failValidation();
    }
    let opsToApply = rawOps;
    if (base < this.revNum) {
      if (rawOps.length > 1 && rawOps.some((o) => STRUCTURAL_OPS.has(o.op))) {
        throw new BookError('STALE_BASE', 'пачка с устаревшей ревизии');
      }
      opsToApply = this.transformStale(rawOps, base);
    }
    const tx = this.beginTx();
    const applied = [];
    try {
      for (const op of opsToApply) applied.push(this.applyOne(op, tx));
      this.runRecalc(tx);
      const patch = this.finalizePatch(tx.patch);
      const effectOps = applied.slice();
      this.undoStack.push({ patch, effectOps, touchedRects: tx.touchedRects.map((r) => ({ ...r })) });
      this.redoStack = [];
      this.revNum += 1;
      this.revisions.push({ ops: effectOps.filter((o) => STRUCTURAL_OPS.has(o.op)) });
      this.tx = null;
      return { rev: this.revNum, ops: applied.map((o) => ({ ...o })) };
    } catch (e) {
      this.restoreBefore(tx.patch);
      this.nextSheetId = tx.nextSheetIdBefore;
      this.tx = null;
      throw e;
    }
  }

  undo() {
    if (this.undoStack.length === 0) throw new BookError('NOTHING_TO_UNDO', 'нечего отменять');
    const entry = this.undoStack.pop();
    const tx = this.beginTx();
    this.restoreBefore(entry.patch);
    if (entry.touchedRects) tx.touchedRects.push(...entry.touchedRects.map((r) => ({ ...r })));
    this.runRecalc(tx);
    this.tx = null;
    this.redoStack.push(entry);
    this.revNum += 1;
    this.revisions.push({ ops: this.inverseEffectOps(entry.effectOps) });
    return { rev: this.revNum };
  }

  redo() {
    if (this.redoStack.length === 0) throw new BookError('NOTHING_TO_REDO', 'нечего повторять');
    const entry = this.redoStack.pop();
    const tx = this.beginTx();
    this.restoreAfter(entry.patch);
    if (entry.touchedRects) tx.touchedRects.push(...entry.touchedRects.map((r) => ({ ...r })));
    this.runRecalc(tx);
    this.tx = null;
    this.undoStack.push(entry);
    this.revNum += 1;
    this.revisions.push({ ops: entry.effectOps.filter((o) => STRUCTURAL_OPS.has(o.op)) });
    return { rev: this.revNum };
  }

  inverseEffectOps(ops) {
    const out = [];
    for (let i = ops.length - 1; i >= 0; i--) {
      const op = ops[i];
      if (op.op === 'insertRows') out.push({ op: 'deleteRows', sheet: op.sheet, at: op.at, count: op.count });
      else if (op.op === 'deleteRows') out.push({ op: 'insertRows', sheet: op.sheet, at: op.at, count: op.count });
      else if (op.op === 'insertCols') out.push({ op: 'deleteCols', sheet: op.sheet, at: op.at, count: op.count });
      else if (op.op === 'deleteCols') out.push({ op: 'insertCols', sheet: op.sheet, at: op.at, count: op.count });
      else if (op.op === 'renameSheet') out.push({ op: 'renameSheet', sheet: op.name, name: op.sheet });
      else if (op.op === 'addSheet') out.push({ op: 'removeSheet', sheet: op.name });
      else if (op.op === 'move') {
        const f = parseOpAddress(op.from, { range: true });
        const t = parseOpAddress(op.to, { range: false });
        const rows = f.to ? f.to.row - f.from.row + 1 : 1;
        const cols = f.to ? f.to.col - f.from.col + 1 : 1;
        const destFrom = { row: t.from.row, col: t.from.col };
        const destTo = f.to ? { row: t.from.row + rows - 1, col: t.from.col + cols - 1 } : null;
        out.push({
          op: 'move',
          from: formatOpAddress(t.sheet, destFrom, destTo),
          to: formatOpAddress(f.sheet, { row: f.from.row, col: f.from.col }),
        });
      }
    }
    return out;
  }

  save(file) {
    writeV2(file, this);
  }
}

export function createBook(options) {
  return new Book(options);
}

export function openBook(file, options = {}) {
  const book = new Book(options);
  const version = readBook(file, book);
  if (version === 1) book.evaluateAll();
  return book;
}
