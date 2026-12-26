import {
  cellKey,
  cellName,
  formatRef,
  MAX_COL,
  MAX_ROW,
  parseAddress,
} from './address.js';
import { compareCodePoints } from './decimal.js';
import { BookError } from './errors.js';
import { CalcEngine } from './evaluator.js';
import { batchForwardTransforms, batchInverseTransforms, rebaseOps } from './history.js';
import { normalizeOp, STRUCTURAL_OPS, toPublicOp } from './ops.js';
import { extractDeps, formatFormula, parse } from './parser.js';
import { rewriteAst, rewriteNameRef } from './rewrite.js';
import { Sheet } from './sheet.js';
import { readBookFile, writeFileV2 } from './storage.js';
import {
  displayValue,
  EMPTY,
  parseLiteralInput,
  toPublicValue,
  valuesEqual,
} from './values.js';

export function createCell(sheet, r, c, input, preParsedAst = null) {
  const addr = cellName({ row: r, col: c });
  const key = cellKey(r, c);
  if (input[0] === '=') {
    const ast = preParsedAst ?? parse(input);
    const canon = preParsedAst ? input : formatFormula(ast);
    return {
      sheet,
      r,
      c,
      key,
      addr,
      input: canon,
      ast,
      deps: extractDeps(ast, sheet.name),
      val: EMPTY,
      inCycle: false,
      _indexedDeps: null,
    };
  }
  const val = parseLiteralInput(input);
  return {
    sheet,
    r,
    c,
    key,
    addr,
    input,
    ast: null,
    deps: null,
    val,
    inCycle: false,
    _indexedDeps: null,
  };
}

function refRect(ref) {
  if (ref.kind === 'cell') {
    return { sheet: ref.sheet, r1: ref.r, c1: ref.c, r2: ref.r, c2: ref.c };
  }
  return { sheet: ref.sheet, r1: ref.r1, c1: ref.c1, r2: ref.r2, c2: ref.c2 };
}

/**
 * Книга электронной таблицы (разделы 1, 4, 5, 6).
 */
export class Book {
  constructor(options = {}) {
    if (options !== undefined && (typeof options !== 'object' || options === null)) {
      throw new BookError('VALIDATION', 'options должен быть объектом');
    }
    const onEvaluate = options?.onEvaluate;
    this._sheets = [new Sheet('Sheet1')];
    this._sheetMap = new Map([['Sheet1', this._sheets[0]]]);
    this._names = new Map();
    this._onEvaluate = typeof onEvaluate === 'function' ? onEvaluate : null;
    this.rev = 0;
    this._revLog = [];
    this._undoStack = [];
    this._redoStack = [];
    this._engine = new CalcEngine({
      getSheet: (name) => this._sheetMap.get(name),
      allSheets: () => this._sheets,
      allNameEntries: () => this._names.entries(),
      onEvaluate: this._onEvaluate,
    });
  }

  // ---- чтение

  sheets() {
    return this._sheets.map((s) => s.name);
  }

  names() {
    return Array.from(this._names.keys())
      .sort(compareCodePoints)
      .map((name) => ({ name, ref: this._names.get(name) }));
  }

  display(at) {
    const { sheet, r, c } = parseAddress(at);
    const s = this._need(sheet);
    const cell = s.get(r, c);
    return displayValue(cell ? cell.val : EMPTY);
  }

  get(at) {
    const { sheet, r, c } = parseAddress(at);
    const s = this._need(sheet);
    const cell = s.get(r, c);
    if (!cell) return { input: '', type: 'empty', value: null };
    return {
      input: cell.input,
      type: cell.val.type,
      value: toPublicValue(cell.val),
    };
  }

  cells(sheetName) {
    if (typeof sheetName !== 'string') throw new BookError('VALIDATION', 'имя листа должно быть строкой');
    const s = this._need(sheetName);
    const out = [];
    for (const cell of s.iterAll()) {
      out.push({
        at: cell.addr,
        input: cell.input,
        type: cell.val.type,
        value: toPublicValue(cell.val),
        text: displayValue(cell.val),
      });
    }
    return out;
  }

  // ---- правка

