import {
  MAX_ROW, MAX_COL, cellName, colName, colNumber, compareCells, compareCodePoints,
  formatCoord, isIdentifier, isSheetName, parseAddress, parseCell, parseRefString, quoteSheet,
  normalizeRangeEndpoints,
} from './address.js';
import { BookError } from './errors.js';
import { Evaluator } from './evaluator.js';
import { parse, renderAst, renderFormula } from './parser.js';
import { rewriteAst, rewriteCopyAst, transformAddressAction } from './shift.js';
import { readBookFile, writeBookFile } from './storage.js';
import {
  CellError, NUMBER_RE, canonicalInput, isError, parseInputValue, sameValue, toText,
  typeOf, valueFromStored, valueToJson,
} from './values.js';
import { mulNum, parseDecimal, inRange } from './decimal.js';

const STRUCTURAL_FOR_STALE = new Set([
  'insertRows', 'deleteRows', 'insertCols', 'deleteCols', 'move',
  'addSheet', 'renameSheet', 'removeSheet',
]);
const TIMELINE_OPS = new Set([
  'insertRows', 'deleteRows', 'insertCols', 'deleteCols', 'move',
  'addSheet', 'renameSheet', 'removeSheet',
]);

function cloneNamesMap(map) {
  const out = new Map();
  for (const [k, v] of map) {
    out.set(k, v === null ? null : { sheet: v.sheet, from: { ...v.from }, to: v.to ? { ...v.to } : null });
  }
  return out;
}

function cloneMeta(meta) {
  return meta === null ? null : { sheet: meta.sheet, from: { ...meta.from }, to: meta.to ? { ...meta.to } : null };
}

function sameNameMeta(a, b) {
  if (a === null || b === null) return a === b;
  if (a.sheet !== b.sheet) return false;
  if (a.from.col !== b.from.col || a.from.row !== b.from.row) return false;
  if ((a.to === null) !== (b.to === null)) return false;
  if (a.to && (a.to.col !== b.to.col || a.to.row !== b.to.row)) return false;
  return true;
}

function formatMetaNoAbs(meta) {
  const sh = quoteSheet(meta.sheet);
  if (meta.to) {
    return `${sh}!${cellName(meta.from)}:${cellName(meta.to)}`;
  }
  return `${sh}!${cellName(meta.from)}`;
}

function formatMetaStored(meta) {
  if (meta === null) return '#REF!';
  const sh = quoteSheet(meta.sheet);
  const c = (p) => `$${colName(p.col)}$${p.row}`;
  return `${sh}!${c(meta.from)}${meta.to ? `:${c(meta.to)}` : ''}`;
}

function parseNameRef(text, code = 'VALIDATION', allowAbs = false) {
  if (text === '#REF!') return null;
  const ref = parseRefString(text, { allowAbs, code, allowRange: true });
  return {
    sheet: ref.sheet,
    from: { col: ref.from.col, row: ref.from.row },
    to: ref.to ? { col: ref.to.col, row: ref.to.row } : null,
  };
}

function metaToNode(meta) {
  if (meta === null) return null;
  if (meta.to) {
    return {
      type: 'range', sheet: meta.sheet,
      from: { ...meta.from, colAbs: false, rowAbs: false },
      to: { ...meta.to, colAbs: false, rowAbs: false },
    };
  }
  return {
    type: 'ref', sheet: meta.sheet,
    col: meta.from.col, row: meta.from.row, colAbs: false, rowAbs: false,
  };
}

function nodeToMeta(node) {
  if (node.sheet === null || node.sheet === undefined) return null;
  if (node.type === 'ref') return { sheet: node.sheet, from: { col: node.col, row: node.row }, to: null };
  if (node.type === 'range') {
    return {
      sheet: node.sheet,
      from: { col: node.from.col, row: node.from.row },
      to: { col: node.to.col, row: node.to.row },
    };
  }
  return null;
}

function astNameNodes(ast, out = new Set()) {
  const walk = (node) => {
    switch (node.type) {
      case 'name': out.add(node.name); break;
      case 'paren': walk(node.inner); break;
      case 'unary': walk(node.arg); break;
      case 'binary': for (const a of node.args) walk(a); break;
      case 'call': for (const a of node.args) walk(a); break;
      default: break;
    }
  };
  walk(ast);
  return out;
}

function astHasSheetRef(ast, targetSheet, formulaSheet, namesMap) {
  let found = false;
  const walk = (node) => {
    if (found) return;
    switch (node.type) {
      case 'ref':
      case 'range': {
        const target = node.sheet ?? formulaSheet;
        if (target === targetSheet) found = true;
        break;
      }
      case 'name': {
        const meta = namesMap.get(node.name);
        if (meta && meta.sheet === targetSheet) found = true;
        break;
      }
      case 'paren': walk(node.inner); break;
      case 'unary': walk(node.arg); break;
      case 'binary': for (const a of node.args) walk(a); break;
      case 'call': for (const a of node.args) walk(a); break;
      default: break;
    }
  };
  walk(ast);
  return found;
}

function astIntersectsRect(ast, formulaSheet, targetSheet, rect, namesMap) {
  let found = false;
  const checkRect = (sheetName, r1, c1, r2, c2) => {
    if (sheetName !== targetSheet) return;
    if (!(r2 < rect.r1 || rect.r2 < r1 || c2 < rect.c1 || rect.c2 < c1)) found = true;
  };
  const walk = (node) => {
    if (found) return;
    switch (node.type) {
      case 'ref':
        checkRect(node.sheet ?? formulaSheet, node.row, node.col, node.row, node.col);
        break;
      case 'range':
        checkRect(node.sheet ?? formulaSheet, node.from.row, node.from.col, node.to.row, node.to.col);
        break;
      case 'name': {
        const meta = namesMap.get(node.name);
        if (meta) {
          if (meta.to) checkRect(meta.sheet, meta.from.row, meta.from.col, meta.to.row, meta.to.col);
          else checkRect(meta.sheet, meta.from.row, meta.from.col, meta.from.row, meta.from.col);
        }
        break;
      }
      case 'paren': walk(node.inner); break;
      case 'unary': walk(node.arg); break;
      case 'binary': for (const a of node.args) walk(a); break;
      case 'call': for (const a of node.args) walk(a); break;
      default: break;
    }
  };
  walk(ast);
  return found;
}

function astHasName(ast, name) {
  return astNameNodes(ast).has(name);
}

function validateOpShape(op) {
  const fail = (msg) => { throw new BookError('VALIDATION', msg); };
  if (!op || typeof op !== 'object' || Array.isArray(op)) fail('операция должна быть объектом');
  const allowed = {
    set: ['at', 'input'],
    insertRows: ['sheet', 'at', 'count'],
    deleteRows: ['sheet', 'at', 'count'],
    insertCols: ['sheet', 'at', 'count'],
    deleteCols: ['sheet', 'at', 'count'],
    copy: ['from', 'to'],
    move: ['from', 'to'],
    addSheet: ['name', 'index'],
    renameSheet: ['sheet', 'name'],
    removeSheet: ['sheet'],
    defineName: ['name', 'ref'],
    removeName: ['name'],
  }[op.op];
  const optional = {
    insertRows: ['count'], deleteRows: ['count'], insertCols: ['count'], deleteCols: ['count'],
    addSheet: ['index'],
  }[op.op] ?? [];
  if (!allowed) fail(`неизвестная операция ${op.op}`);
  for (const k of Object.keys(op)) {
    if (k !== 'op' && !allowed.includes(k)) fail(`лишнее поле ${k}`);
  }
  for (const k of allowed) {
    if (!optional.includes(k) && !(k in op)) fail(`нет поля ${k}`);
  }
  const checkString = (v, what) => { if (typeof v !== 'string') fail(`${what} должно быть строкой`); };
  const checkInt = (v, what, min, max) => {
    if (!Number.isSafeInteger(v) || v < min || (max !== undefined && v > max)) fail(`неверное значение ${what}`);
  };
  switch (op.op) {
    case 'set': {
      checkString(op.at, 'at');
      checkString(op.input, 'input');
      const ref = parseRefString(op.at, { allowAbs: false, allowRange: false, code: 'VALIDATION' });
      const at = formatMetaNoAbs({ sheet: ref.sheet, from: ref.from, to: null });
      let input = op.input;
      if (input === '') {
        // ok
      } else if (input[0] === '=') {
        const ast = parse(input);
        input = renderFormula(ast);
      } else {
        const parsed = parseInputValue(input, { code: 'VALIDATION' });
        input = canonicalInput(parsed.type, parsed.value);
      }
      return { op: 'set', at, input };
    }
    case 'insertRows':
    case 'deleteRows': {
      checkString(op.sheet, 'sheet');
      if (!isSheetName(op.sheet)) fail('неверное имя листа');
      checkInt(op.at, 'at', 1, MAX_ROW);
      const count = 'count' in op ? op.count : 1;
      checkInt(count, 'count', 1);
      return { op: op.op, sheet: op.sheet, at: op.at, count };
    }
    case 'insertCols':
    case 'deleteCols': {
      checkString(op.sheet, 'sheet');
      if (!isSheetName(op.sheet)) fail('неверное имя листа');
      checkString(op.at, 'at');
      if (!/^[A-Za-z]{1,2}$/.test(op.at)) fail('неверное имя столбца');
      const col = colNumber(op.at);
      if (col < 1 || col > MAX_COL) fail('столбец за краем листа');
      const count = 'count' in op ? op.count : 1;
      checkInt(count, 'count', 1);
      return { op: op.op, sheet: op.sheet, at: colName(col), count };
    }
    case 'copy':
    case 'move': {
      checkString(op.from, 'from');
      checkString(op.to, 'to');
      const from = parseRefString(op.from, { allowAbs: false, allowRange: true, code: 'VALIDATION' });
      const to = parseRefString(op.to, { allowAbs: false, allowRange: false, code: 'VALIDATION' });
      const fromCanon = formatMetaNoAbs({ sheet: from.sheet, from: from.from, to: from.to || null });
      const toCanon = formatMetaNoAbs({ sheet: to.sheet, from: to.from, to: null });
      return { op: op.op, from: fromCanon, to: toCanon };
    }
    case 'addSheet': {
      checkString(op.name, 'name');
      if (!isSheetName(op.name)) fail('неверное имя листа');
      const out = { op: 'addSheet', name: op.name };
      if ('index' in op) {
        checkInt(op.index, 'index', 0);
        out.index = op.index;
      }
      return out;
    }
    case 'renameSheet': {
      checkString(op.sheet, 'sheet');
      checkString(op.name, 'name');
      if (!isSheetName(op.name)) fail('неверное имя листа');
      return { op: 'renameSheet', sheet: op.sheet, name: op.name };
    }
    case 'removeSheet': {
      checkString(op.sheet, 'sheet');
      return { op: 'removeSheet', sheet: op.sheet };
    }
    case 'defineName': {
      checkString(op.name, 'name');
      if (!isIdentifier(op.name) || ['TRUE', 'FALSE'].includes(op.name.toUpperCase())) fail('неверное имя диапазона');
      checkString(op.ref, 'ref');
      const ref = parseNameRef(op.ref, 'VALIDATION', false);
      return { op: 'defineName', name: op.name, ref: formatMetaNoAbs(ref) };
    }
    case 'removeName': {
      checkString(op.name, 'name');
      if (!isIdentifier(op.name) || ['TRUE', 'FALSE'].includes(op.name.toUpperCase())) fail('неверное имя диапазона');
      return { op: 'removeName', name: op.name };
    }
    default:
      return fail('неизвестная операция');
  }
}

