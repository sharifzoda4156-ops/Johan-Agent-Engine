import { cellKey, cellName, formatRef, parseAddress, parseQualifiedRef } from './address.js';
import { compareCodePoints, parseJsonNumber } from './decimal.js';
import { BookError } from './errors.js';
import { CalcEngine } from './evaluator.js';
import { extractDeps, formatFormula, parse } from './parser.js';
import { rewriteAst, rewriteNameRef } from './rewrite.js';
import { Sheet } from './sheet.js';
import { readFile, writeFile } from './storage.js';
import { boolVal, displayValue, EMPTY, encodeTextInput, numVal, parseLiteralInput, textVal, toPublicValue, valuesEqual } from './values.js';

function makeCell(sheet, r, c, input) {
  const addr = cellName({ row: r, col: c });
  const key = cellKey(r, c);
  if (input[0] === '=') {
    const ast = parse(input);
    const canon = formatFormula(ast);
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

/**
 * Книга: листы с разреженными ячейками и инкрементальным движком вычисления.
 * (Полный набор 12 операций, атомарные пачки, история и OT добавляются на этапах 3–4.)
 */
export class Book {
  constructor({ onEvaluate } = {}) {
    this._sheets = [new Sheet('Sheet1')];
    this._sheetMap = new Map([['Sheet1', this._sheets[0]]]);
    this._names = new Map();
    this._onEvaluate = typeof onEvaluate === 'function' ? onEvaluate : null;
    this.rev = 0;
    this.last = null;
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
    const s = this.#need(sheet);
    const cell = s.get(r, c);
    return displayValue(cell ? cell.val : EMPTY);
  }

  get(at) {
    const { sheet, r, c } = parseAddress(at);
    const s = this.#need(sheet);
    const cell = s.get(r, c);
    if (!cell) return { input: '', type: 'empty', value: null };
    return {
      input: cell.input,
      type: cell.val.type,
      value: toPublicValue(cell.val),
    };
  }

  cells(sheetName) {
    const s = this.#need(sheetName);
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

  apply(opsOrOp) {
    this.last = this.#snapshot();
    const list = Array.isArray(opsOrOp) ? opsOrOp : [opsOrOp];
    const directDirty = new Set();
    const touchedValues = new Map(); // `${sheet}\0${key}` -> { sheet, r, c, preVal }
    const preValues = new Map(); // CellRecord -> preVal
    let needIndexRebuild = false;

    for (const op of list) {
      switch (op.op) {
        case 'set': {
          const { sheet, r, c } = parseAddress(op.at);
          const s = this.#need(sheet);
          const prev = s.get(r, c);
          const tKey = `${sheet}\0${cellKey(r, c)}`;
          if (!touchedValues.has(tKey)) {
            touchedValues.set(tKey, { sheet, r, c, preVal: prev ? prev.val : EMPTY });
          }
          if (prev && prev.ast) this._engine.unregisterFormula(prev);
          if (op.input === '') {
            s.delete(r, c);
          } else {
            const cell = makeCell(s, r, c, op.input);
            s.setCell(cell);
            if (cell.ast) {
              this._engine.registerFormula(cell);
              directDirty.add(cell);
              preValues.set(cell, touchedValues.get(tKey).preVal);
            }
          }
          break;
        }
        case 'insertRows':
        case 'deleteRows': {
          const count = op.count ?? 1;
          const transform = op.op === 'insertRows'
            ? { op: 'insertRows', sheet: op.sheet, at: op.at, count }
            : { op: 'deleteRows', sheet: op.sheet, at: op.at, count };
          this.#applyShiftRows(transform, directDirty);
          needIndexRebuild = true;
          break;
        }
        case 'addSheet': {
          if (this._sheetMap.has(op.name)) throw new BookError('SHEET_EXISTS', `лист ${op.name} уже есть`);
          const s = new Sheet(op.name);
          this._sheets.push(s);
          this._sheetMap.set(op.name, s);
          const waiting = this._engine.sheetRefDeps.get(op.name);
          if (waiting) for (const cell of waiting) directDirty.add(cell);
          break;
        }
        case 'renameSheet': {
          const s = this.#need(op.sheet);
          if (this._sheetMap.has(op.name)) throw new BookError('SHEET_EXISTS', `лист ${op.name} уже есть`);
          const waiting = this._engine.sheetRefDeps.get(op.name);
          if (waiting) for (const cell of waiting) directDirty.add(cell);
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
          for (const [n, refStr] of this._names) {
            const nr = rewriteNameRef(refStr, transform);
            if (nr.changed) this._names.set(n, nr.refStr);
          }
          needIndexRebuild = true;
          break;
        }
        case 'defineName': {
          const parsed = parseQualifiedRef(op.ref, { allowRange: true, allowDollar: false });
          const refStr = formatRef(parsed, { forceDollar: true });
          this._names.set(op.name, refStr);
          this._engine.updateNameCache(op.name, refStr);
          const deps = this._engine.nameDeps.get(op.name);
          if (deps) for (const cell of deps) directDirty.add(cell);
          break;
        }
        default:
          throw new BookError('VALIDATION', `неизвестная операция ${op.op}`);
      }
    }

    if (needIndexRebuild) this._engine.rebuildIndex();

    const valueChangedCoords = [];
    for (const entry of touchedValues.values()) {
      const s = this._sheetMap.get(entry.sheet);
      const cur = s ? s.get(entry.r, entry.c) : undefined;
      if (cur && cur.ast) continue; // формула уже в directDirty с preVal
      const curVal = cur ? cur.val : EMPTY;
      if (!valuesEqual(entry.preVal, curVal)) {
        valueChangedCoords.push({ sheet: entry.sheet, r: entry.r, c: entry.c });
      }
    }

    this._engine.recalculate({ directDirty, valueChangedCoords, preValues });
    this.rev++;
  }

  undo() {
    if (!this.last) throw new BookError('NOTHING_TO_UNDO', 'нечего отменять');
    this.#restore(this.last);
    this.last = null;
    this.rev++;
  }

  #applyShiftRows(transform, directDirty) {
    const target = this.#need(transform.sheet);
    for (const sh of this._sheets) {
      for (const cell of sh.formulas) {
        const res = rewriteAst(cell.ast, sh.name, sh.name, transform);
        if (res.changed) {
          cell.ast = res.ast;
          cell.input = formatFormula(cell.ast);
          cell.deps = extractDeps(cell.ast, sh.name);
        }
        if (res.becameRefErr || res.sizeChanged) directDirty.add(cell);
      }
    }
    for (const [name, refStr] of this._names) {
      const res = rewriteNameRef(refStr, transform);
      if (res.changed) this._names.set(name, res.refStr);
      if (res.becameRefErr || res.sizeChanged) {
        const deps = this._engine.nameDeps.get(name);
        if (deps) for (const cell of deps) directDirty.add(cell);
      }
    }

    const delta = transform.op === 'insertRows' ? transform.count : -transform.count;
    const moved = [];
    for (const cell of target.cells.values()) {
      if (cell.r < transform.at) {
        moved.push(cell);
      } else if (delta > 0) {
        cell.r += delta;
        moved.push(cell);
      } else if (cell.r >= transform.at - delta) {
        cell.r += delta;
        moved.push(cell);
      }
    }
    target.rebuildFromList(moved);
  }

  #snapshot() {
    return {
      sheets: this._sheets.map((s) => ({
        name: s.name,
        cells: Array.from(s.iterAll()).map((c) => [c.r, c.c, c.input]),
      })),
      names: Array.from(this._names.entries()),
    };
  }

  #restore(snap) {
    this._sheets = [];
    this._sheetMap.clear();
    for (const sh of snap.sheets) {
      const s = new Sheet(sh.name);
      for (const [r, c, input] of sh.cells) {
        s.setCell(makeCell(s, r, c, input));
      }
      this._sheets.push(s);
      this._sheetMap.set(sh.name, s);
    }
    this._names = new Map(snap.names);
    this._engine.rebuildIndex();
    this._engine.recalculateAll();
  }

  #need(sheet) {
    const s = this._sheetMap.get(sheet);
    if (!s) throw new BookError('NO_SHEET', `нет листа ${sheet}`);
    return s;
  }

  save(file) {
    const sheets = this._sheets.map((s) => {
      const cells = {};
      for (const cell of s.iterAll()) {
        if (cell.ast) cells[cell.addr] = cell.input;
        else if (cell.val.type === 'number') cells[cell.addr] = Number(toPublicValue(cell.val));
        else if (cell.val.type === 'bool') cells[cell.addr] = cell.val.value;
        else cells[cell.addr] = cell.val.value;
      }
      return { name: s.name, cells };
    });
    const names = {};
    for (const [k, v] of this._names) names[k] = v.replaceAll('$', '');
    writeFile(file, { sheets, names });
  }
}