  apply(opsOrOp, options = {}) {
    if (options !== undefined && (typeof options !== 'object' || options === null)) {
      throw new BookError('VALIDATION', 'options должен быть объектом');
    }

    const base = options?.base === undefined ? this.rev : options.base;
    if (typeof base !== 'number' || !Number.isInteger(base) || base < 0 || base > this.rev) {
      throw new BookError('BAD_BASE', `неверная базовая ревизия: ${base}`);
    }

    const rawList = Array.isArray(opsOrOp) ? opsOrOp : [opsOrOp];
    if (rawList.length === 0) {
      throw new BookError('VALIDATION', 'пустая пачка операций');
    }

    let normOps = rawList.map((raw) => normalizeOp(raw));

    if (base < this.rev) {
      if (normOps.length > 1 && normOps.some((o) => STRUCTURAL_OPS.has(o.op))) {
        throw new BookError('STALE_BASE', 'пачка со структурной операцией на устаревшей ревизии');
      }
      normOps = rebaseOps(normOps, this._revLog, base);
    }

    const ctx = this._newBatchCtx();
    const executedDeltas = [];
    const rollbackStash = [];
    const appliedPublicOps = [];

    try {
      for (const op of normOps) {
        const stash = {};
        const delta = this._executeOp(op, ctx, stash);
        executedDeltas.push(delta);
        rollbackStash.push(stash);
        appliedPublicOps.push(toPublicOp(op));
      }
    } catch (err) {
      const rollbackCtx = this._newBatchCtx();
      for (let i = executedDeltas.length - 1; i >= 0; i--) {
        this._undoDelta(executedDeltas[i], rollbackCtx, rollbackStash[i]);
      }
      this._engine.rebuildIndex();
      throw err;
    }

    this._finalizeBatch(ctx);
    this.rev++;
    this._revLog.push(batchForwardTransforms(normOps));
    this._undoStack.push({ forwardOps: appliedPublicOps, deltas: executedDeltas });
    this._redoStack.length = 0;

    return { rev: this.rev, ops: appliedPublicOps.map((o) => ({ ...o })) };
  }

  undo() {
    if (this._undoStack.length === 0) {
      throw new BookError('NOTHING_TO_UNDO', 'нечего отменять');
    }
    const commit = this._undoStack.pop();
    const ctx = this._newBatchCtx();
    for (let i = commit.deltas.length - 1; i >= 0; i--) {
      this._undoDelta(commit.deltas[i], ctx);
    }
    this._finalizeBatch(ctx);
    const normForward = commit.forwardOps.map((raw) => normalizeOp(raw));
    this.rev++;
    this._revLog.push(batchInverseTransforms(normForward));
    this._redoStack.push(commit);
    return { rev: this.rev };
  }

  redo() {
    if (this._redoStack.length === 0) {
      throw new BookError('NOTHING_TO_REDO', 'нечего повторять');
    }
    const commit = this._redoStack.pop();
    const normOps = commit.forwardOps.map((raw) => normalizeOp(raw));
    const ctx = this._newBatchCtx();
    const deltas = [];
    for (const op of normOps) {
      deltas.push(this._executeOp(op, ctx));
    }
    this._finalizeBatch(ctx);
    this.rev++;
    this._revLog.push(batchForwardTransforms(normOps));
    this._undoStack.push({ forwardOps: commit.forwardOps, deltas });
    return { rev: this.rev };
  }

  // ---- внутреннее исполнение операций и дельт (используется также в этапе 4)

  _newBatchCtx() {
    return {
      directDirty: new Set(),
      touchedValues: new Map(), // `${sheet}\0${key}` -> { sheet, r, c, preVal }
      preValues: new Map(), // CellRecord -> preVal
      dirtyNames: new Set(),
      appearedSheets: new Set(),
      extraValueChanged: [], // [{ sheet, r, c }] для ячеек, удалённых/перенесённых
      needIndexRebuild: false,
    };
  }

  _recordTouch(ctx, sheetName, r, c, existingCell) {
    const tKey = `${sheetName}\0${cellKey(r, c)}`;
    if (!ctx.touchedValues.has(tKey)) {
      ctx.touchedValues.set(tKey, { sheet: sheetName, r, c, preVal: existingCell ? existingCell.val : EMPTY });
    }
    return ctx.touchedValues.get(tKey).preVal;
  }

  _shiftTouchedForAxis(ctx, sheetName, axis, at, delta) {
    const next = new Map();
    for (const [k, entry] of ctx.touchedValues) {
      if (entry.sheet !== sheetName) {
        next.set(k, entry);
        continue;
      }
      const coord = axis === 'row' ? entry.r : entry.c;
      if (coord < at) {
        next.set(k, entry);
      } else if (delta > 0) {
        const nc = coord + delta;
        const updated = axis === 'row'
          ? { ...entry, r: nc }
          : { ...entry, c: nc };
        next.set(`${updated.sheet}\0${cellKey(updated.r, updated.c)}`, updated);
      } else if (coord >= at - delta) {
        const nc = coord + delta;
        const updated = axis === 'row'
          ? { ...entry, r: nc }
          : { ...entry, c: nc };
        next.set(`${updated.sheet}\0${cellKey(updated.r, updated.c)}`, updated);
      }
      // Иначе ячейка была удалена
    }
    ctx.touchedValues = next;
  }

  _renameTouchedSheet(ctx, oldName, newName) {
    const next = new Map();
    for (const [k, entry] of ctx.touchedValues) {
      if (entry.sheet === oldName) {
        const updated = { ...entry, sheet: newName };
        next.set(`${newName}\0${cellKey(updated.r, updated.c)}`, updated);
      } else {
        next.set(k, entry);
      }
    }
    ctx.touchedValues = next;
  }