export class Book {
  constructor({ onEvaluate } = {}) {
    this.onEvaluate = typeof onEvaluate === 'function' ? onEvaluate : null;
    this.nextSheetId = 1;
    this.nextFormulaId = 1;
    this.rev = 0;
    this.sheetList = [{ id: this.#allocSheetId(), name: 'Sheet1', cells: new Map(), version: 0, indexCache: null }];
    this.nameMap = new Map();
    this.formulaLoc = new Map(); // formula id -> { sheetId, addr }
    this.evaluator = new Evaluator(this);
    this.undoStack = [];
    this.redoStack = [];
    this.timeline = []; // index rev-1 -> { actions: [...] }
    this.tx = null;
  }

  #allocSheetId() {
    return this.nextSheetId++;
  }

  // ---- API чтения
  sheets() {
    return this.sheetList.map((s) => s.name);
  }

  sheetByName(name) {
    return this.sheetList.find((s) => s.name === name);
  }

  sheetById(id) {
    return this.sheetList.find((s) => s.id === id);
  }

  sheetCells(name) {
    return this.sheetByName(name)?.cells;
  }

  getName(name) {
    if (!this.nameMap.has(name)) return undefined;
    return this.nameMap.get(name);
  }

  names() {
    const arr = [];
    for (const [name, meta] of this.nameMap) {
      arr.push({ name, ref: formatMetaStored(meta) });
    }
    arr.sort((a, b) => compareCodePoints(a.name, b.name));
    return arr;
  }

  get(at) {
    const parsed = this.#parseGetAddress(at);
    const sheet = this.#need(parsed.sheet);
    const raw = sheet.cells.get(parsed.addr);
    if (!raw) {
      return { input: '', type: 'empty', value: null };
    }
    const value = raw.kind === 'formula' ? raw.value : raw.value;
    return {
      input: raw.kind === 'formula' ? raw.text : raw.input,
      type: typeOf(value),
      value: valueToJson(value),
    };
  }

  display(at) {
    const parsed = this.#parseGetAddress(at);
    const sheet = this.#need(parsed.sheet);
    const raw = sheet.cells.get(parsed.addr);
    if (!raw) return '';
    return toText(raw.value);
  }

  cells(sheetName) {
    const sheet = this.#need(sheetName);
    const out = [];
    for (const [addr, rec] of sheet.cells) {
      const value = rec.value;
      out.push({
        at: addr,
        input: rec.kind === 'formula' ? rec.text : rec.input,
        type: typeOf(value),
        value: valueToJson(value),
        text: toText(value),
      });
    }
    out.sort((a, b) => compareCells(a.at, b.at));
    return out;
  }

  #parseGetAddress(at) {
    if (typeof at !== 'string') throw new BookError('VALIDATION', 'адрес должен быть строкой');
    const ref = parseRefString(at, { allowAbs: false, allowRange: false, code: 'VALIDATION' });
    return { sheet: ref.sheet, addr: cellName(ref.from) };
  }

