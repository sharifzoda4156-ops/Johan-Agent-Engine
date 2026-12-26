// Книга: листы с ячейками, операции, отмена и повтор, правки с устаревшей ревизии.
// Вычисление — engine.js, перестройка ссылок — rewrite.js/refs.js, поля операций — ops.js,
// проведение операции через ревизии — base.js.
import { cellName, colName, colNumber, MAX_COL, MAX_ROW, parseAddress, parseCell, parseCellParts } from './address.js';
import { BookError } from './errors.js';
import { Engine, cellKey, sameValue } from './engine.js';
import { parseInput, toText, valueOut, typeOf, Fail } from './values.js';
import { DEC_RE } from './decimal.js';
import { parse, print } from './parser.js';
import { normalizeOp, externalOp, rectText, STRUCTURAL } from './ops.js';
import { mapTree } from './refs.js';
import { insertRef, deleteRef, moveRef, renameRef, removeSheetRef, mapTreeWithSeed, shiftTree, refSheet } from './rewrite.js';
import { replayOp, inverseOps, parseRectText } from './base.js';
import { writeBookFile, openBookState } from './storage.js';

const fail = (code, msg) => { throw new BookError(code, msg ?? code); };

export function emptyState() {
  return { sheets: [{ name: 'Sheet1', cells: new Map() }], names: new Map() };
}

const cloneCell = (c) => (c.ast !== undefined ? { ast: c.ast, text: c.text } : { val: c.val });

export function cloneState(s) {
  return {
    sheets: s.sheets.map((sh) => ({ name: sh.name, cells: new Map([...sh.cells].map(([k, c]) => [k, cloneCell(c)])) })),
    names: new Map([...s.names].map(([k, v]) => [k, v && { ...v }])),
  };
}

const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

const byCodePoints = (a, b) => {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0) - y[i].codePointAt(0);
    if (d) return d;
  }
  return x.length - y.length;
};

/** Ввод, который показал бы обычную ячейку обратно в input (как её ввели). */
export function toDisplayInput(v) {
  if (typeof v === 'bigint') return valueOut(v);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  // текст, который без апострофа прочитался бы как число, логическое или формула
  if (v === '' || v[0] === "'" || v[0] === '=' || DEC_RE.test(v) || /^(true|false)$/i.test(v)) return `'${v}`;
  return v;
}

/** parseInput + BookError(VALIDATION) вместо Fail. */
function inputValue(input) {
  try {
    return parseInput(input);
  } catch (e) {
    if (e instanceof Fail) fail(e.code);
    throw e;
  }
}

/** Отметки изменений за ревизию (правила пересчёта, раздел 3). */
class Mark {
  constructor() {
    this.seeds = new Set(); // формулы, обязанные пересчитаться
    this.readers = new Set(); // ячейки, затронутые copy/move: их читатели — seeds
    this.namesTouched = false;
    this.sheetsTouched = false;
  }

  /**
   * Сравнивает состояния «до» и «после» (undo/redo): текст формул, значения
   * обычных ячеек, имена, листы и их порядок.
   */
  diff(before, after) {
    const all = (s) => {
      const m = new Map();
      for (let i = 0; i < s.sheets.length; i++) {
        for (const [addr, c] of s.sheets[i].cells) m.set(`${i}!${addr}`, c);
      }
      return m;
    };
    const b = all(before);
    const a = all(after);
    for (const k of new Set([...b.keys(), ...a.keys()])) {
      const x = b.get(k);
      const y = a.get(k);
      const xf = x && x.ast !== undefined;
      const yf = y && y.ast !== undefined;
      if (yf) {
        if (!xf || x.text !== y.text) { this.seeds.add(k); continue; }
      }
      if (!yf && (!x || !xf) && x && y && x.val !== y.val) this.readers.add(k);
      if (!y) this.readers.add(k); // ячейку убрали
      if (!x && y) this.readers.add(k); // ячейка появилась
      if (xf && !yf) this.readers.add(k); // формулу убрали
      if (!xf && yf) this.readers.add(k); // формулу ввели
      if (xf && yf && x.text === y.text) {
        // та же формула на месте — значение то же
      }
    }
    const namesOf = (s) => JSON.stringify([...s.names].map(([k, v]) => [k, v]));
    if (namesOf(before) !== namesOf(after)) this.namesTouched = true;
    if (before.sheets.length !== after.sheets.length || before.sheets.some((sh, i) => after.sheets[i]?.name !== sh.name)) {
      this.sheetsTouched = true;
    }
  }
}