  _ensureIndexFresh(ctx) {
    if (ctx.needIndexRebuild) {
      this._engine.rebuildIndex();
      ctx.needIndexRebuild = false;
    }
  }

  _executeOp(op, ctx, stash = null) {
    switch (op.op) {
      case 'set':
        return this._execSet(op, ctx, stash);
      case 'insertRows':
        return this._execShiftAxis('row', op.sheet, op.at, op.count, ctx, stash);
      case 'deleteRows':
        return this._execShiftAxis('row', op.sheet, op.at, -op.count, ctx, stash);
      case 'insertCols':
        return this._execShiftAxis('col', op.sheet, op.at, op.count, ctx, stash);
      case 'deleteCols':
        return this._execShiftAxis('col', op.sheet, op.at, -op.count, ctx, stash);
      case 'copy':
        return this._execCopy(op, ctx, stash);
      case 'move':
        return this._execMove(op, ctx, stash);
      case 'addSheet':
        return this._execAddSheet(op, ctx, stash);
      case 'renameSheet':
        return this._execRenameSheet(op, ctx, stash);
      case 'removeSheet':
        return this._execRemoveSheet(op, ctx, stash);
      case 'defineName':
        return this._execDefineName(op, ctx);
      case 'removeName':
        return this._execRemoveName(op, ctx);
      default:
        throw new BookError('VALIDATION', `неизвестная операция: ${op.op}`);
    }
  }

  _execSet(op, ctx, stash) {
    const { sheet, r, c } = op.atRef;
    const s = this._need(sheet);
    const prev = s.get(r, c);
    const preVal = this._recordTouch(ctx, sheet, r, c, prev);
    const prevInput = prev ? prev.input : null;
    const prevInCycle = prev ? prev.inCycle : false;
    if (stash) stash.prevCell = prev ?? null;

    if (prev && prev.ast) this._engine.unregisterFormula(prev);

    if (op.input === '') {
      s.delete(r, c);
      if (prevInCycle) ctx.extraValueChanged.push({ sheet, r, c });
    } else {
      const cell = createCell(s, r, c, op.input, op.ast);
      s.setCell(cell);
      if (cell.ast) {
        if (!ctx.needIndexRebuild) this._engine.registerFormula(cell);
        ctx.directDirty.add(cell);
        ctx.preValues.set(cell, preVal);
      } else if (prevInCycle) {
        ctx.extraValueChanged.push({ sheet, r, c });
      }
    }
    return { op: 'set', sheet, r, c, prevInput };
  }

  _execShiftAxis(axis, sheetName, at, delta, ctx, stash) {
    const target = this._need(sheetName);
    const maxBound = axis === 'row' ? MAX_ROW : MAX_COL;

    if (delta > 0) {
      for (const cell of target.cells.values()) {
        const coord = axis === 'row' ? cell.r : cell.c;
        if (coord >= at && coord + delta > maxBound) {
          throw new BookError('LIMIT', 'ячейки выходят за край листа при вставке');
        }
      }
    }

    const transform = delta > 0
      ? { op: axis === 'row' ? 'insertRows' : 'insertCols', sheet: sheetName, at, count: delta }
      : { op: axis === 'row' ? 'deleteRows' : 'deleteCols', sheet: sheetName, at, count: -delta };

    const patchedFormulas = [];
    const patchedNames = [];
    const deletedCells = [];
    if (stash) {
      stash.deletedCellObjs = [];
      stash.patchedCellObjs = [];
    }

    if (delta < 0) {
      const delEnd = at - delta - 1;
      for (const cell of target.cells.values()) {
        const coord = axis === 'row' ? cell.r : cell.c;
        if (coord >= at && coord <= delEnd) {
          deletedCells.push([cell.r, cell.c, cell.input]);
          if (stash) stash.deletedCellObjs.push(cell);
        }
      }
    }

    for (const sh of this._sheets) {
      for (const cell of sh.formulas) {
        if (delta < 0 && sh === target) {
          const coord = axis === 'row' ? cell.r : cell.c;
          if (coord >= at && coord <= at - delta - 1) continue;
        }
        const res = rewriteAst(cell.ast, sh.name, sh.name, transform);
        if (res.changed) {
          if (res.destructive) {
            patchedFormulas.push([sh.name, cell.r, cell.c, cell.input]);
            if (stash) stash.patchedCellObjs.push({ cell, ast: cell.ast, input: cell.input, deps: cell.deps });
          }
          cell.ast = res.ast;
          cell.input = formatFormula(cell.ast);
          cell.deps = extractDeps(cell.ast, sh.name);
        }
        if (res.becameRefErr || res.sizeChanged) {
          ctx.directDirty.add(cell);
        }
      }
    }

    for (const [name, refStr] of this._names) {
      const res = rewriteNameRef(refStr, transform);
      if (res.changed) {
        if (res.destructive) patchedNames.push([name, refStr]);
        this._names.set(name, res.refStr);
      }
      if (res.becameRefErr || res.sizeChanged) {
        ctx.dirtyNames.add(name);
      }
    }

    const survived = [];
    for (const cell of target.cells.values()) {
      const coord = axis === 'row' ? cell.r : cell.c;
      if (coord < at) {
        survived.push(cell);
      } else if (delta > 0) {
        if (axis === 'row') cell.r += delta;
        else cell.c += delta;
        survived.push(cell);
      } else if (coord >= at - delta) {
        if (axis === 'row') cell.r += delta;
        else cell.c += delta;
        survived.push(cell);
      }
    }
    target.rebuildFromList(survived);
    this._shiftTouchedForAxis(ctx, sheetName, axis, at, delta);
    ctx.needIndexRebuild = true;

    return {
      op: transform.op,
      axis,
      sheet: sheetName,
      at,
      count: Math.abs(delta),
      deletedCells,
      patchedFormulas,
      patchedNames,
    };
  }