export function createBook(opts) {
  return new Book(opts);
}

export function openBook(file, opts) {
  const data = readFile(file);
  const book = new Book(opts);
  book._sheets = [];
  book._sheetMap.clear();
  for (const sh of data.sheets) {
    const s = new Sheet(sh.name);
    for (const [addr, raw] of Object.entries(sh.cells)) {
      const { r, c } = parseAddress(`${sh.name}!${addr}`);
      let input;
      if (typeof raw === 'number') {
        const d = parseJsonNumber(raw);
        input = d.ok ? toPublicValue(numVal(d.value)) : String(raw);
      } else if (typeof raw === 'boolean') {
        input = raw ? 'TRUE' : 'FALSE';
      } else if (typeof raw === 'string') {
        if (raw[0] === '=') input = raw;
        else input = encodeTextInput(raw);
      } else {
        throw new BookError('BAD_FILE', 'неверное значение ячейки');
      }
      s.setCell(makeCell(s, r, c, input));
    }
    book._sheets.push(s);
    book._sheetMap.set(sh.name, s);
  }
  for (const [name, ref] of Object.entries(data.names ?? {})) {
    const parsed = parseQualifiedRef(ref, { allowRange: true, allowDollar: true });
    book._names.set(name, formatRef(parsed, { forceDollar: true }));
  }
  book._engine.rebuildIndex();
  book._engine.recalculateAll();
  return book;
}
