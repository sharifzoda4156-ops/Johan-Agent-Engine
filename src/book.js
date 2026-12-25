import {
  MAX_COL, MAX_ROW, canonicalRange, cellName, colName, colNumber, compareCells,
  formatCellNoAbs, formatNameRef, formatOpAddress, isIdentifier, isSheetName,
  parseCell, parseOpAddress, quoteSheet,
} from './address.js';
import { formatNumber } from './decimal.js';
import { BookError } from './errors.js';
import { Evaluator } from './evaluator.js';
import { formatFormula, parseFormula, walkAst } from './parser.js';
import { astExplicitSheets, astNames, mapAst, rewriteRenameSheet, rewriteRows } from './shift.js';
import { readV1, writeV1 } from './storage.js';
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
  constructor({ onEvaluate } = {}) {
    this.sheets = [{ id: 1, name: 'Sheet1', cells: new Map() }];
    this.nameDefs = new Map();
    this.revNum = 0;
    this.undoStack = [];
    this.redoStack = [];
    this.revisions = [{ ops: [] }];
    this.nextSheetId = 2;
    this.cycleCells = new Set();
    this.tx = null;
    this.onEvaluate = typeof onEvaluate === 'function' ? onEvaluate : null;
  }

  get rev() {
    return this.revNum;
  }

  getSheetByName(name) {
    return this.sheets.find((s) => s.name === name) ?? null;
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

  sheets_() {
    return this.sheets.map((s) => s.name);
  }

  sheets() {
    return this.sheets.map((s) => s.name);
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
    const tx = {
      patch: {
        cellChanges: new Map(),
        metaBefore: this.sheets.map((s) => ({ sheet: s, name: s.name })),
        namesBefore: new Map(this.nameDefs),
        metaAfter: null,
        namesAfter: null,
      },
      oldSig: new Map(),
      oldCycleCells: new Set(this.cycleCells),
      oldNames: new Map(this.nameDefs),
      oldSheetNames: new Set(this.sheets.map((s) => s.name)),
      oldSheetByIdName: new Map(this.sheets.map((s) => [s.name, s])),
      rewriteExplicit: new Set(),
      explicitChangedNames: new Set(),
      touchedRects: [],
      keepValues: null,
    };
    const sheetByName = new Map(this.sheets.map((s) => [s.name, s]));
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
    for (const sheet of this.sheets) {
      for (const cell of sheet.cells.values()) {
        if (cell.kind !== 'formula') continue;
        const sig = this.depSignature(cell.ast, sheet, {
          sheetByName,
          names: this.nameDefs,
          sortedFor,
          getValue: (sh, addr) => sh.cells.get(addr)?.value ?? null,
        });
        tx.oldSig.set(cell, sig);
        let o = cell.origin;
        while (o) {
          if (!tx.oldSig.has(o)) tx.oldSig.set(o, sig);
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
    patch.metaAfter = this.sheets.map((s) => ({ sheet: s, name: s.name }));
    patch.namesAfter = new Map(this.nameDefs);
    return patch;
  }

  restoreBefore(patch) {
    this.sheets = patch.metaBefore.map(({ sheet, name }) => {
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
    this.sheets = patch.metaAfter.map(({ sheet, name }) => {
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

  referencesAppearedSheet(tx, cell, sheetByName) {
    for (const s of astExplicitSheets(cell.ast)) {
      if (!tx.oldSheetNames.has(s) && sheetByName.has(s)) return true;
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
    const sheetByName = new Map(this.sheets.map((s) => [s.name, s]));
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
    for (const sheet of this.sheets) {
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
    if (op.op === 'addSheet') return this.opAddSheet(op, tx);
    if (op.op === 'renameSheet') return this.opRenameSheet(op, tx);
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

  opAddSheet(op, tx) {
    validateFields(op, ['name'], ['index']);
    if (typeof op.name !== 'string' || !isSheetName(op.name)) failValidation('неверное имя листа');
    if (this.getSheetByName(op.name)) throw new BookError('SHEET_EXISTS', `лист ${op.name} уже есть`);
    let index = this.sheets.length;
    if (op.index !== undefined) {
      if (!Number.isInteger(op.index) || op.index < 0) failValidation('неверный index');
      if (op.index <= this.sheets.length) index = op.index;
    }
    const sheet = { id: this.nextSheetId++, name: op.name, cells: new Map() };
    this.sheets.splice(index, 0, sheet);
    return { op: 'addSheet', name: op.name, index };
  }

  opRenameSheet(op, tx) {
    validateFields(op, ['sheet', 'name']);
    if (typeof op.sheet !== 'string' || typeof op.name !== 'string') failValidation();
    if (!isSheetName(op.name)) failValidation('неверное имя листа');
    const sheet = this.getSheetByName(op.sheet);
    if (!sheet) throw new BookError('NO_SHEET', `нет листа ${op.sheet}`);
    if (sheet.name === op.name) failValidation('лист уже так называется');
    if (this.getSheetByName(op.name)) throw new BookError('SHEET_EXISTS', `лист ${op.name} уже есть`);
    const oldName = sheet.name;
    sheet.name = op.name;
    rewriteRenameSheet(this, oldName, op.name, tx);
    return { op: 'renameSheet', sheet: oldName, name: op.name };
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
    this.nameDefs.set(op.name, def);
    tx.explicitChangedNames.add(op.name);
    return { op: 'defineName', name: op.name, ref: formatOpAddress(sheetName, from, to) };
  }

  opRemoveName(op, tx) {
    validateFields(op, ['name']);
    if (typeof op.name !== 'string') failValidation();
    if (!this.nameDefs.has(op.name)) throw new BookError('NO_NAME', `нет имени ${op.name}`);
    this.nameDefs.delete(op.name);
    tx.explicitChangedNames.add(op.name);
    return { op: 'removeName', name: op.name };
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
    if (base < this.revNum) {
      if (rawOps.length > 1 && rawOps.some((o) => STRUCTURAL_OPS.has(o.op))) {
        throw new BookError('STALE_BASE', 'пачка с устаревшей ревизии');
      }
      // Полная трансформация появится на этапе 4; сейчас поддерживаются только актуальные base.
      throw new BookError('BAD_BASE', 'устаревшая ревизия пока не поддерживается');
    }
    const tx = this.beginTx();
    const applied = [];
    try {
      for (const op of rawOps) applied.push(this.applyOne(op, tx));
      this.runRecalc(tx);
      const patch = this.finalizePatch(tx.patch);
      const effectOps = applied.filter((o) => STRUCTURAL_OPS.has(o.op) || o.op === 'set' || o.op === 'defineName' || o.op === 'removeName');
      this.undoStack.push({ patch, effectOps });
      this.redoStack = [];
      this.revNum += 1;
      this.revisions.push({ ops: effectOps });
      this.tx = null;
      return { rev: this.revNum, ops: applied };
    } catch (e) {
      this.restoreBefore(tx.patch);
      this.tx = null;
      throw e;
    }
  }

  undo() {
    if (this.undoStack.length === 0) throw new BookError('NOTHING_TO_UNDO', 'нечего отменять');
    const entry = this.undoStack.pop();
    const tx = this.beginTx();
    this.restoreBefore(entry.patch);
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
    this.runRecalc(tx);
    this.tx = null;
    this.undoStack.push(entry);
    this.revNum += 1;
    this.revisions.push({ ops: entry.effectOps });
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
    }
    return out;
  }

  save(file) {
    writeV1(file, this);
  }
}

export function createBook(options) {
  return new Book(options);
}

export function openBook(file, options = {}) {
  const book = new Book(options);
  readV1(file, book);
  book.evaluateAll();
  return book;
}