  _execCopy(op, ctx, stash) {
    const from = refRect(op.fromRef);
    const fromSheet = this._need(from.sheet);
    const toSheet = this._need(op.toRef.sheet);
    const h = from.r2 - from.r1;
    const w = from.c2 - from.c1;
    const tr1 = op.toRef.r;
    const tc1 = op.toRef.c;
    const tr2 = tr1 + h;
    const tc2 = tc1 + w;
    if (tr2 > MAX_ROW || tc2 > MAX_COL) {
      throw new BookError('LIMIT', 'область копирования выходит за край листа');
    }

    this._ensureIndexFresh(ctx);
    this._engine.collectDependentsOfRect(toSheet.name, tr1, tc1, tr2, tc2, ctx.directDirty);

    const dr = tr1 - from.r1;
    const dc = tc1 - from.c1;
    const copyTransform = { op: 'copy', dr, dc };

    const srcEntries = [];
    for (const cell of fromSheet.iterRange(from.r1, from.c1, from.r2, from.c2)) {
      let newInput = cell.input;
      let newAst = null;
      if (cell.ast) {
        const res = rewriteAst(cell.ast, fromSheet.name, toSheet.name, copyTransform);
        newAst = res.ast;
        newInput = formatFormula(newAst);
      }
      srcEntries.push({ r: cell.r + dr, c: cell.c + dc, input: newInput, ast: newAst });
    }

    const prevDestMap = new Map();
    const prevCellObjs = stash ? new Map() : null;
    const toRemove = Array.from(toSheet.iterRange(tr1, tc1, tr2, tc2));
    for (const cell of toRemove) {
      this._recordTouch(ctx, toSheet.name, cell.r, cell.c, cell);
      prevDestMap.set(cell.key, [cell.r, cell.c, cell.input]);
      if (prevCellObjs) prevCellObjs.set(cell.key, cell);
      if (cell.ast) this._engine.unregisterFormula(cell);
      toSheet.delete(cell.r, cell.c);
    }

    for (const entry of srcEntries) {
      const k = cellKey(entry.r, entry.c);
      if (!prevDestMap.has(k)) {
        this._recordTouch(ctx, toSheet.name, entry.r, entry.c, undefined);
        prevDestMap.set(k, [entry.r, entry.c, null]);
        if (prevCellObjs) prevCellObjs.set(k, null);
      }
      const preVal = ctx.touchedValues.get(`${toSheet.name}\0${k}`).preVal;
      const cell = createCell(toSheet, entry.r, entry.c, entry.input, entry.ast);
      toSheet.setCell(cell);
      if (cell.ast) {
        this._engine.registerFormula(cell);
        ctx.directDirty.add(cell);
        ctx.preValues.set(cell, preVal);
      }
    }

    if (stash) stash.prevCellObjs = prevCellObjs;
    return {
      op: 'copy',
      toSheet: toSheet.name,
      prevDestCells: Array.from(prevDestMap.values()),
    };
  }