export class Book {
  constructor({ onEvaluate } = {}) {
    this.state = emptyState();
    this.rev = 0;
    this.undoStack = []; // [{ ops, before, after }]
    this.redoStack = [];
    this.journal = []; // [{ rev, actions: [внешние канонические операции] }]
    this.engine = new Engine(this.#bookView());
    this.engine.onEvaluate = typeof onEvaluate === 'function' ? onEvaluate : null;
  }

  // ------------------------------------------------------------- Engine view

  #bookView() {
    const self = this;
    return {
      get sheets() { return self.state.sheets; },
      sheetIndex: (name) => self.state.sheets.findIndex((s) => s.name === name),
      lookupName: (name) => {
        const v = self.state.names.get(name);
        if (v === undefined) return undefined;
        if (v === null) return null;
        return v;
      },
      rectCells: (si, r1, r2, c1, c2) => {
        const out = [];
        const cells = self.state.sheets[si]?.cells;
        if (!cells || cells.size === 0) return out;
        for (const [addr, cell] of cells) {
          const { row, col } = parseCell(addr);
          if (row < r1 || row > r2 || col < c1 || col > c2) continue;
          out.push({ addr, row, col, value: self.#cellValueRead(si, addr, cell) });
        }
        // построчно: от этого зависит, какая ошибка в диапазоне считается первой
        out.sort((a, b) => a.row - b.row || a.col - b.col);
        return out;
      },
    };
  }

  /** Значение ячейки для файла/чтения: { value } — то же, что видит get(). */
  valueOf(si, addr, cell) {
    return this.#cellValueRead(si, addr, cell);
  }

  #cellValueRead(si, addr, cell) {
    if (cell.ast === undefined) return cell.val;
    const key = cellKey(si, addr);
    if (this.engine.values.has(key)) return this.engine.values.get(key);
    return this.engine.value(this.state.sheets[si].name, addr);
  }

  // ------------------------------------------------------------- чтение

  sheets() {
    return this.state.sheets.map((s) => s.name);
  }

  get(at) {
    const { sheet, addr } = parseAddress(at);
    const i = this.#need(sheet);
    const cell = this.state.sheets[i].cells.get(addr);
    const input = cell === undefined ? '' : cell.ast !== undefined ? cell.text : toDisplayInput(cell.val);
    const value = cell === undefined ? null : this.#cellValueRead(i, addr, cell);
    return { input, type: typeOf(value), value: valueOut(value) };
  }

  display(at) {
    const { sheet, addr } = parseAddress(at);
    const i = this.#need(sheet);
    const cell = this.state.sheets[i].cells.get(addr);
    if (cell === undefined) return '';
    return toText(this.#cellValueRead(i, addr, cell));
  }

  cells(sheet) {
    const i = this.#need(sheet);
    const addrs = [...this.state.sheets[i].cells.keys()].sort((a, b) => {
      const x = parseCell(a);
      const y = parseCell(b);
      return x.row - y.row || x.col - y.col;
    });
    return addrs.map((addr) => {
      const cell = this.state.sheets[i].cells.get(addr);
      const value = this.#cellValueRead(i, addr, cell);
      return {
        at: addr,
        input: cell.ast !== undefined ? cell.text : toDisplayInput(cell.val),
        type: typeOf(value), value: valueOut(value), text: toText(value),
      };
    });
  }

  names() {
    return [...this.state.names.keys()].sort(byCodePoints).map((name) => {
      const v = this.state.names.get(name);
      return { name, ref: v === null ? '#REF!' : rectText(v.sheet, v) };
    });
  }

  #need(sheet) {
    const i = this.state.sheets.findIndex((s) => s.name === sheet);
    if (i < 0) fail('NO_SHEET', `нет листа ${sheet}`);
    return i;
  }

  // ------------------------------------------------------------- правка

  /**
   * Применить операцию или пачку. Возвращает { rev, ops }.
   * options.base — ревизия, которую видел автор (раздел 6).
   */
  apply(ops, options = {}) {
    const list = Array.isArray(ops) ? ops : [ops];
    if (list.length === 0) fail('VALIDATION', 'пустая пачка операций');
    const base = options?.base === undefined ? this.rev : options.base;
    if (!Number.isInteger(base) || base < 0 || base > this.rev) fail('BAD_BASE', `неверная base ${String(options?.base)}`);
    let normalized = list.map(normalizeOp);
    const hasStructural = normalized.some((n) => STRUCTURAL.has(n.op));
    if (base < this.rev && normalized.length > 1 && hasStructural) {
      fail('STALE_BASE', 'пачка со структурной правкой и устаревшим base');
    }
    if (base < this.rev) normalized = normalized.map((n) => replayOp(this, n, base));
    return this.#commit(normalized, null);
  }

  undo() {
    const entry = this.undoStack.at(-1);
    if (!entry) fail('NOTHING_TO_UNDO');
    const res = this.#commit(null, { state: entry.before, actions: inverseOps(entry.ops) });
    this.undoStack.pop();
    this.redoStack.push(entry);
    return { rev: res.rev };
  }

  redo() {
    const entry = this.redoStack.at(-1);
    if (!entry) fail('NOTHING_TO_REDO');
    const res = this.#commit(null, { state: entry.after, actions: copy(entry.ops) });
    this.redoStack.pop();
    this.undoStack.push(entry);
    return { rev: res.rev };
  }

  /**
   * Общая часть apply/undo/redo. ops — нормализованные операции (для apply);
   * options.state — готовое состояние (undo/redo), options.actions — внешние
   * канонические операции этой ревизии (для журнала).
   * Атомарно: при ошибке книга, ревизия, отмена и повтор не меняются.
   */
  #commit(ops, options) {
    const before = cloneState(this.state);
    const beforeValues = this.#valueSnapshot();
    const mark = new Mark();
    this.state = cloneState(this.state);
    this.engine.resetGraph();
    try {
      if (options) {
        mark.diff(before, options.state);
        this.state = cloneState(options.state);
        this.engine.resetGraph();
      } else {
        for (const op of ops) this.#applyOne(op, mark);
      }
    } catch (e) {
      this.state = before;
      this.engine.resetGraph();
      this.engine.values.clear();
      for (const [k, v] of beforeValues) this.engine.values.set(k, v);
      throw e;
    }
    const external = options ? options.actions : ops.map((n) => externalOp(n));
    this.rev += 1;
    if (!options) {
      this.undoStack.push({ ops: external, before, after: cloneState(this.state) });
      this.redoStack = [];
    }
    this.journal.push({ rev: this.rev, actions: copy(external) });
    this.#recalc(beforeValues, mark);
    return { rev: this.rev, ops: copy(external) };
  }