  #need(sheetName) {
    const sheet = this.sheetByName(sheetName);
    if (!sheet) throw new BookError('NO_SHEET', `нет листа ${sheetName}`);
    return sheet;
  }

  // ---- доступ вычислителя
  cellValue(sheet, addr) {
    const rec = sheet.cells.get(addr);
    if (!rec) return null;
    return rec.value;
  }

  cellValueFromRecord(sheet, addr, rec) {
    return rec ? rec.value : null;
  }

  #ensureIndex(sheet) {
    if (sheet.indexCache) return sheet.indexCache;
    const entries = [];
    for (const [addr, rec] of sheet.cells) {
      const cell = parseCell(addr);
      entries.push({ row: cell.row, col: cell.col, addr, rec });
    }
    entries.sort((a, b) => a.row - b.row || a.col - b.col);
    sheet.indexCache = entries;
    return entries;
  }

  forEachCellInRect(sheet, r1, c1, r2, c2, cb) {
    const entries = this.#ensureIndex(sheet);
    let lo = 0;
    let hi = entries.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (entries[mid].row < r1) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < entries.length; i++) {
      const e = entries[i];
      if (e.row > r2) break;
      if (e.col < c1 || e.col > c2) continue;
      cb(e.addr, e.row, e.col, e.rec);
    }
  }

  #touchSheet(sheet) {
    sheet.indexCache = null;
    sheet.version++;
  }

  // ---- история / patch
  #capturePatch() {
    return {
      oldMeta: this.sheetList.map((s) => ({ id: s.id, name: s.name })),
      cells: new Map(),
      removedSheets: new Map(),
      namesBefore: cloneNamesMap(this.nameMap),
      nextFormulaId: this.nextFormulaId,
      nextSheetId: this.nextSheetId,
    };
  }

  #touchCell(sheet, addr) {
    if (!this.tx || !this.tx.patch) return;
    const patch = this.tx.patch;
    let m = patch.cells.get(sheet.id);
    if (!m) {
      m = new Map();
      patch.cells.set(sheet.id, m);
    }
    if (!m.has(addr)) {
      const old = sheet.cells.get(addr);
      m.set(addr, old);
      if (old && old.kind === 'formula') {
        if (!this.tx.beforeLoc.has(old.id)) {
          this.tx.beforeLoc.set(old.id, { sheetId: sheet.id, addr, sheetName: sheet.name });
        }
      }
    }
  }

  #setCellRaw(sheet, addr, record) {
    this.#touchCell(sheet, addr);
    const old = sheet.cells.get(addr);
    if (old && old.kind === 'formula' && (!record || record.kind !== 'formula' || record.id !== old.id)) {
      this.formulaLoc.delete(old.id);
    }
    if (record === undefined) sheet.cells.delete(addr);
    else sheet.cells.set(addr, record);
    if (record && record.kind === 'formula') this.formulaLoc.set(record.id, { sheetId: sheet.id, addr });
    this.#touchSheet(sheet);
  }

  #snapshotPreBatchCells(sheet) {
    const m = new Map(sheet.cells);
    const changed = this.tx?.patch.cells.get(sheet.id);
    if (changed) {
      for (const [addr, old] of changed) {
        if (old === undefined) m.delete(addr);
        else m.set(addr, old);
      }
    }
    return m;
  }

  #restorePatch(patch) {
    const oldIds = new Set(patch.oldMeta.map((m) => m.id));
    for (let i = this.sheetList.length - 1; i >= 0; i--) {
      if (!oldIds.has(this.sheetList[i].id)) this.sheetList.splice(i, 1);
    }
    const byId = new Map(this.sheetList.map((s) => [s.id, s]));
    const restored = [];
    for (const meta of patch.oldMeta) {
      let s = byId.get(meta.id);
      if (!s) {
        const rm = patch.removedSheets.get(meta.id);
        s = { id: meta.id, name: rm ? rm.name : meta.name, cells: rm ? new Map(rm.cells) : new Map(), version: 0, indexCache: null };
      }
      s.name = meta.name;
      restored.push(s);
    }
    this.sheetList = restored;
    for (const s of this.sheetList) {
      if (patch.removedSheets.has(s.id)) {
        // У восстановленного листа уже точная копия состояния до пачки.
        s.version++;
        s.indexCache = null;
        continue;
      }
      const changed = patch.cells.get(s.id);
      if (changed) {
        for (const [addr, old] of changed) {
          if (old === undefined) s.cells.delete(addr);
          else s.cells.set(addr, old);
        }
      }
      s.version++;
      s.indexCache = null;
    }
    this.nameMap = cloneNamesMap(patch.namesBefore);
    this.nextFormulaId = patch.nextFormulaId;
    this.nextSheetId = patch.nextSheetId;
    this.#rebuildFormulaLoc();
  }

  #rebuildFormulaLoc() {
    this.formulaLoc = new Map();
    for (const sheet of this.sheetList) {
      for (const [addr, rec] of sheet.cells) {
        if (rec.kind === 'formula') this.formulaLoc.set(rec.id, { sheetId: sheet.id, addr });
      }
    }
  }

  rebuildFormulaLoc() {
    this.#rebuildFormulaLoc();
  }

  evaluateAllFormulas() {
    const tx = {
      patch: null,
      beforeLoc: new Map(),
      forcedIds: new Set(),
      affectedIds: new Set(),
      valueEvents: new Map(),
    };
    for (const sheet of this.sheetList) {
      for (const [addr, rec] of sheet.cells) {
        if (rec.kind === 'formula') tx.forcedIds.add(rec.id);
      }
    }
    this.tx = tx;
    try {
      this.#buildAndRecalc(tx);
    } finally {
      this.tx = null;
    }
  }

  // ---- применение
  apply(opsInput, options = {}) {
    let base = this.rev;
    if (options && 'base' in options && options.base !== undefined) base = options.base;
    if (!Number.isSafeInteger(base) || base < 0 || base > this.rev) {
      throw new BookError('BAD_BASE', 'неверная базовая ревизия');
    }
    const rawOps = Array.isArray(opsInput) ? opsInput : [opsInput];
    if (rawOps.length === 0) throw new BookError('VALIDATION', 'пустая пачка операций');
    const normalized = rawOps.map((op) => validateOpShape(op));
    if (base < this.rev) {
      if (normalized.length > 1 && normalized.some((o) => STRUCTURAL_FOR_STALE.has(o.op))) {
        throw new BookError('STALE_BASE', 'пачка с изменением структуры с устаревшей ревизии');
      }
      return this.#applyStale(normalized, base);
    }
    return this.#applyCanonical(normalized, { mode: 'apply' });
  }

  #applyStale(normalized, base) {
    const working = normalized.map((op) => ({
      op,
      ast: op.op === 'set' && op.input[0] === '=' ? parse(op.input) : null,
      atMeta: op.op === 'set' ? parseNameRef(op.at, 'VALIDATION', false) : null,
      colAt: op.op === 'insertCols' || op.op === 'deleteCols' ? colNumber(op.at) : null,
    }));
    for (let r = base + 1; r <= this.rev; r++) {
      const rev = this.timeline[r - 1];
      if (!rev) continue;
      for (const rawAction of rev.actions) {
        const action = this.#actionFromOp(rawAction);
        for (const w of working) {
          this.#transformWorkingOp(w, action, rawAction);
        }
      }
    }
    const finalOps = working.map((w) => {
      const op = { ...w.op };
      if (op.op === 'set') {
        const meta = w.atMeta;
        op.at = formatMetaNoAbs(meta);
        if (w.ast) op.input = renderFormula(w.ast);
        else {
          // input уже канонический
        }
      }
      if (op.op === 'insertCols' || op.op === 'deleteCols') op.at = colName(w.colAt);
      return op;
    });
    return this.#applyCanonical(finalOps, { mode: 'apply' });
  }

  #actionFromOp(op) {
    switch (op.op) {
      case 'insertRows':
      case 'deleteRows':
        return { type: op.op, sheet: op.sheet, at: op.at, count: op.count };
      case 'insertCols':
      case 'deleteCols':
        return { type: op.op, sheet: op.sheet, atCol: colNumber(op.at), count: op.count };
      case 'renameSheet':
        return { type: 'renameSheet', from: op.sheet, to: op.name };
      case 'removeSheet':
        return { type: 'removeSheet', sheet: op.sheet };
      case 'addSheet':
        return { type: 'addSheet', name: op.name, index: op.index };
      case 'move': {
        const from = parseRefString(op.from, { allowAbs: false, allowRange: true, code: 'VALIDATION' });
        const to = parseRefString(op.to, { allowAbs: false, allowRange: false, code: 'VALIDATION' });
        const r1 = from.from.row;
        const c1 = from.from.col;
        const r2 = from.to ? from.to.row : r1;
        const c2 = from.to ? from.to.col : c1;
        return {
          type: 'move',
          from: { sheet: from.sheet, rect: { r1, c1, r2, c2 } },
          to: { sheet: to.sheet, rect: { r1: to.from.row, c1: to.from.col, r2: to.from.row + (r2 - r1), c2: to.from.col + (c2 - c1) } },
          fromRect: { r1, c1, r2, c2 },
          toRect: { r1: to.from.row, c1: to.from.col, r2: to.from.row + (r2 - r1), c2: to.from.col + (c2 - c1) },
        };
      }
      default:
        return { type: op.op };
    }
  }

  #transformWorkingOp(w, action, rawAction) {
    const conflict = () => { throw new BookError('CONFLICT', 'правка устарела и конфликтует'); };
    const op = w.op;
    if (op.op === 'set') {
      const oldMeta = { sheet: w.atMeta.sheet, from: { ...w.atMeta.from }, to: null };
      const newRef = transformAddressAction(oldMeta.sheet, oldMeta.from, null, action);
      if (!newRef) conflict();
      if (w.ast) {
        const res = rewriteAst(w.ast, oldMeta.sheet, action, { formulaSheetAfter: newRef.sheet });
        w.ast = res.ast;
      }
      w.atMeta = { sheet: newRef.sheet, from: { col: newRef.from.col, row: newRef.from.row }, to: null };
      return;
    }
    if (op.op === 'insertRows' || op.op === 'deleteRows') {
      // лист следует за переименованием/удалением
      if (action.type === 'renameSheet' && op.sheet === action.from) op.sheet = action.to;
      if (action.type === 'removeSheet' && op.sheet === action.sheet) conflict();
      if (action.type === 'insertRows' || action.type === 'deleteRows') {
        if (op.sheet !== action.sheet) return;
        const h = action.at;
        const k = action.count;
        const delEnd = h + k - 1;
        if (op.op === 'insertRows') {
          if (action.type === 'insertRows') {
            if (op.at >= h) {
              op.at += k;
              if (op.at > MAX_ROW) conflict();
            }
          } else {
            if (op.at >= h && op.at <= delEnd) conflict();
            if (op.at > delEnd) {
              op.at -= k;
              if (op.at < 1) conflict();
            }
          }
        } else {
          // Удаляемые строки — диапазон целых строк
          let r1 = op.at;
          let r2 = op.at + op.count - 1;
          if (action.type === 'insertRows') {
            if (h <= r1) {
              r1 += k; r2 += k;
              if (r1 > MAX_ROW) conflict();
            } else if (h <= r2) {
              r2 += k;
              if (r2 > MAX_ROW) conflict();
            }
          } else {
            if (r2 < h) {
              // без изменений
            } else if (r1 > delEnd) {
              r1 -= k; r2 -= k;
              if (r1 < 1) conflict();
            } else {
              const nr1 = r1 < h ? r1 : h;
              let nr2;
              if (r2 > delEnd) nr2 = r2 - k;
              else nr2 = h - 1;
              if (nr1 > nr2 || nr2 < 1) conflict();
              r1 = nr1; r2 = nr2;
            }
          }
          op.at = r1;
          op.count = r2 - r1 + 1;
        }
      }
      return;
    }
    if (op.op === 'insertCols' || op.op === 'deleteCols') {
      if (action.type === 'renameSheet' && op.sheet === action.from) op.sheet = action.to;
      if (action.type === 'removeSheet' && op.sheet === action.sheet) conflict();
      if (action.type === 'insertCols' || action.type === 'deleteCols') {
        if (op.sheet !== action.sheet) return;
        const h = action.atCol;
        const k = action.count;
        const delEnd = h + k - 1;
        let c = w.colAt;
        if (op.op === 'insertCols') {
          if (action.type === 'insertCols') {
            if (c >= h) {
              c += k;
              if (c > MAX_COL) conflict();
            }
          } else {
            if (c >= h && c <= delEnd) conflict();
            if (c > delEnd) {
              c -= k;
              if (c < 1) conflict();
            }
          }
        } else {
          let c1 = c;
          let c2 = c + op.count - 1;
          if (action.type === 'insertCols') {
            if (h <= c1) {
              c1 += k; c2 += k;
              if (c1 > MAX_COL) conflict();
            } else if (h <= c2) {
              c2 += k;
              if (c2 > MAX_COL) conflict();
            }
          } else {
            if (c2 < h) {
              // без изменений
            } else if (c1 > delEnd) {
              c1 -= k; c2 -= k;
              if (c1 < 1) conflict();
            } else {
              const nc1 = c1 < h ? c1 : h;
              let nc2;
              if (c2 > delEnd) nc2 = c2 - k;
              else nc2 = h - 1;
              if (nc1 > nc2 || nc2 < 1) conflict();
              c1 = nc1; c2 = nc2;
            }
          }
          c = c1;
          op.count = c2 - c1 + 1;
        }
        w.colAt = c;
      }
      return;
    }
    if (op.op === 'copy' || op.op === 'move') {
      const from = parseNameRef(op.from, 'VALIDATION', false);
      const to = parseNameRef(op.to, 'VALIDATION', false);
      const nf = transformAddressAction(from.sheet, from.from, from.to, action);
      if (!nf) conflict();
      const nt = transformAddressAction(to.sheet, to.from, null, action);
      if (!nt) conflict();
      op.from = formatMetaNoAbs({ sheet: nf.sheet, from: nf.from, to: nf.to });
      op.to = formatMetaNoAbs({ sheet: nt.sheet, from: nt.from, to: null });
      return;
    }
    if (op.op === 'addSheet') {
      return;
    }
    if (op.op === 'renameSheet') {
      if (action.type === 'renameSheet' && op.sheet === action.from) op.sheet = action.to;
      if (action.type === 'removeSheet' && op.sheet === action.sheet) conflict();
      return;
    }
    if (op.op === 'removeSheet') {
      if (action.type === 'renameSheet' && op.sheet === action.from) op.sheet = action.to;
      if (action.type === 'removeSheet' && op.sheet === action.sheet) conflict();
      return;
    }
    if (op.op === 'defineName') {
      const ref = parseNameRef(op.ref, 'VALIDATION', false);
      const nr = transformAddressAction(ref.sheet, ref.from, ref.to, action);
      if (!nr) conflict();
      op.ref = formatMetaNoAbs({ sheet: nr.sheet, from: nr.from, to: nr.to });
      return;
    }
    if (op.op === 'removeName') {
      return;
    }
  }

  #applyCanonical(ops, { mode }) {
    if (mode === 'apply' && ops.length === 0) throw new BookError('VALIDATION', 'пустая пачка операций');
    const patch = this.#capturePatch();
    const tx = {
      patch,
      beforeLoc: new Map(),
      forcedIds: new Set(),
      affectedIds: new Set(),
      valueEvents: new Map(), // key sheetId:row:col -> { sheetId, row, col, oldValue }
    };
    this.tx = tx;
    const oldSheets = [...this.sheetList];
    const oldUndoLen = this.undoStack.length;
    try {
      const actions = [];
      for (const op of ops) {
        this.#applyOne(op, actions);
      }
      const entry = this.#finalize(tx, ops, actions);
      this.tx = null;
      if (mode === 'apply') {
        this.undoStack.push(entry);
        this.redoStack = [];
      } else if (mode === 'redo') {
        this.undoStack.push(entry);
      }
      this.rev += 1;
      this.timeline.push({ actions });
      return { rev: this.rev, ops: ops.map((o) => ({ ...o })) };
    } catch (e) {
      this.tx = null;
      this.#restorePatch(patch);
      // restore undo stack if partially pushed impossible (push after finalize)
      this.undoStack.length = oldUndoLen;
      throw e;
    }
  }

  #applyOne(op, actions) {
    switch (op.op) {
      case 'set': this.#opSet(op); break;
      case 'insertRows':
      case 'deleteRows':
      case 'insertCols':
      case 'deleteCols':
        this.#opInsertDelete(op);
        actions.push({ ...op });
        break;
      case 'copy': this.#opCopy(op); break;
      case 'move': this.#opMove(op); actions.push({ ...op }); break;
      case 'addSheet': this.#opAddSheet(op); actions.push({ ...op }); break;
      case 'renameSheet': this.#opRenameSheet(op); actions.push({ ...op }); break;
      case 'removeSheet': this.#opRemoveSheet(op); actions.push({ ...op }); break;
      case 'defineName': this.#opDefineName(op); break;
      case 'removeName': this.#opRemoveName(op); break;
      default:
        throw new BookError('VALIDATION', `неизвестная операция ${op.op}`);
    }
  }

  // ---- события значений для пересчёта
  #eventKey(sheetId, row, col) {
    return `${sheetId}:${row}:${col}`;
  }

  #recordValueEvent(sheetId, row, col, oldValue) {
    if (!this.tx) return;
    const key = this.#eventKey(sheetId, row, col);
    if (!this.tx.valueEvents.has(key)) {
      this.tx.valueEvents.set(key, { sheetId, row, col, oldValue });
    }
  }

  #findCellEvent(sheetId, row, col) {
    if (!this.tx) return null;
    return this.tx.valueEvents.get(this.#eventKey(sheetId, row, col)) || null;
  }

  #dropValueEvent(sheetId, row, col) {
    if (this.tx) this.tx.valueEvents.delete(this.#eventKey(sheetId, row, col));
  }

  #transformEventsInsertDelete(action) {
    if (!this.tx) return;
    const targetSheet = this.sheetList.find((s) => s.name === action.sheet);
    if (!targetSheet) return;
    const next = new Map();
    for (const ev of this.tx.valueEvents.values()) {
      if (ev.sheetId !== targetSheet.id) {
        next.set(this.#eventKey(ev.sheetId, ev.row, ev.col), ev);
        continue;
      }
      let { row, col } = ev;
      if (action.type === 'insertRows') {
        if (row >= action.at) row += action.count;
        if (row > MAX_ROW) continue;
      } else if (action.type === 'deleteRows') {
        const delEnd = action.at + action.count - 1;
        if (row >= action.at && row <= delEnd) continue;
        if (row > delEnd) row -= action.count;
      } else if (action.type === 'insertCols') {
        if (col >= action.atCol) col += action.count;
        if (col > MAX_COL) continue;
      } else if (action.type === 'deleteCols') {
        const delEnd = action.atCol + action.count - 1;
        if (col >= action.atCol && col <= delEnd) continue;
        if (col > delEnd) col -= action.count;
      }
      next.set(this.#eventKey(ev.sheetId, row, col), { ...ev, row, col });
    }
    this.tx.valueEvents = next;
  }

  #dropEventsInRect(sheetObj, rect) {
    if (!this.tx) return;
    for (const [key, ev] of [...this.tx.valueEvents]) {
      if (ev.sheetId !== sheetObj.id) continue;
      if (ev.row >= rect.r1 && ev.row <= rect.r2 && ev.col >= rect.c1 && ev.col <= rect.c2) {
        this.tx.valueEvents.delete(key);
      }
    }
  }

  #cellCoord(addr) {
    return parseCell(addr);
  }

  // ---- операции
  #opSet(op) {
    const ref = parseNameRef(op.at, 'VALIDATION', false);
    const sheet = this.#need(ref.sheet);
    const addr = cellName(ref.from);
    const oldRec = sheet.cells.get(addr);
    const oldValue = oldRec ? oldRec.value : null;
    const coord = this.#cellCoord(addr);
    const input = op.input;
    if (input === '') {
      if (oldRec) {
        if (oldRec.kind === 'formula') {
          if (this.tx) this.tx.affectedIds.add(oldRec.id);
        }
        this.#setCellRaw(sheet, addr, undefined);
      }
      this.#recordValueEvent(sheet.id, coord.row, coord.col, oldValue);
      return;
    }
    if (input[0] === '=') {
      const canonical = input;
      if (oldRec && oldRec.kind === 'formula' && oldRec.text === canonical) {
        // текст не изменился
        return;
      }
      let ast;
      try {
        ast = parse(canonical);
      } catch (e) {
        throw e;
      }
      // если ранее в этой пачке ячейку записали значением, старое значение берём из события
      const ev = this.#findCellEvent(sheet.id, coord.row, coord.col);
      const initialValue = ev ? ev.oldValue : oldValue;
      if (ev) this.tx.valueEvents.delete(this.#eventKey(sheet.id, coord.row, coord.col));
      if (oldRec && oldRec.kind === 'formula') {
        this.tx.affectedIds.add(oldRec.id);
      }
      const id = this.nextFormulaId++;
      const rec = { kind: 'formula', id, text: canonical, ast, value: initialValue, cycle: false };
      this.#setCellRaw(sheet, addr, rec);
      this.tx.forcedIds.add(id);
      return;
    }
    // значение
    const parsed = parseInputValue(input, { code: 'VALIDATION' });
    const canonical = canonicalInput(parsed.type, parsed.value);
    const newRec = { kind: 'value', value: parsed.value, input: canonical };
    if (oldRec && oldRec.kind === 'formula') this.tx.affectedIds.add(oldRec.id);
    this.#setCellRaw(sheet, addr, newRec);
    this.#recordValueEvent(sheet.id, coord.row, coord.col, oldValue);
  }

  #forceFormulas(idsSet) {
    if (!this.tx) return;
    for (const id of idsSet) this.tx.forcedIds.add(id);
  }

  #forceUsingNames(namesSet) {
    if (!namesSet.size) return;
    for (const sheet of this.sheetList) {
      for (const [addr, rec] of sheet.cells) {
        if (rec.kind !== 'formula') continue;
        for (const n of namesSet) {
          if (astHasName(rec.ast, n)) {
            this.tx.forcedIds.add(rec.id);
            break;
          }
        }
      }
    }
  }

  #forceReferencingSheet(sheetName) {
    for (const sheet of this.sheetList) {
      for (const [addr, rec] of sheet.cells) {
        if (rec.kind !== 'formula') continue;
        if (astHasSheetRef(rec.ast, sheetName, sheet.name, this.nameMap)) {
          this.tx.forcedIds.add(rec.id);
        }
      }
    }
  }

  #forceIntersectingRect(targetSheetName, rect) {
    for (const sheet of this.sheetList) {
      for (const [addr, rec] of sheet.cells) {
        if (rec.kind !== 'formula') continue;
        if (astIntersectsRect(rec.ast, sheet.name, targetSheetName, rect, this.nameMap)) {
          this.tx.forcedIds.add(rec.id);
        }
      }
    }
  }

  #rewriteAllFormulas(action, { skipSheetId = null, rewriteSheetFor = null } = {}) {
    for (const sheet of this.sheetList) {
      if (sheet.id === skipSheetId) continue;
      for (const [addr, rec] of [...sheet.cells]) {
        if (rec.kind !== 'formula') continue;
        const beforeSheet = rewriteSheetFor?.(sheet, addr, rec)?.before ?? sheet.name;
        const afterSheet = rewriteSheetFor?.(sheet, addr, rec)?.after ?? sheet.name;
        const res = rewriteAst(rec.ast, beforeSheet, action, { formulaSheetAfter: afterSheet });
        if (res.force) this.tx.forcedIds.add(rec.id);
        if (res.changed) {
          const newRec = { ...rec, ast: res.ast, text: renderFormula(res.ast) };
          this.#setCellRaw(sheet, addr, newRec);
        }
      }
    }
  }

  #rewriteNames(action) {
    const forcedNames = new Set();
    for (const [name, meta] of this.nameMap) {
      if (meta === null) continue;
      const node = metaToNode(meta);
      const res = rewriteAst(node, meta.sheet, action, { formulaSheetAfter: meta.sheet });
      if (res.force) forcedNames.add(name);
      if (res.changed || res.force) {
        if (res.ast.type === 'error') {
          this.nameMap.set(name, null);
          forcedNames.add(name);
        } else {
          const nm = nodeToMeta(res.ast);
          if (nm === null) {
            this.nameMap.set(name, null);
            forcedNames.add(name);
          } else {
            this.nameMap.set(name, nm);
            if (res.force) forcedNames.add(name);
          }
        }
      }
    }
    return forcedNames;
  }

  #opInsertDelete(op) {
    const sheet = this.#need(op.sheet);
    const isRow = op.op === 'insertRows' || op.op === 'deleteRows';
    const isInsert = op.op === 'insertRows' || op.op === 'insertCols';
    if (isInsert) {
      // Проверка LIMIT до любых изменений
      for (const [addr] of sheet.cells) {
        const c = parseCell(addr);
        if (isRow && c.row >= op.at && c.row + op.count > MAX_ROW) {
          throw new BookError('LIMIT', 'вставка выводит ячейку за край листа');
        }
        if (!isRow && c.col >= colNumber(op.at) && c.col + op.count > MAX_COL) {
          throw new BookError('LIMIT', 'вставка выводит ячейку за край листа');
        }
      }
    }
    const atCol = isRow ? null : colNumber(op.at);
    const action = isRow
      ? { type: op.op, sheet: sheet.name, at: op.at, count: op.count }
      : { type: op.op, sheet: sheet.name, atCol, count: op.count };
    // 1. Переписать формулы всех листов
    for (const s of this.sheetList) {
      for (const [addr, rec] of [...s.cells]) {
        if (rec.kind !== 'formula') continue;
        const res = rewriteAst(rec.ast, s.name, action);
        if (res.force) this.tx.forcedIds.add(rec.id);
        if (res.changed) {
          const newRec = { ...rec, ast: res.ast, text: renderFormula(res.ast) };
          this.#setCellRaw(s, addr, newRec);
        }
      }
    }
    // 2. Переписать имена
    const forcedNames = this.#rewriteNames(action);
    this.#forceUsingNames(forcedNames);
    // 3. Сдвинуть ячейки на целевом листе
    const entries = [...sheet.cells.entries()];
    const delEnd = isInsert ? null : (isRow ? op.at + op.count - 1 : atCol + op.count - 1);
    const updates = [];
    const removals = [];
    for (const [addr, rec] of entries) {
      const c = parseCell(addr);
      if (isRow) {
        if (isInsert) {
          if (c.row >= op.at) {
            updates.push({ oldAddr: addr, newAddr: cellName({ row: c.row + op.count, col: c.col }), rec, c });
          }
        } else {
          if (c.row >= op.at && c.row <= delEnd) {
            removals.push({ addr, rec });
          } else if (c.row > delEnd) {
            updates.push({ oldAddr: addr, newAddr: cellName({ row: c.row - op.count, col: c.col }), rec, c });
          }
        }
      } else {
        if (isInsert) {
          if (c.col >= atCol) {
            updates.push({ oldAddr: addr, newAddr: cellName({ row: c.row, col: c.col + op.count }), rec, c });
          }
        } else {
          if (c.col >= atCol && c.col <= delEnd) {
            removals.push({ addr, rec });
          } else if (c.col > delEnd) {
            updates.push({ oldAddr: addr, newAddr: cellName({ row: c.row, col: c.col - op.count }), rec, c });
          }
        }
      }
    }
    for (const { addr, rec } of removals) {
      this.#touchCell(sheet, addr);
      if (rec.kind === 'formula') this.formulaLoc.delete(rec.id);
      sheet.cells.delete(addr);
      this.#touchSheet(sheet);
    }
    for (const u of updates) {
      // Сначала захватываем старые записи обоих адресов
      this.#touchCell(sheet, u.oldAddr);
      this.#touchCell(sheet, u.newAddr);
      const curOld = sheet.cells.get(u.oldAddr);
      if (curOld) sheet.cells.delete(u.oldAddr);
    }
    for (const u of updates) {
      this.#touchCell(sheet, u.newAddr);
      sheet.cells.set(u.newAddr, u.rec);
      if (u.rec.kind === 'formula') this.formulaLoc.set(u.rec.id, { sheetId: sheet.id, addr: u.newAddr });
      this.#touchSheet(sheet);
    }
    sheet.indexCache = null;
    // 4. События значений
    this.#transformEventsInsertDelete(action);
  }

  #opCopy(op) {
    const from = parseNameRef(op.from, 'VALIDATION', false);
    const to = parseNameRef(op.to, 'VALIDATION', false);
    const srcSheet = this.#need(from.sheet);
    const dstSheet = this.#need(to.sheet);
    const r1 = from.from.row;
    const c1 = from.from.col;
    const r2 = from.to ? from.to.row : r1;
    const c2 = from.to ? from.to.col : c1;
    const dr = to.from.row - r1;
    const dc = to.from.col - c1;
    const destRect = { r1: to.from.row, c1: to.from.col, r2: r2 + dr, c2: c2 + dc };
    if (destRect.r2 > MAX_ROW || destRect.c2 > MAX_COL) {
      throw new BookError('LIMIT', 'копия выходит за край листа');
    }
    // Читаем источник целиком до записи
    const srcEntries = [];
    this.forEachCellInRect(srcSheet, r1, c1, r2, c2, (addr, row, col, rec) => {
      srcEntries.push({ row, col, rec });
    });
    const destEntries = [];
    this.forEachCellInRect(dstSheet, destRect.r1, destRect.c1, destRect.r2, destRect.c2, (addr, row, col, rec) => {
      destEntries.push({ addr, row, col, rec });
    });
    const oldDestByCoord = new Map();
    for (const e of destEntries) oldDestByCoord.set(`${e.row}:${e.col}`, e.rec);
    // Очищаем прямоугольник назначения
    for (const e of destEntries) {
      this.#touchCell(dstSheet, e.addr);
      if (e.rec.kind === 'formula') {
        this.tx.affectedIds.add(e.rec.id);
        this.formulaLoc.delete(e.rec.id);
      }
      dstSheet.cells.delete(e.addr);
      this.#touchSheet(dstSheet);
    }
    this.#dropEventsInRect(dstSheet, destRect);
    // Записываем копии
    for (const e of srcEntries) {
      const nr = e.row + dr;
      const nc = e.col + dc;
      const addr = cellName({ row: nr, col: nc });
      const oldRec = oldDestByCoord.get(`${nr}:${nc}`);
      const oldValue = oldRec ? oldRec.value : null;
      if (e.rec.kind === 'formula') {
        const ast2 = rewriteCopyAst(e.rec.ast, dr, dc);
        const id = this.nextFormulaId++;
        const rec = {
          kind: 'formula', id, text: renderFormula(ast2), ast: ast2,
          value: oldValue, cycle: false,
        };
        this.#setCellRaw(dstSheet, addr, rec);
        this.tx.forcedIds.add(id);
      } else {
        const rec = { kind: 'value', value: e.rec.value, input: e.rec.input };
        this.#setCellRaw(dstSheet, addr, rec);
      }
    }
    // Формулы, ссылающиеся на затронутые ячейки назначения, пересчитываем
    this.#forceIntersectingRect(to.sheet, destRect);
  }

  #opMove(op) {
    const from = parseNameRef(op.from, 'VALIDATION', false);
    const to = parseNameRef(op.to, 'VALIDATION', false);
    const srcSheet = this.#need(from.sheet);
    const dstSheet = this.#need(to.sheet);
    const sr1 = from.from.row;
    const sc1 = from.from.col;
    const sr2 = from.to ? from.to.row : sr1;
    const sc2 = from.to ? from.to.col : sc1;
    const dr = to.from.row - sr1;
    const dc = to.from.col - sc1;
    const destRect = { r1: to.from.row, c1: to.from.col, r2: sr2 + dr, c2: sc2 + dc };
    const srcRect = { r1: sr1, c1: sc1, r2: sr2, c2: sc2 };
    if (destRect.r2 > MAX_ROW || destRect.c2 > MAX_COL) {
      throw new BookError('LIMIT', 'перенос выходит за край листа');
    }
    const action = {
      type: 'move',
      from: { sheet: from.sheet, rect: srcRect },
      to: { sheet: to.sheet, rect: destRect },
      fromRect: srcRect,
      toRect: destRect,
    };
    // Читаем исходные ячейки и ячейки назначения до изменений
    const srcEntries = [];
    this.forEachCellInRect(srcSheet, srcRect.r1, srcRect.c1, srcRect.r2, srcRect.c2, (addr, row, col, rec) => {
      srcEntries.push({ addr, row, col, rec });
    });
    const inSource = (row, col) => row >= srcRect.r1 && row <= srcRect.r2 && col >= srcRect.c1 && col <= srcRect.c2;
    const destOld = [];
    this.forEachCellInRect(dstSheet, destRect.r1, destRect.c1, destRect.r2, destRect.c2, (addr, row, col, rec) => {
      destOld.push({ addr, row, col, rec });
    });
    // Формулы, которые остаются (не в источнике): переписать
    const sourceFormulaNewLoc = new Map();
    for (const e of srcEntries) {
      if (e.rec.kind === 'formula') {
        sourceFormulaNewLoc.set(e.rec.id, { sheetId: dstSheet.id, addr: cellName({ row: e.row + dr, col: e.col + dc }) });
      }
    }
    for (const sheet of this.sheetList) {
      for (const [addr, rec] of [...sheet.cells]) {
        if (rec.kind !== 'formula') continue;
        const c = parseCell(addr);
        const isMoved = sheet.id === srcSheet.id && inSource(c.row, c.col);
        if (!isMoved && sheet.id === dstSheet.id && destOld.some((d) => d.addr === addr && !(srcSheet.id === dstSheet.id && inSource(d.row, d.col)))) {
          // будет затёрта — не переписываем
          continue;
        }
        const beforeSheet = isMoved ? srcSheet.name : sheet.name;
        const afterSheet = isMoved ? dstSheet.name : sheet.name;
        const res = rewriteAst(rec.ast, beforeSheet, action, { formulaSheetAfter: afterSheet });
        if (res.force) this.tx.forcedIds.add(rec.id);
        if (isMoved) this.tx.forcedIds.add(rec.id);
        if (res.changed) {
          const newRec = { ...rec, ast: res.ast, text: renderFormula(res.ast) };
          // Заменяем запись в исходной/текущей карте; при совпадении координат назначения учтём позже
          if (!isMoved) this.#setCellRaw(sheet, addr, newRec);
          else {
            // обновим в srcEntries
            const e = srcEntries.find((x) => x.addr === addr);
            e.rec = newRec;
          }
        }
      }
    }
    // Переписать имена
    const forcedNames = this.#rewriteNames(action);
    this.#forceUsingNames(forcedNames);
    // Очищаем объединение источника и назначения
    const toClear = new Map();
    for (const e of srcEntries) toClear.set(`${srcSheet.id}:${e.addr}`, { sheet: srcSheet, addr: e.addr, rec: e.rec });
    for (const e of destOld) toClear.set(`${dstSheet.id}:${e.addr}`, { sheet: dstSheet, addr: e.addr, rec: e.rec });
    const destroyedOldFormulas = [];
    for (const { sheet, addr, rec } of toClear.values()) {
      this.#touchCell(sheet, addr);
      sheet.cells.delete(addr);
      this.#touchSheet(sheet);
      if (rec.kind === 'formula') {
        const newLoc = sourceFormulaNewLoc.get(rec.id);
        if (newLoc) {
          this.formulaLoc.set(rec.id, newLoc);
        } else {
          this.formulaLoc.delete(rec.id);
          destroyedOldFormulas.push(rec.id);
        }
      }
    }
    for (const id of destroyedOldFormulas) this.tx.affectedIds.add(id);
    // Пишем перенесённые ячейки
    for (const e of srcEntries) {
      const nr = e.row + dr;
      const nc = e.col + dc;
      const addr = cellName({ row: nr, col: nc });
      if (e.rec.kind === 'formula') {
        this.#touchCell(dstSheet, addr);
        dstSheet.cells.set(addr, e.rec);
        this.formulaLoc.set(e.rec.id, { sheetId: dstSheet.id, addr });
        this.#touchSheet(dstSheet);
      } else {
        this.#touchCell(dstSheet, addr);
        dstSheet.cells.set(addr, e.rec);
        this.#touchSheet(dstSheet);
      }
    }
    dstSheet.indexCache = null;
    srcSheet.indexCache = null;
    // События
    this.#dropEventsInRect(srcSheet, srcRect);
    this.#dropEventsInRect(dstSheet, destRect);
  }

  #opAddSheet(op) {
    if (this.sheetByName(op.name)) throw new BookError('SHEET_EXISTS', `лист ${op.name} уже есть`);
    const sheet = { id: this.#allocSheetId(), name: op.name, cells: new Map(), version: 0, indexCache: null };
    let index;
    if (!('index' in op)) index = this.sheetList.length;
    else if (op.index > this.sheetList.length) index = this.sheetList.length;
    else index = op.index;
    this.sheetList.splice(index, 0, sheet);
    op.index = index;
    this.#forceReferencingSheet(op.name);
  }

  #opRenameSheet(op) {
    const sheet = this.#need(op.sheet);
    if (this.sheetByName(op.name)) throw new BookError('SHEET_EXISTS', `лист ${op.name} уже есть`);
    const oldName = sheet.name;
    const newName = op.name;
    const action = { type: 'renameSheet', from: oldName, to: newName };
    // Формулы переписываем до смены имени листа
    for (const s of this.sheetList) {
      for (const [addr, rec] of [...s.cells]) {
        if (rec.kind !== 'formula') continue;
        const res = rewriteAst(rec.ast, s.name, action);
        if (res.changed) {
          const newRec = { ...rec, ast: res.ast, text: renderFormula(res.ast) };
          this.#setCellRaw(s, addr, newRec);
        }
      }
    }
    // Имена
    for (const [name, meta] of this.nameMap) {
      if (meta && meta.sheet === oldName) {
        this.nameMap.set(name, { sheet: newName, from: { ...meta.from }, to: meta.to ? { ...meta.to } : null });
      }
    }
    sheet.name = newName;
    this.#touchSheet(sheet);
  }

  #opRemoveSheet(op) {
    const sheet = this.#need(op.sheet);
    if (this.sheetList.length === 1) throw new BookError('LAST_SHEET', 'нельзя удалить последний лист');
    const removedName = sheet.name;
    const action = { type: 'removeSheet', sheet: removedName };
    const forcedNames = new Set();
    for (const [name, meta] of this.nameMap) {
      if (meta && meta.sheet === removedName) {
        this.nameMap.set(name, null);
        forcedNames.add(name);
      }
    }
    // Формулы на остальных листах
    for (const s of this.sheetList) {
      if (s.id === sheet.id) continue;
      for (const [addr, rec] of [...s.cells]) {
        if (rec.kind !== 'formula') continue;
        const res = rewriteAst(rec.ast, s.name, action);
        if (res.force) this.tx.forcedIds.add(rec.id);
        if (res.changed) {
          const newRec = { ...rec, ast: res.ast, text: renderFormula(res.ast) };
          this.#setCellRaw(s, addr, newRec);
        }
      }
    }
    this.#forceUsingNames(forcedNames);
    // Снимок состояния до пачки
    const preBatch = this.#snapshotPreBatchCells(sheet);
    this.tx.patch.removedSheets.set(sheet.id, { id: sheet.id, name: removedName, cells: preBatch });
    for (const rec of sheet.cells.values()) {
      if (rec.kind === 'formula') this.formulaLoc.delete(rec.id);
    }
    const idx = this.sheetList.indexOf(sheet);
    this.sheetList.splice(idx, 1);
    // События значений на удалённом листе
    if (this.tx) {
      for (const [key, ev] of [...this.tx.valueEvents]) {
        if (ev.sheetId === sheet.id) this.tx.valueEvents.delete(key);
      }
    }
  }

  #opDefineName(op) {
    const meta = parseNameRef(op.ref, 'VALIDATION', false);
    const old = this.nameMap.has(op.name) ? this.nameMap.get(op.name) : undefined;
    this.nameMap.set(op.name, meta);
    if (old === undefined || !sameNameMeta(old, meta)) {
      this.#forceUsingNames(new Set([op.name]));
    }
  }

  #opRemoveName(op) {
    if (!this.nameMap.has(op.name)) throw new BookError('NO_NAME', `нет имени ${op.name}`);
    this.nameMap.delete(op.name);
    this.#forceUsingNames(new Set([op.name]));
  }

  // ---- финальный пересчёт
  #finalize(tx, ops, actions) {
    // Реестр формул
    const formulaList = [];
    const formulaById = new Map();
    for (const sheet of this.sheetList) {
      for (const [addr, rec] of sheet.cells) {
        if (rec.kind !== 'formula') continue;
        const c = parseCell(addr);
        const item = { id: rec.id, sheet, sheetId: sheet.id, addr, row: c.row, col: c.col, rec };
        formulaList.push(item);
        formulaById.set(rec.id, item);
      }
    }
    // Сбор зависимостей и граф
    const deps = new Map();
    const directDependents = new Map(); // key sheetId\0addr -> Set id
    const rangeDependents = [];
    const formulaKey = (sheetId, addr) => `${sheetId}\0${addr}`;
    const formulaAtKey = new Map();
    for (const f of formulaList) formulaAtKey.set(formulaKey(f.sheetId, f.addr), f.id);
    const addDirectDep = (depId, targetSheetName, row, col) => {
      const targetSheet = this.sheetByName(targetSheetName);
      if (!targetSheet) return null;
      const key = formulaKey(targetSheet.id, cellName({ row, col }));
      const mapKey = `${targetSheet.id}\0${cellName({ row, col })}`;
      let set = directDependents.get(mapKey);
      if (!set) directDependents.set(mapKey, set = new Set());
      set.add(depId);
      return formulaAtKey.get(key) ?? null;
    };
    for (const f of formulaList) {
      const direct = [];
      const ranges = [];
      const namesUsed = new Set();
      const walk = (node) => {
        switch (node.type) {
          case 'ref': {
            const target = node.sheet ?? f.sheet.name;
            if (!this.sheetByName(target)) break;
            const tid = addDirectDep(f.id, target, node.row, node.col);
            if (tid !== null) direct.push(tid);
            break;
          }
          case 'range': {
            const target = node.sheet ?? f.sheet.name;
            const ts = this.sheetByName(target);
            if (!ts) break;
            const rect = { r1: node.from.row, c1: node.from.col, r2: node.to.row, c2: node.to.col };
            rangeDependents.push({ id: f.id, sheetId: ts.id, ...rect });
            this.forEachCellInRect(ts, rect.r1, rect.c1, rect.r2, rect.c2, (addr, row, col, rec) => {
              if (rec.kind === 'formula') {
                direct.push(rec.id);
              }
            });
            break;
          }
          case 'name': {
            namesUsed.add(node.name);
            const meta = this.nameMap.get(node.name);
            if (!meta) break;
            const ts = this.sheetByName(meta.sheet);
            if (!ts) break;
            if (meta.to) {
              const rect = { r1: meta.from.row, c1: meta.from.col, r2: meta.to.row, c2: meta.to.col };
              rangeDependents.push({ id: f.id, sheetId: ts.id, ...rect });
              this.forEachCellInRect(ts, rect.r1, rect.c1, rect.r2, rect.c2, (addr, row, col, rec) => {
                if (rec.kind === 'formula') direct.push(rec.id);
              });
            } else {
              const tid = addDirectDep(f.id, meta.sheet, meta.from.row, meta.from.col);
              if (tid !== null) direct.push(tid);
            }
            break;
          }
          case 'paren': walk(node.inner); break;
          case 'unary': walk(node.arg); break;
          case 'binary': for (const a of node.args) walk(a); break;
          case 'call': for (const a of node.args) walk(a); break;
          default: break;
        }
      };
      walk(f.rec.ast);
      deps.set(f.id, { direct, ranges, namesUsed });
    }
    // SCC Tarjan итеративный
    const n = formulaList.length;
    const idxOfId = new Map();
    formulaList.forEach((f, i) => idxOfId.set(f.id, i));
    const adj = Array.from({ length: n }, () => []);
    for (const f of formulaList) {
      const i = idxOfId.get(f.id);
      const set = new Set();
      const d = deps.get(f.id);
      for (const tid of d.direct) {
        const j = idxOfId.get(tid);
        if (j !== undefined) set.add(j);
      }
      adj[i] = [...set];
    }
    const indexArr = new Array(n).fill(-1);
    const low = new Array(n).fill(0);
    const onstack = new Array(n).fill(false);
    const tarjanStack = [];
    const comps = [];
    let counter = 0;
    for (let start = 0; start < n; start++) {
      if (indexArr[start] !== -1) continue;
      const callStack = [{ v: start, next: 0 }];
      indexArr[start] = low[start] = counter++;
      tarjanStack.push(start);
      onstack[start] = true;
      while (callStack.length) {
        const frame = callStack[callStack.length - 1];
        const v = frame.v;
        if (frame.next < adj[v].length) {
          const w = adj[v][frame.next++];
          if (indexArr[w] === -1) {
            indexArr[w] = low[w] = counter++;
            tarjanStack.push(w);
            onstack[w] = true;
            callStack.push({ v: w, next: 0 });
          } else if (onstack[w]) {
            if (indexArr[w] < low[v]) low[v] = indexArr[w];
          }
        } else {
          callStack.pop();
          if (callStack.length) {
            const p = callStack[callStack.length - 1].v;
            if (low[v] < low[p]) low[p] = low[v];
          }
          if (low[v] === indexArr[v]) {
            const comp = [];
            let w;
            do {
              w = tarjanStack.pop();
              onstack[w] = false;
              comp.push(w);
            } while (w !== v);
            comps.push(comp);
          }
        }
      }
    }
    const cyclicIdx = new Set();
    const cyclicComp = new Map();
    for (const comp of comps) {
      const isCyc = comp.length > 1 || adj[comp[0]].includes(comp[0]);
      for (const i of comp) {
        if (isCyc) cyclicIdx.add(i);
        cyclicComp.set(i, isCyc);
      }
    }
    // Начальные семена
    const pending = new Set();
    for (const id of tx.forcedIds) {
      if (formulaById.has(id)) pending.add(id);
    }
    // Изменения значений обычных ячеек
    for (const ev of tx.valueEvents.values()) {
      const sheet = this.sheetById(ev.sheetId);
      if (!sheet) continue;
      const addr = cellName({ row: ev.row, col: ev.col });
      const rec = sheet.cells.get(addr);
      const newValue = rec ? rec.value : null;
      if (sameValue(ev.oldValue, newValue)) continue;
      const key = formulaKey(sheet.id, addr);
      const directSet = directDependents.get(key);
      if (directSet) for (const id of directSet) pending.add(id);
      for (const rd of rangeDependents) {
        if (rd.sheetId === sheet.id && ev.row >= rd.r1 && ev.row <= rd.r2 && ev.col >= rd.c1 && ev.col <= rd.c2) {
          pending.add(rd.id);
        }
      }
    }
    // Выход из цикла
    for (const f of formulaList) {
      const i = idxOfId.get(f.id);
      const isCyc = cyclicIdx.has(i);
      if (f.rec.cycle && !isCyc) pending.add(f.id);
    }
    const seedDependents = (sheetObj, row, col) => {
      if (!sheetObj) return;
      const addr = cellName({ row, col });
      const key = formulaKey(sheetObj.id, addr);
      const directSet = directDependents.get(key);
      if (directSet) for (const id of directSet) pending.add(id);
      for (const rd of rangeDependents) {
        if (rd.sheetId === sheetObj.id && row >= rd.r1 && row <= rd.r2 && col >= rd.c1 && col <= rd.c2) {
          pending.add(rd.id);
        }
      }
    };
    const evalFormula = (sheetName, ast) => this.evaluator.evalFormula(sheetName, ast);
    // Проход по компонентам (зависимости раньше зависящих)
    for (const comp of comps) {
      const isCyc = comp.length > 1 || adj[comp[0]].includes(comp[0]);
      if (isCyc) {
        for (const i of comp) {
          const f = formulaList[i];
          const sheet = f.sheet;
          const rec = sheet.cells.get(f.addr);
          if (!rec || rec.kind !== 'formula' || rec.id !== f.id) continue;
          const oldVal = rec.value;
          const oldCycle = rec.cycle;
          const cycVal = new CellError('#CYCLE!');
          const changedValue = !sameValue(oldVal, cycVal);
          if (changedValue || !oldCycle || tx.forcedIds.has(f.id)) {
            const newRec = { ...rec, value: cycVal, cycle: true };
            this.#setCellRaw(sheet, f.addr, newRec);
            f.rec = newRec;
            if (tx.forcedIds.has(f.id) || !oldCycle || changedValue) tx.affectedIds.add(f.id);
            if (changedValue) seedDependents(sheet, f.row, f.col);
          }
        }
        continue;
      }
      const i = comp[0];
      const f = formulaList[i];
      if (!pending.has(f.id)) continue;
      const sheet = this.sheetList.find((s) => s.id === f.sheetId);
      if (!sheet) continue;
      const rec = sheet.cells.get(f.addr);
      if (!rec || rec.kind !== 'formula' || rec.id !== f.id) continue;
      const oldVal = rec.value;
      if (this.onEvaluate) this.onEvaluate(sheet.name, f.addr);
      const newVal = evalFormula(sheet.name, rec.ast);
      const newRec = { ...rec, value: newVal, cycle: false };
      this.#setCellRaw(sheet, f.addr, newRec);
      f.rec = newRec;
      tx.affectedIds.add(f.id);
      if (!sameValue(oldVal, newVal)) {
        seedDependents(sheet, f.row, f.col);
      }
    }
    // Undo-семена по координатам до пачки
    const seedMap = new Map();
    for (const id of tx.affectedIds) {
      const loc = tx.beforeLoc.get(id);
      if (!loc) continue;
      const meta = tx.patch.oldMeta.find((m) => m.id === loc.sheetId);
      const sheetName = meta ? meta.name : loc.sheetName;
      const key = `${sheetName}\0${loc.addr}`;
      if (!seedMap.has(key)) seedMap.set(key, [sheetName, loc.addr]);
    }
    const seed = [...seedMap.values()];
    return {
      ops: ops.map((o) => ({ ...o })),
      actions,
      patch: tx.patch,
      seed,
    };
  }

  // ---- отмена и повтор
  #inverseActions(actions) {
    const out = [];
    for (let i = actions.length - 1; i >= 0; i--) {
      const a = actions[i];
      switch (a.op) {
        case 'insertRows': out.push({ op: 'deleteRows', sheet: a.sheet, at: a.at, count: a.count }); break;
        case 'deleteRows': out.push({ op: 'insertRows', sheet: a.sheet, at: a.at, count: a.count }); break;
        case 'insertCols': out.push({ op: 'deleteCols', sheet: a.sheet, at: a.at, count: a.count }); break;
        case 'deleteCols': out.push({ op: 'insertCols', sheet: a.sheet, at: a.at, count: a.count }); break;
        case 'move': {
          const from = parseNameRef(a.from, 'VALIDATION', false);
          const to = parseNameRef(a.to, 'VALIDATION', false);
          const r1 = from.from.row; const c1 = from.from.col;
          const r2 = from.to ? from.to.row : r1; const c2 = from.to ? from.to.col : c1;
          const fromStr = formatMetaNoAbs({ sheet: to.sheet, from: { col: to.from.col, row: to.from.row }, to: { col: to.from.col + (c2 - c1), row: to.from.row + (r2 - r1) } });
          const toStr = formatMetaNoAbs({ sheet: from.sheet, from: { col: c1, row: r1 }, to: null });
          out.push({ op: 'move', from: fromStr, to: toStr });
          break;
        }
        case 'renameSheet': out.push({ op: 'renameSheet', sheet: a.name, name: a.sheet }); break;
        case 'addSheet': out.push({ op: 'removeSheet', sheet: a.name }); break;
        case 'removeSheet': out.push({ op: 'addSheet', name: a.sheet, index: 0 }); break;
        default: break;
      }
    }
    return out;
  }

  undo() {
    if (!this.undoStack.length) throw new BookError('NOTHING_TO_UNDO', 'нечего отменять');
    const entry = this.undoStack.pop();
    const idsPresentBefore = new Set(this.formulaLoc.keys());
    this.#restorePatch(entry.patch);
    // Пересчёт после восстановления
    const tx = {
      patch: null,
      beforeLoc: new Map(),
      forcedIds: new Set(),
      affectedIds: new Set(),
      valueEvents: new Map(),
    };
    this.tx = tx;
    const prevTx = tx; // set active for setCellRaw; patch null touchCell no-op
    try {
      // Семена из координат до отменяемой правки
      for (const [sheetName, addr] of entry.seed) {
        const sheet = this.sheetByName(sheetName);
        if (!sheet) continue;
        const rec = sheet.cells.get(addr);
        if (rec && rec.kind === 'formula') tx.forcedIds.add(rec.id);
      }
      // Формулы, вернувшиеся отменой (их не было до отмены)
      for (const sheet of this.sheetList) {
        for (const [addr, rec] of sheet.cells) {
          if (rec.kind !== 'formula') continue;
          if (!idsPresentBefore.has(rec.id)) tx.forcedIds.add(rec.id);
        }
      }
      this.#recalcOnly(tx);
    } finally {
      this.tx = null;
    }
    this.rev += 1;
    this.timeline.push({ actions: this.#inverseActions(entry.actions) });
    this.redoStack.push({ ops: entry.ops.map((o) => ({ ...o })) });
    return { rev: this.rev };
  }

  redo() {
    if (!this.redoStack.length) throw new BookError('NOTHING_TO_REDO', 'нечего повторять');
    const entry = this.redoStack.pop();
    const ops = entry.ops.map((o) => ({ ...o }));
    const res = this.#applyCanonical(ops, { mode: 'redo' });
    return { rev: res.rev };
  }

  #recalcOnly(tx) {
    // Использует ту же логику графа/пересчёта; для отмены событий значений нет.
    const savedEvents = tx.valueEvents;
    tx.valueEvents = new Map();
    try {
      const dummy = this.#buildAndRecalc(tx, []);
      return dummy;
    } finally {
      tx.valueEvents = savedEvents;
    }
  }

  // Выделенный пересчёт графа (для undo/redo без patch). Повторяет #finalize без опций операций.
  #buildAndRecalc(tx) {
    // Копируем основную часть финализации через внутренний вызов без записи patch
    const formulaList = [];
    const formulaById = new Map();
    for (const sheet of this.sheetList) {
      for (const [addr, rec] of sheet.cells) {
        if (rec.kind !== 'formula') continue;
        const c = parseCell(addr);
        const item = { id: rec.id, sheet, sheetId: sheet.id, addr, row: c.row, col: c.col, rec };
        formulaList.push(item);
        formulaById.set(rec.id, item);
      }
    }
    const formulaKey = (sheetId, addr) => `${sheetId}\0${addr}`;
    const formulaAtKey = new Map();
    for (const f of formulaList) formulaAtKey.set(formulaKey(f.sheetId, f.addr), f.id);
    const directDependents = new Map();
    const rangeDependents = [];
    const deps = new Map();
    for (const f of formulaList) {
      const direct = [];
      const namesUsed = new Set();
      const walk = (node) => {
        switch (node.type) {
          case 'ref': {
            const target = node.sheet ?? f.sheet.name;
            const ts = this.sheetByName(target);
            if (!ts) break;
            const mapKey = `${ts.id}\0${cellName({ row: node.row, col: node.col })}`;
            let set = directDependents.get(mapKey);
            if (!set) directDependents.set(mapKey, set = new Set());
            set.add(f.id);
            const tid = formulaAtKey.get(mapKey);
            if (tid !== undefined) direct.push(tid);
            break;
          }
          case 'range': {
            const target = node.sheet ?? f.sheet.name;
            const ts = this.sheetByName(target);
            if (!ts) break;
            const rect = { r1: node.from.row, c1: node.from.col, r2: node.to.row, c2: node.to.col };
            rangeDependents.push({ id: f.id, sheetId: ts.id, ...rect });
            this.forEachCellInRect(ts, rect.r1, rect.c1, rect.r2, rect.c2, (addr, row, col, rec) => {
              if (rec.kind === 'formula') direct.push(rec.id);
            });
            break;
          }
          case 'name': {
            namesUsed.add(node.name);
            const meta = this.nameMap.get(node.name);
            if (!meta) break;
            const ts = this.sheetByName(meta.sheet);
            if (!ts) break;
            if (meta.to) {
              const rect = { r1: meta.from.row, c1: meta.from.col, r2: meta.to.row, c2: meta.to.col };
              rangeDependents.push({ id: f.id, sheetId: ts.id, ...rect });
              this.forEachCellInRect(ts, rect.r1, rect.c1, rect.r2, rect.c2, (addr, row, col, rec) => {
                if (rec.kind === 'formula') direct.push(rec.id);
              });
            } else {
              const mapKey = `${ts.id}\0${cellName({ row: meta.from.row, col: meta.from.col })}`;
              let set = directDependents.get(mapKey);
              if (!set) directDependents.set(mapKey, set = new Set());
              set.add(f.id);
              const tid = formulaAtKey.get(mapKey);
              if (tid !== undefined) direct.push(tid);
            }
            break;
          }
          case 'paren': walk(node.inner); break;
          case 'unary': walk(node.arg); break;
          case 'binary': for (const a of node.args) walk(a); break;
          case 'call': for (const a of node.args) walk(a); break;
          default: break;
        }
      };
      walk(f.rec.ast);
      deps.set(f.id, direct);
    }
    const n = formulaList.length;
    const idxOfId = new Map();
    formulaList.forEach((f, i) => idxOfId.set(f.id, i));
    const adj = Array.from({ length: n }, () => []);
    for (const f of formulaList) {
      const i = idxOfId.get(f.id);
      const set = new Set();
      for (const tid of deps.get(f.id)) {
        const j = idxOfId.get(tid);
        if (j !== undefined) set.add(j);
      }
      adj[i] = [...set];
    }
    const indexArr = new Array(n).fill(-1);
    const low = new Array(n).fill(0);
    const onstack = new Array(n).fill(false);
    const stack = [];
    const comps = [];
    let counter = 0;
    for (let start = 0; start < n; start++) {
      if (indexArr[start] !== -1) continue;
      const callStack = [{ v: start, next: 0 }];
      indexArr[start] = low[start] = counter++;
      stack.push(start);
      onstack[start] = true;
      while (callStack.length) {
        const frame = callStack[callStack.length - 1];
        const v = frame.v;
        if (frame.next < adj[v].length) {
          const w = adj[v][frame.next++];
          if (indexArr[w] === -1) {
            indexArr[w] = low[w] = counter++;
            stack.push(w);
            onstack[w] = true;
            callStack.push({ v: w, next: 0 });
          } else if (onstack[w]) {
            if (indexArr[w] < low[v]) low[v] = indexArr[w];
          }
        } else {
          callStack.pop();
          if (callStack.length) {
            const p = callStack[callStack.length - 1].v;
            if (low[v] < low[p]) low[p] = low[v];
          }
          if (low[v] === indexArr[v]) {
            const comp = [];
            let w;
            do {
              w = stack.pop();
              onstack[w] = false;
              comp.push(w);
            } while (w !== v);
            comps.push(comp);
          }
        }
      }
    }
    const cyclicFlag = new Set();
    for (const comp of comps) {
      if (comp.length > 1 || adj[comp[0]].includes(comp[0])) {
        for (const i of comp) cyclicFlag.add(i);
      }
    }
    const pending = new Set(tx.forcedIds);
    const seedDependents = (sheetObj, row, col) => {
      if (!sheetObj) return;
      const addr = cellName({ row, col });
      const key = formulaKey(sheetObj.id, addr);
      const directSet = directDependents.get(key);
      if (directSet) for (const id of directSet) pending.add(id);
      for (const rd of rangeDependents) {
        if (rd.sheetId === sheetObj.id && row >= rd.r1 && row <= rd.r2 && col >= rd.c1 && col <= rd.c2) pending.add(rd.id);
      }
    };
    for (const f of formulaList) {
      const i = idxOfId.get(f.id);
      const isCyc = cyclicFlag.has(i);
      if (f.rec.cycle && !isCyc) pending.add(f.id);
    }
    for (const comp of comps) {
      const isCyc = comp.length > 1 || adj[comp[0]].includes(comp[0]);
      if (isCyc) {
        for (const i of comp) {
          const f = formulaList[i];
          const rec = f.sheet.cells.get(f.addr);
          if (!rec || rec.kind !== 'formula' || rec.id !== f.id) continue;
          const oldVal = rec.value;
          const cycVal = new CellError('#CYCLE!');
          if (!sameValue(oldVal, cycVal) || !rec.cycle) {
            const newRec = { ...rec, value: cycVal, cycle: true };
            this.#setCellRaw(f.sheet, f.addr, newRec);
            if (!sameValue(oldVal, cycVal)) seedDependents(f.sheet, f.row, f.col);
          }
        }
        continue;
      }
      const f = formulaList[comp[0]];
      if (!pending.has(f.id)) continue;
      const sheet = this.sheetByName(f.sheet.name);
      if (!sheet) continue;
      const rec = sheet.cells.get(f.addr);
      if (!rec) continue;
      const oldVal = rec.value;
      if (this.onEvaluate) this.onEvaluate(sheet.name, f.addr);
      const newVal = this.evaluator.evalFormula(sheet.name, rec.ast);
      const newRec = { ...rec, value: newVal, cycle: false };
      this.#setCellRaw(sheet, f.addr, newRec);
      if (!sameValue(oldVal, newVal)) seedDependents(sheet, f.row, f.col);
    }
  }

  // ---- сохранение / загрузка
  save(file) {
    writeBookFile(file, this);
  }

  exportHistory() {
    const ids = [];
    for (const sheet of this.sheetList) {
      const entries = [];
      for (const [addr, rec] of sheet.cells) {
        if (rec.kind === 'formula') entries.push([addr, rec.id]);
      }
      entries.sort((a, b) => compareCells(a[0], b[0]));
      for (const [addr, id] of entries) ids.push([sheet.name, addr, id]);
    }
    const sheetIds = this.sheetList.map((s) => [s.name, s.id]);
    const encodeRec = (rec) => {
      if (!rec) return null;
      if (rec.kind === 'value') {
        return { k: 'v', input: rec.input, type: typeOf(rec.value), value: valueToJson(rec.value) };
      }
      return {
        k: 'f', id: rec.id, text: rec.text, cycle: rec.cycle,
        type: typeOf(rec.value), value: valueToJson(rec.value),
      };
    };
    const encodePatch = (patch) => {
      const cells = {};
      const idsSorted = [...patch.cells.keys()].sort((a, b) => a - b);
      for (const sid of idsSorted) {
        const m = patch.cells.get(sid);
        const obj = {};
        for (const addr of [...m.keys()].sort(compareCodePoints)) {
          obj[addr] = encodeRec(m.get(addr));
        }
        cells[String(sid)] = obj;
      }
      const removed = [];
      for (const [sid, s] of [...patch.removedSheets].sort((a, b) => a[0] - b[0])) {
        const cellsObj = {};
        for (const addr of [...s.cells.keys()].sort(compareCodePoints)) {
          cellsObj[addr] = encodeRec(s.cells.get(addr));
        }
        removed.push({ id: sid, name: s.name, cells: cellsObj });
      }
      const names = {};
      for (const name of [...patch.namesBefore.keys()].sort(compareCodePoints)) {
        const meta = patch.namesBefore.get(name);
        names[name] = formatMetaStored(meta);
      }
      return {
        oldMeta: patch.oldMeta.map((m) => [m.id, m.name]),
        cells,
        removed,
        names,
        nextFormulaId: patch.nextFormulaId,
        nextSheetId: patch.nextSheetId,
      };
    };
    return {
      ids,
      sheetIds,
      nextFormulaId: this.nextFormulaId,
      nextSheetId: this.nextSheetId,
      revs: this.timeline.map((t) => ({ actions: t.actions })),
      undo: this.undoStack.map((e) => ({
        ops: e.ops,
        actions: e.actions,
        seed: e.seed,
        patch: encodePatch(e.patch),
      })),
      redo: this.redoStack.map((e) => ({ ops: e.ops })),
    };
  }

  importHistory(h) {
    const decodeValue = (recData) => {
      if (recData === null) return undefined;
      const val = valueFromStored(recData.type ?? 'empty', recData.value ?? null, 'BAD_FILE');
      if (recData.k === 'v') {
        return { kind: 'value', value: val, input: recData.input };
      }
      if (recData.k === 'f') {
        const ast = parse(recData.text);
        return { kind: 'formula', id: recData.id, text: recData.text, ast, value: val, cycle: !!recData.cycle };
      }
      const err = new Error('неверный формат истории');
      err.code = 'BAD_FILE';
      err.isBookError = true;
      throw err;
    };
    const decodePatch = (p) => {
      const cells = new Map();
      for (const sidStr of Object.keys(p.cells ?? {})) {
        const sid = Number(sidStr);
        const m = new Map();
        for (const [addr, rec] of Object.entries(p.cells[sidStr])) {
          m.set(addr, decodeValue(rec));
        }
        cells.set(sid, m);
      }
      const removedSheets = new Map();
      for (const r of p.removed ?? []) {
        const m = new Map();
        for (const [addr, rec] of Object.entries(r.cells ?? {})) {
          m.set(addr, decodeValue(rec));
        }
        removedSheets.set(r.id, { id: r.id, name: r.name, cells: m });
      }
      const namesBefore = new Map();
      for (const [name, ref] of Object.entries(p.names ?? {})) {
        namesBefore.set(name, parseNameRef(ref, 'BAD_FILE', true));
      }
      return {
        oldMeta: (p.oldMeta ?? []).map(([id, name]) => ({ id, name })),
        cells,
        removedSheets,
        namesBefore,
        nextFormulaId: p.nextFormulaId,
        nextSheetId: p.nextSheetId,
      };
    };
    if (h.sheetIds) {
      for (const s of this.sheetList) {
        const found = h.sheetIds.find(([name]) => name === s.name);
        if (found) s.id = found[1];
      }
    }
    if (h.ids) {
      for (const sheet of this.sheetList) {
        for (const [addr, rec] of sheet.cells) {
          if (rec.kind !== 'formula') continue;
          const found = h.ids.find(([sn, a]) => sn === sheet.name && a === addr);
          if (found) rec.id = found[2];
        }
      }
    }
    this.nextFormulaId = h.nextFormulaId ?? 1;
    this.nextSheetId = h.nextSheetId ?? 1;
    this.timeline = (h.revs ?? []).map((r) => ({ actions: r.actions ?? [] }));
    this.undoStack = (h.undo ?? []).map((e) => ({
      ops: e.ops,
      actions: e.actions ?? [],
      seed: e.seed ?? [],
      patch: decodePatch(e.patch),
    }));
    this.redoStack = (h.redo ?? []).map((e) => ({ ops: e.ops }));
    this.#rebuildFormulaLoc();
  }
}

export function createBook(options = {}) {
  return new Book(options);
}

export function openBook(file, options = {}) {
  const book = new Book(options);
  readBookFile(file, book);
  return book;
}