  _execMove(op, ctx, stash) {
    const from = refRect(op.fromRef);
    const fromSheet = this._need(from.sheet);
    const toSheet = this._need(op.toRef.sheet);
    const h = from.r2 - from.r1;
    const w = from.c2 - from.c1;
    const tr1 = op.toRef.r;
    const tc1 = op.toRef.c;
    const tr2 = tr1 + h;
    const tc2 = tc1 + w;
    if (tr2 > MAX_ROW || tc2 > MAX_COL) {
      throw new BookError('LIMIT', 'область переноса выходит за край листа');
    }

    this._ensureIndexFresh(ctx);
    this._engine.collectDependentsOfRect(fromSheet.name, from.r1, from.c1, from.r2, from.c2, ctx.directDirty);
    this._engine.collectDependentsOfRect(toSheet.name, tr1, tc1, tr2, tc2, ctx.directDirty);

    const dr = tr1 - from.r1;
    const dc = tc1 - from.c1;
    const transform = {
      op: 'move',
      from: { sheet: fromSheet.name, r1: from.r1, c1: from.c1, r2: from.r2, c2: from.c2 },
      to: { sheet: toSheet.name, r: tr1, c: tc1 },
    };

    const srcCells = Array.from(fromSheet.iterRange(from.r1, from.c1, from.r2, from.c2));
    const srcSet = new Set(srcCells);
    const overwrittenCells = [];
    if (stash) {
      stash.overwrittenCellObjs = [];
      stash.patchedCellObjs = [];
    }
    for (const cell of Array.from(toSheet.iterRange(tr1, tc1, tr2, tc2))) {
      if (!srcSet.has(cell)) {
        overwrittenCells.push([cell.r, cell.c, cell.input]);
        if (stash) stash.overwrittenCellObjs.push(cell);
        toSheet.delete(cell.r, cell.c);
      }
    }
    for (const cell of srcCells) {
      fromSheet.delete(cell.r, cell.c);
    }

    const patchedFormulas = [];
    for (const sh of this._sheets) {
      for (const cell of sh.formulas) {
        const res = rewriteAst(cell.ast, sh.name, sh.name, transform);
        if (res.changed) {
          if (res.destructive) {
            patchedFormulas.push([sh.name, cell.r, cell.c, cell.input]);
            if (stash) stash.patchedCellObjs.push({ cell, ast: cell.ast, input: cell.input, deps: cell.deps });
          }
          cell.ast = res.ast;
          cell.input = formatFormula(cell.ast);
          cell.deps = extractDeps(cell.ast, sh.name);
        }
        if (res.becameRefErr || res.sizeChanged) ctx.directDirty.add(cell);
      }
    }

    for (const cell of srcCells) {
      const oldR = cell.r;
      const oldC = cell.c;
      if (cell.ast) {
        const res = rewriteAst(cell.ast, fromSheet.name, toSheet.name, transform);
        if (res.changed) {
          if (res.destructive) {
            patchedFormulas.push([fromSheet.name, oldR, oldC, cell.input]);
            if (stash) stash.patchedCellObjs.push({ cell, ast: cell.ast, input: cell.input, deps: cell.deps });
          }
          cell.ast = res.ast;
          cell.input = formatFormula(cell.ast);
        }
        cell.deps = extractDeps(cell.ast, toSheet.name);
        ctx.directDirty.add(cell);
      }
      cell.sheet = toSheet;
      cell.r = oldR + dr;
      cell.c = oldC + dc;
      cell.key = cellKey(cell.r, cell.c);
      cell.addr = cellName({ row: cell.r, col: cell.c });
      toSheet.setCell(cell);
    }

    const patchedNames = [];
    for (const [name, refStr] of this._names) {
      const res = rewriteNameRef(refStr, transform);
      if (res.changed) {
        if (res.destructive) patchedNames.push([name, refStr]);
        this._names.set(name, res.refStr);
      }
      if (res.becameRefErr || res.sizeChanged) ctx.dirtyNames.add(name);
    }

    ctx.needIndexRebuild = true;
    return {
      op: 'move',
      from: transform.from,
      to: { sheet: toSheet.name, r1: tr1, c1: tc1, r2: tr2, c2: tc2 },
      overwrittenCells,
      patchedFormulas,
      patchedNames,
    };
  }

  _execAddSheet(op, ctx) {
    if (this._sheetMap.has(op.name)) {
      throw new BookError('SHEET_EXISTS', `лист ${op.name} уже есть`);
    }
    const s = new Sheet(op.name);
    const idx = op.index === undefined ? this._sheets.length : Math.min(op.index, this._sheets.length);
    this._sheets.splice(idx, 0, s);
    this._sheetMap.set(op.name, s);
    ctx.appearedSheets.add(op.name);
    return { op: 'addSheet', name: op.name, index: idx };
  }

  _execRenameSheet(op, ctx, stash = null) {
    const s = this._need(op.sheet);
    if (this._sheetMap.has(op.name)) {
      throw new BookError('SHEET_EXISTS', `лист ${op.name} уже есть`);
    }
    this._ensureIndexFresh(ctx);
    const waiting = this._engine.sheetRefDeps.get(op.name);
    const preExistingTargetFormulas = [];
    if (stash) stash.patchedCellObjs = [];
    if (waiting) {
      for (const cell of waiting) {
        ctx.directDirty.add(cell);
        preExistingTargetFormulas.push([cell.sheet.name, cell.r, cell.c, cell.input]);
        if (stash) stash.patchedCellObjs.push({ cell, ast: cell.ast, input: cell.input, deps: cell.deps });
      }
    }

    const transform = { op: 'renameSheet', sheet: op.sheet, name: op.name };
    this._sheetMap.delete(op.sheet);
    s.name = op.name;
    this._sheetMap.set(op.name, s);

    for (const sh of this._sheets) {
      for (const cell of sh.formulas) {
        const res = rewriteAst(cell.ast, sh.name, sh.name, transform);
        if (res.changed) {
          cell.ast = res.ast;
          cell.input = formatFormula(cell.ast);
        }
        cell.deps = extractDeps(cell.ast, sh.name);
      }
    }
    for (const [name, refStr] of this._names) {
      const res = rewriteNameRef(refStr, transform);
      if (res.changed) this._names.set(name, res.refStr);
    }

    this._renameTouchedSheet(ctx, op.sheet, op.name);
    ctx.needIndexRebuild = true;
    return { op: 'renameSheet', from: op.sheet, to: op.name, preExistingTargetFormulas };
  }