  /** Значения всех заполненных ячеек (обычные и посчитанные формулы). */
  #valueSnapshot() {
    const m = new Map();
    for (let i = 0; i < this.state.sheets.length; i++) {
      for (const [addr, cell] of this.state.sheets[i].cells) {
        const key = cellKey(i, addr);
        if (cell.ast === undefined) m.set(key, cell.val);
        else if (this.engine.values.has(key)) m.set(key, this.engine.values.get(key));
      }
    }
    return m;
  }

  /** Пересчёт после ревизии: seeds и распространение по изменению значений. */
  #recalc(beforeValues, mark) {
    const seeds = new Set(mark.seeds);
    if (mark.readers.size) {
      const graph = this.engine.graph();
      for (const key of mark.readers) {
        const r = graph.get(key);
        if (r) for (const k of r) seeds.add(k);
      }
    }
    if (mark.namesTouched || mark.sheetsTouched) {
      // все формулы, которые используют имена или ссылаются на лист по имени
      for (const k of this.engine.allFormulaKeys()) {
        const d = this.engine.staticDeps(k);
        if (d.some((x) => x.named) || this.engine.usesSheetName(k)) seeds.add(k);
      }
    }
    this.engine.recalc(seeds, beforeValues);
  }

  // ------------------------------------------------------------- операции

  #applyOne(op, mark) {
    switch (op.op) {
      case 'set': return this.#opSet(op, mark);
      case 'insertRows': return this.#opInsert(op.sheet, 'row', op.at, op.count, mark);
      case 'deleteRows': return this.#opDelete(op.sheet, 'row', op.at, op.count, mark);
      case 'insertCols': return this.#opInsert(op.sheet, 'col', op.at, op.count, mark);
      case 'deleteCols': return this.#opDelete(op.sheet, 'col', op.at, op.count, mark);
      case 'copy': return this.#opCopy(op, mark);
      case 'move': return this.#opMove(op, mark);
      case 'addSheet': return this.#opAddSheet(op, mark);
      case 'renameSheet': return this.#opRenameSheet(op, mark);
      case 'removeSheet': return this.#opRemoveSheet(op, mark);
      case 'defineName': return this.#opDefineName(op, mark);
      case 'removeName': return this.#opRemoveName(op, mark);
      default: fail('VALIDATION', `неизвестная операция ${op.op}`);
    }
  }

  #opSet(op, mark) {
    const i = this.#need(op.at.sheet);
    const cells = this.state.sheets[i].cells;
    const key = cellKey(i, op.at.addr);
    const old = cells.get(op.at.addr);
    if (op.input === '') {
      if (old !== undefined) {
        cells.delete(op.at.addr);
        this.engine.values.delete(key);
        this.engine.asts.delete(key);
        if (old.ast !== undefined) mark.seeds.add(key);
        mark.readers.add(key);
      }
      return;
    }
    if (op.input[0] === '=') {
      const ast = parse(op.input);
      const text = print(ast);
      cells.set(op.at.addr, { ast, text });
      this.engine.asts.delete(key);
      mark.seeds.add(key);
      return;
    }
    const { value } = inputValue(op.input);
    const changed = old === undefined || old.ast !== undefined || !sameValue(old.val, value);
    cells.set(op.at.addr, { val: value });
    this.engine.values.delete(key);
    this.engine.asts.delete(key);
    if (changed) mark.readers.add(key);
  }

  /** Переписывает ссылки всех формул книги. mapRef(ref, selfSheet) -> ref|null. */
  #rewriteFormulas(mapRef, mark) {
    for (let i = 0; i < this.state.sheets.length; i++) {
      const cells = this.state.sheets[i].cells;
      const self = this.state.sheets[i].name;
      for (const [addr, cell] of [...cells]) {
        if (cell.ast === undefined) continue;
        const key = cellKey(i, addr);
        const out = mapTreeWithSeed(cell.ast, (ref) => mapRef(ref, self));
        if (out.tree === cell.ast) continue;
        const text = print(out.tree);
        cells.set(addr, { ast: out.tree, text });
        this.engine.asts.delete(key);
        if (out.seed) mark.seeds.add(key);
      }
    }
  }

  /** Переписывает ссылки имён: mapRef(ref) -> ref|null. */
  #rewriteNames(mapRef, mark) {
    for (const [name, v] of [...this.state.names]) {
      if (v === null) continue;
      const out = mapRef({ sheet: v.sheet, r1: v.r1, r2: v.r2, c1: v.c1, c2: v.c2 });
      const cur = this.state.names.get(name);
      this.state.names.set(name, out === null ? null : { sheet: out.sheet, r1: out.r1, r2: out.r2, c1: out.c1, c2: out.c2 });
      if (cur !== null && out !== null && cur.sheet === out.sheet && cur.r1 === out.r1 && cur.r2 === out.r2 && cur.c1 === out.c1 && cur.c2 === out.c2) {
        this.state.names.set(name, cur);
      } else mark.namesTouched = true;
    }
  }

  #opInsert(sheetName, axis, at, count, mark) {
    const target = this.#need(sheetName);
    const limit = axis === 'row' ? MAX_ROW : MAX_COL;
    const cells = this.state.sheets[target].cells;
    const moved = new Map();
    for (const [addr, cell] of cells) {
      const { row, col } = parseCell(addr);
      const pos = axis === 'row' ? row : col;
      const next = pos >= at ? pos + count : pos;
      if (next > limit) fail('LIMIT', 'заполненная ячейка ушла бы за край листа');
      moved.set(axis === 'row' ? cellName({ row: next, col }) : cellName({ row, col: next }), cell);
    }
    this.state.sheets[target].cells = moved;
    // формулам листа, переехавшим без смены текста, значение то же: переносим memo
    // (ссылки сдвигаются вместе с формулой) — §3: сдвиг ссылок вычисления не требует.
    this.#moveMemo(target, cells, moved);
    this.#rewriteFormulas((ref, self) => (refSheet(ref, self) === sheetName ? insertRef(ref, axis, at, count) : ref), mark);
    this.#rewriteNames((ref) => (ref.sheet === sheetName ? insertRef(ref, axis, at, count) : ref), mark);
    this.engine.resetGraph();
  }

  #opDelete(sheetName, axis, at, count, mark) {
    const target = this.#need(sheetName);
    const cells = this.state.sheets[target].cells;
    const moved = new Map();
    for (const [addr, cell] of cells) {
      const { row, col } = parseCell(addr);
      const pos = axis === 'row' ? row : col;
      if (pos >= at && pos < at + count) continue;
      const next = pos >= at + count ? pos - count : pos;
      moved.set(axis === 'row' ? cellName({ row: next, col }) : cellName({ row, col: next }), cell);
    }
    this.state.sheets[target].cells = moved;
    this.#moveMemo(target, cells, moved);
    this.#rewriteFormulas((ref, self) => (refSheet(ref, self) === sheetName ? deleteRef(ref, axis, at, count) : ref), mark);
    this.#rewriteNames((ref) => (ref.sheet === sheetName ? deleteRef(ref, axis, at, count) : ref), mark);
    this.engine.resetGraph();
  }

  /** Переносит memo значений формул вместе с ячейками (текст тот же — значение то же). */
  #moveMemo(sheetIndex, oldCells, newCells) {
    const oldMemo = new Map();
    for (const [addr, cell] of oldCells) {
      if (cell.ast === undefined) continue;
      const key = cellKey(sheetIndex, addr);
      if (this.engine.values.has(key)) oldMemo.set(cell, this.engine.values.get(key));
    }
    for (const [addr, cell] of newCells) {
      if (cell.ast === undefined) continue;
      const key = cellKey(sheetIndex, addr);
      if (oldMemo.has(cell)) this.engine.values.set(key, oldMemo.get(cell));
      else this.engine.values.delete(key);
    }
    for (const key of [...this.engine.values.keys()]) {
      if (key.startsWith(`${sheetIndex}!`) && !newCells.has(key.slice(key.indexOf('!') + 1))) this.engine.values.delete(key);
    }
  }

  #opCopy(op, mark) {
    const srcIdx = this.#need(op.from.sheet);
    const dstIdx = this.#need(op.to.sheet);
    const from = op.from;
    const dr = op.to.row - from.r1;
    const dc = op.to.col - from.c1;
    if (from.r2 + dr > MAX_ROW || from.c2 + dc > MAX_COL) fail('LIMIT', 'прямоугольник copy выходит за край листа');
    const srcCells = this.state.sheets[srcIdx].cells;
    const dstCells = this.state.sheets[dstIdx].cells;
    // Источник читается целиком до записи.
    const source = [];
    for (let row = from.r1; row <= from.r2; row++) {
      for (let col = from.c1; col <= from.c2; col++) {
        source.push({ row, col, cell: srcCells.get(cellName({ row, col })) });
      }
    }
    for (const { row, col, cell } of source) {
      const at = cellName({ row: row + dr, col: col + dc });
      const key = cellKey(dstIdx, at);
      if (cell === undefined) {
        dstCells.delete(at);
        this.engine.values.delete(key);
        this.engine.asts.delete(key);
        mark.readers.add(key);
        continue;
      }
      if (cell.ast === undefined) {
        dstCells.set(at, { val: cell.val });
        this.engine.values.delete(key);
        this.engine.asts.delete(key);
        mark.readers.add(key);
        continue;
      }
      // Относительные координаты сдвигаются, $ не движется; ссылка без листа
      // указывает на лист, куда скопировали (остаётся без листа).
      const out = shiftTree(cell.ast, dr, dc);
      const text = print(out.tree);
      dstCells.set(at, { ast: out.tree, text });
      this.engine.asts.delete(key);
      this.engine.values.delete(key);
      mark.seeds.add(key);
      mark.readers.add(key);
    }
    this.engine.resetGraph();
  }

  #opMove(op, mark) {
    const target = this.#need(op.from.sheet);
    const sheet = this.state.sheets[target];
    const from = op.from;
    const to = { sheet: op.to.sheet, r1: op.to.row, r2: op.to.row, c1: op.to.col, c2: op.to.col };
    const dest = { r1: to.r1, r2: to.r1 + (from.r2 - from.r1), c1: to.c1, c2: to.c1 + (from.c2 - from.c1) };
    if (dest.r2 > MAX_ROW || dest.c2 > MAX_COL) fail('LIMIT', 'прямоугольник move выходит за край листа');
    const cells = sheet.cells;
    // 1. Содержимое: источник читается целиком до записи; его место освобождается,
    //    прямоугольник назначения затёрт (если пересекается — источник уже прочитан).
    const source = [];
    for (let row = from.r1; row <= from.r2; row++) {
      for (let col = from.c1; col <= from.c2; col++) source.push({ row, col, cell: cells.get(cellName({ row, col })) });
    }
    // 2. Ссылки во всех формулах и именах — по исходной геометрии move (§4).
    this.#rewriteFormulas((ref, self) => {
      const sheetName = refSheet(ref, self);
      if (sheetName !== op.from.sheet) return ref;
      return moveRef(ref, from, dest);
    }, mark);
    this.#rewriteNames((ref) => (ref.sheet === op.from.sheet ? moveRef(ref, from, dest) : ref), mark);
    // 3. Перенос ячеек.
    const freed = new Set();
    for (let row = from.r1; row <= from.r2; row++) for (let col = from.c1; col <= from.c2; col++) freed.add(cellName({ row, col }));
    for (let row = dest.r1; row <= dest.r2; row++) for (let col = dest.c1; col <= dest.c2; col++) freed.add(cellName({ row, col }));
    for (const addr of freed) cells.delete(addr);
    for (const { row, col, cell } of source) {
      if (cell === undefined) continue;
      cells.set(cellName({ row: row - from.r1 + dest.r1, col: col - from.c1 + dest.c1 }), cell);
    }
    // 4. Ссылки на затёртые ячейки и на перенесённые — seeds для их читателей.
    const touched = new Set();
    for (let row = from.r1; row <= from.r2; row++) {
      for (let col = from.c1; col <= from.c2; col++) touched.add(cellKey(target, cellName({ row, col })));
    }
    for (let row = dest.r1; row <= dest.r2; row++) {
      for (let col = dest.c1; col <= dest.c2; col++) touched.add(cellKey(target, cellName({ row, col })));
    }
    for (const k of touched) mark.readers.add(k);
    mark.movedCells = touched;
    this.engine.resetGraph();
    // Значения перенесённых формул сохраняются (ссылки указывают на те же ячейки),
    // но memo привязано к ключам — перенесём значения вместе с ячейками.
    const oldMemo = new Map();
    for (const { row, col, cell } of source) {
      if (cell === undefined || cell.ast === undefined) continue;
      const k = cellKey(target, cellName({ row, col }));
      if (this.engine.values.has(k)) oldMemo.set(cell, this.engine.values.get(k));
    }
    // всё memo этого листа, кроме переехавшего и читаемых ячеек, не трогаем: пересчёт по seeds
    for (const { row, col, cell } of source) {
      if (cell === undefined || cell.ast === undefined) continue;
      const dst = cellKey(target, cellName({ row: row - from.r1 + dest.r1, col: col - from.c1 + dest.c1 }));
      this.engine.asts.delete(dst);
      if (oldMemo.has(cell)) this.engine.values.set(dst, oldMemo.get(cell));
      else this.engine.values.delete(dst);
    }
  }

  #opAddSheet(op, mark) {
    if (this.state.sheets.some((s) => s.name === op.name)) fail('SHEET_EXISTS', `лист ${op.name} уже есть`);
    const index = op.index === undefined || op.index > this.state.sheets.length ? this.state.sheets.length : op.index;
    this.state.sheets.splice(index, 0, { name: op.name, cells: new Map() });
    mark.sheetsTouched = true;
    this.engine.resetGraph();
  }

  #opRenameSheet(op, mark) {
    const i = this.#need(op.sheet);
    if (op.name === op.sheet) return;
    if (this.state.sheets.some((s) => s.name === op.name)) fail('SHEET_EXISTS', `лист ${op.name} уже есть`);
    this.state.sheets[i].name = op.name;
    this.#rewriteFormulas((ref, self) => renameRef(ref, op.sheet, op.name), mark);
    this.#rewriteNames((ref) => renameRef(ref, op.sheet, op.name), mark);
    mark.sheetsTouched = true;
    this.engine.resetGraph();
  }

  #opRemoveSheet(op, mark) {
    const i = this.#need(op.sheet);
    if (this.state.sheets.length === 1) fail('LAST_SHEET', 'нельзя удалить единственный лист');
    this.state.sheets.splice(i, 1);
    this.#rewriteFormulas((ref) => removeSheetRef(ref, op.sheet), mark);
    this.#rewriteNames((ref) => removeSheetRef(ref, op.sheet), mark);
    mark.sheetsTouched = true;
    this.engine.resetGraph();
    // memo: всё, что было на удалённом листе, и индексы листов сменились — сбрасываем значения
    this.resetMemo();
  }

  #opDefineName(op, mark) {
    this.#need(op.ref.sheet);
    this.state.names.set(op.name, { sheet: op.ref.sheet, r1: op.ref.r1, r2: op.ref.r2, c1: op.ref.c1, c2: op.ref.c2 });
    mark.namesTouched = true;
    this.engine.resetGraph();
  }

  #opRemoveName(op, mark) {
    if (!this.state.names.has(op.name)) fail('NO_NAME', `нет имени ${op.name}`);
    this.state.names.delete(op.name);
    mark.namesTouched = true;
    this.engine.resetGraph();
  }

  /** Сохраняет книгу в файл (версия 2, канонический JSON, атомарно). */
  save(file) {
    writeBookFile(file, this);
  }

  /** Сброс memo всех формул (когда индексы листов сдвинулись). */
  resetMemo() {
    this.engine.values.clear();
    this.engine.asts.clear();
  }
}

/** Новая книга: один пустой лист Sheet1, ревизия 0. */
export function createBook(options = {}) {
  return new Book(options);
}

/** Открыть книгу из файла (v2 или v1, см. storage.js). */
export function openBook(file, options = {}) {
  return openBookState(file, options);
}