  _execRemoveSheet(op, ctx, stash) {
    const s = this._need(op.sheet);
    if (this._sheets.length === 1) {
      throw new BookError('LAST_SHEET', 'нельзя удалить единственный лист');
    }
    const index = this._sheets.indexOf(s);
    const savedCells = Array.from(s.iterAll()).map((cell) => [cell.r, cell.c, cell.input]);
    if (stash) {
      stash.removedSheetObj = s;
      stash.patchedCellObjs = [];
    }

    this._sheets.splice(index, 1);
    this._sheetMap.delete(op.sheet);

    const transform = { op: 'removeSheet', sheet: op.sheet };
    const patchedFormulas = [];
    for (const sh of this._sheets) {
      for (const cell of sh.formulas) {
        const res = rewriteAst(cell.ast, sh.name, sh.name, transform);
        if (res.changed) {
          patchedFormulas.push([sh.name, cell.r, cell.c, cell.input]);
          if (stash) stash.patchedCellObjs.push({ cell, ast: cell.ast, input: cell.input, deps: cell.deps });
          cell.ast = res.ast;
          cell.input = formatFormula(cell.ast);
          cell.deps = extractDeps(cell.ast, sh.name);
          ctx.directDirty.add(cell);
        }
      }
    }
    const patchedNames = [];
    for (const [name, refStr] of this._names) {
      const res = rewriteNameRef(refStr, transform);
      if (res.changed) {
        patchedNames.push([name, refStr]);
        this._names.set(name, res.refStr);
        ctx.dirtyNames.add(name);
      }
    }

    ctx.needIndexRebuild = true;
    return { op: 'removeSheet', name: op.sheet, index, cells: savedCells, patchedFormulas, patchedNames };
  }

  _execDefineName(op, ctx) {
    this._need(op.ref.sheet);
    const prevRef = this._names.get(op.name) ?? null;
    const refStr = formatRef(op.ref, { forceDollar: true });
    this._names.set(op.name, refStr);
    if (!ctx.needIndexRebuild) this._engine.updateNameCache(op.name, refStr);
    ctx.dirtyNames.add(op.name);
    return { op: 'defineName', name: op.name, prevRef };
  }

  _execRemoveName(op, ctx) {
    if (!this._names.has(op.name)) {
      throw new BookError('NO_NAME', `нет имени ${op.name}`);
    }
    const prevRef = this._names.get(op.name);
    this._names.delete(op.name);
    if (!ctx.needIndexRebuild) this._engine.updateNameCache(op.name, null);
    ctx.dirtyNames.add(op.name);
    return { op: 'removeName', name: op.name, prevRef };
  }

  // ---- откат одной дельты (для атомарного rollback со stash и для undo без stash)

  _undoDelta(d, ctx, stash = null) {
    switch (d.op) {
      case 'set': {
        const s = this._need(d.sheet);
        const cur = s.get(d.r, d.c);
        const preVal = this._recordTouch(ctx, d.sheet, d.r, d.c, cur);
        if (cur && cur.ast) this._engine.unregisterFormula(cur);
        if (stash) {
          if (stash.prevCell === null) s.delete(d.r, d.c);
          else s.setCell(stash.prevCell);
          break;
        }
        if (d.prevInput === null) {
          s.delete(d.r, d.c);
          if (cur && cur.inCycle) ctx.extraValueChanged.push({ sheet: d.sheet, r: d.r, c: d.c });
        } else {
          const cell = createCell(s, d.r, d.c, d.prevInput);
          s.setCell(cell);
          if (cell.ast) {
            if (!ctx.needIndexRebuild) this._engine.registerFormula(cell);
            ctx.directDirty.add(cell);
            ctx.preValues.set(cell, preVal);
          } else if (cur && cur.inCycle) {
            ctx.extraValueChanged.push({ sheet: d.sheet, r: d.r, c: d.c });
          }
        }
        break;
      }

      case 'insertRows':
      case 'insertCols': {
        this._execShiftAxis(d.axis, d.sheet, d.at, -d.count, ctx, null);
        this._applyFormulaAndNamePatches(d.patchedFormulas, d.patchedNames, ctx, stash);
        break;
      }

      case 'deleteRows':
      case 'deleteCols': {
        this._execShiftAxis(d.axis, d.sheet, d.at, d.count, ctx, null);
        const s = this._need(d.sheet);
        if (stash) {
          for (const cell of stash.deletedCellObjs) s.setCell(cell);
        } else {
          for (const [r, c, input] of d.deletedCells) {
            const cell = createCell(s, r, c, input);
            s.setCell(cell);
            if (cell.ast) ctx.directDirty.add(cell);
            else ctx.extraValueChanged.push({ sheet: d.sheet, r, c });
          }
        }
        this._applyFormulaAndNamePatches(d.patchedFormulas, d.patchedNames, ctx, stash);
        break;
      }

      case 'copy': {
        const s = this._need(d.toSheet);
        this._ensureIndexFresh(ctx);
        if (stash) {
          for (const [r, c] of d.prevDestCells) {
            const prev = stash.prevCellObjs.get(cellKey(r, c));
            if (!prev) s.delete(r, c);
            else s.setCell(prev);
          }
          break;
        }
        for (const [r, c, prevInput] of d.prevDestCells) {
          const cur = s.get(r, c);
          const preVal = this._recordTouch(ctx, d.toSheet, r, c, cur);
          if (cur && cur.ast) this._engine.unregisterFormula(cur);
          if (prevInput === null) {
            s.delete(r, c);
            ctx.extraValueChanged.push({ sheet: d.toSheet, r, c });
          } else {
            const cell = createCell(s, r, c, prevInput);
            s.setCell(cell);
            if (cell.ast) {
              this._engine.registerFormula(cell);
              ctx.directDirty.add(cell);
              ctx.preValues.set(cell, preVal);
            } else {
              ctx.extraValueChanged.push({ sheet: d.toSheet, r, c });
            }
          }
        }
        break;
      }

      case 'move': {
        const invOp = {
          op: 'move',
          fromRef: { kind: 'range', sheet: d.to.sheet, explicitSheet: true, r1: d.to.r1, c1: d.to.c1, r2: d.to.r2, c2: d.to.c2, r1Abs: false, c1Abs: false, r2Abs: false, c2Abs: false },
          toRef: { kind: 'cell', sheet: d.from.sheet, explicitSheet: true, r: d.from.r1, c: d.from.c1, rAbs: false, cAbs: false },
        };
        this._execMove(invOp, ctx, null);
        const toSheet = this._need(d.to.sheet);
        if (stash) {
          for (const cell of stash.overwrittenCellObjs) toSheet.setCell(cell);
        } else {
          for (const [r, c, input] of d.overwrittenCells) {
            const cell = createCell(toSheet, r, c, input);
            toSheet.setCell(cell);
            if (cell.ast) ctx.directDirty.add(cell);
            else ctx.extraValueChanged.push({ sheet: d.to.sheet, r, c });
          }
        }
        this._applyFormulaAndNamePatches(d.patchedFormulas, d.patchedNames, ctx, stash);
        break;
      }

      case 'addSheet': {
        const s = this._need(d.name);
        const idx = this._sheets.indexOf(s);
        this._sheets.splice(idx, 1);
        this._sheetMap.delete(d.name);
        this._ensureIndexFresh(ctx);
        const refs = this._engine.sheetRefDeps.get(d.name);
        if (refs) for (const cell of refs) ctx.directDirty.add(cell);
        ctx.needIndexRebuild = true;
        break;
      }

      case 'renameSheet': {
        this._execRenameSheet({ op: 'renameSheet', sheet: d.to, name: d.from }, ctx, null);
        if (d.preExistingTargetFormulas && d.preExistingTargetFormulas.length > 0) {
          this._applyFormulaAndNamePatches(d.preExistingTargetFormulas, [], ctx, stash);
        }
        break;
      }

      case 'removeSheet': {
        if (stash) {
          this._sheets.splice(d.index, 0, stash.removedSheetObj);
          this._sheetMap.set(d.name, stash.removedSheetObj);
          this._applyFormulaAndNamePatches(d.patchedFormulas, d.patchedNames, ctx, stash);
          ctx.needIndexRebuild = true;
          break;
        }
        const s = new Sheet(d.name);
        for (const [r, c, input] of d.cells) {
          const cell = createCell(s, r, c, input);
          s.setCell(cell);
          if (cell.ast) ctx.directDirty.add(cell);
        }
        this._sheets.splice(d.index, 0, s);
        this._sheetMap.set(d.name, s);
        ctx.appearedSheets.add(d.name);
        this._applyFormulaAndNamePatches(d.patchedFormulas, d.patchedNames, ctx, null);
        ctx.needIndexRebuild = true;
        break;
      }

      case 'defineName': {
        if (d.prevRef === null) {
          this._names.delete(d.name);
          if (!ctx.needIndexRebuild) this._engine.updateNameCache(d.name, null);
        } else {
          this._names.set(d.name, d.prevRef);
          if (!ctx.needIndexRebuild) this._engine.updateNameCache(d.name, d.prevRef);
        }
        ctx.dirtyNames.add(d.name);
        break;
      }

      case 'removeName': {
        this._names.set(d.name, d.prevRef);
        if (!ctx.needIndexRebuild) this._engine.updateNameCache(d.name, d.prevRef);
        ctx.dirtyNames.add(d.name);
        break;
      }

      default:
        throw new Error(`неизвестная дельта: ${d.op}`);
    }
  }

  _applyFormulaAndNamePatches(patchedFormulas, patchedNames, ctx, stash = null) {
    if (stash && stash.patchedCellObjs) {
      for (const { cell, ast, input, deps } of stash.patchedCellObjs) {
        cell.ast = ast;
        cell.input = input;
        cell.deps = deps;
      }
    } else {
      for (const [sheetName, r, c, prevInput] of patchedFormulas) {
        const s = this._sheetMap.get(sheetName);
        if (!s) continue;
        const cur = s.get(r, c);
        const preVal = cur ? cur.val : EMPTY;
        const cell = createCell(s, r, c, prevInput);
        s.setCell(cell);
        ctx.directDirty.add(cell);
        ctx.preValues.set(cell, preVal);
      }
    }
    for (const [name, prevRef] of patchedNames) {
      this._names.set(name, prevRef);
      ctx.dirtyNames.add(name);
    }
    if (patchedFormulas.length > 0 || patchedNames.length > 0) {
      ctx.needIndexRebuild = true;
    }
  }

  _finalizeBatch(ctx) {
    if (ctx.needIndexRebuild) {
      this._engine.rebuildIndex();
      ctx.needIndexRebuild = false;
    }

    for (const name of ctx.dirtyNames) {
      const deps = this._engine.nameDeps.get(name);
      if (deps) for (const cell of deps) ctx.directDirty.add(cell);
    }
    for (const sheetName of ctx.appearedSheets) {
      const deps = this._engine.sheetRefDeps.get(sheetName);
      if (deps) for (const cell of deps) ctx.directDirty.add(cell);
    }

    const valueChangedCoords = [...ctx.extraValueChanged];
    for (const entry of ctx.touchedValues.values()) {
      const s = this._sheetMap.get(entry.sheet);
      const cur = s ? s.get(entry.r, entry.c) : undefined;
      if (cur && cur.ast) continue;
      const curVal = cur ? cur.val : EMPTY;
      if (!valuesEqual(entry.preVal, curVal)) {
        valueChangedCoords.push({ sheet: entry.sheet, r: entry.r, c: entry.c });
      }
    }

    this._engine.recalculate({
      directDirty: ctx.directDirty,
      valueChangedCoords,
      preValues: ctx.preValues,
    });
  }

  _need(sheet) {
    const s = this._sheetMap.get(sheet);
    if (!s) throw new BookError('NO_SHEET', `нет листа ${sheet}`);
    return s;
  }

  save(file) {
    const sheets = this._sheets.map((s) => {
      const cells = {};
      for (const cell of s.iterAll()) {
        cells[cell.addr] = {
          input: cell.input,
          type: cell.val.type,
          value: toPublicValue(cell.val),
        };
      }
      return { name: s.name, cells };
    });
    const names = {};
    for (const [k, v] of this._names) names[k] = v;
    writeFileV2(file, {
      v: 2,
      rev: this.rev,
      sheets,
      names,
      history: {
        log: this._revLog,
        undo: this._undoStack,
        redo: this._redoStack,
      },
    });
  }
}

export function createBook(opts) {
  return new Book(opts);
}

export function openBook(file, opts) {
  const loaded = readBookFile(file);
  const book = new Book(opts);
  book._sheets = [];
  book._sheetMap.clear();
  book.rev = loaded.rev;
  book._revLog = loaded.history.log;
  book._undoStack = loaded.history.undo;
  book._redoStack = loaded.history.redo;

  for (const sh of loaded.sheets) {
    const s = new Sheet(sh.name);
    for (const c of sh.cells) {
      const addr = cellName({ row: c.r, col: c.c });
      const key = cellKey(c.r, c.c);
      s.setCell({
        sheet: s,
        r: c.r,
        c: c.c,
        key,
        addr,
        input: c.input,
        ast: c.ast,
        deps: c.ast ? extractDeps(c.ast, s.name) : null,
        val: c.val ?? EMPTY,
        inCycle: false,
        _indexedDeps: null,
      });
    }
    book._sheets.push(s);
    book._sheetMap.set(sh.name, s);
  }

  book._names = loaded.names;
  book._engine.rebuildIndex();
  if (loaded.version === 2) {
    // Версия 2 не вычисляет формулы при открытии: значения берутся из файла, циклы помечаются статически
    book._engine.markCyclesOnly();
  } else {
    book._engine.recalculateAll();
  }
  return book;
}
