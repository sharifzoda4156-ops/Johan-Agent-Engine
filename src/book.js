import { cellName, compareCells, parseCell, qualified, validSheet, validName } from './address.js';
import { BookError } from './errors.js';
import { capture, inverse, rebase, restoreState, structural } from './history.js';
import { applyEvent, applyOperation, cloneState, emptyState, nameText, prepare, publicOperation, refNode } from './operations.js';
import { parse, print } from './parser.js';
import { recalculate } from './recalculate.js';
import { broken } from './shift.js';
import { readFile, writeFile } from './storage.js';
import { compareText, decimal, serializeValue, toText } from './values.js';

export { BookError } from './errors.js';

export class Book {
  #state = emptyState();
  #undo = [];
  #redo = [];
  #journal = [];
  #rev = 0;
  #onEvaluate;

  constructor({ onEvaluate } = {}) { this.#onEvaluate = onEvaluate; }
  get rev() { return this.#rev; }

  sheets() { return [...this.#state.sheets.keys()]; }

  names() {
    return [...this.#state.names.keys()].sort(compareText).map((name) => ({
      name, ref: nameText(this.#state.names.get(name)),
    }));
  }

  #sheet(sheet) {
    const cells = this.#state.sheets.get(sheet);
    if (!cells) throw new BookError('NO_SHEET');
    return cells;
  }

  #cell(at) {
    const { sheet, start } = qualified(at);
    return this.#sheet(sheet).get(cellName(start));
  }

  display(at) { return toText(this.#cell(at)?.value ?? null); }

  get(at) {
    const cell = this.#cell(at);
    return { input: cell?.input ?? '', ...serializeValue(cell?.value ?? null) };
  }

  cells(sheet) {
    const cells = this.#sheet(sheet);
    return [...cells.keys()].sort(compareCells).map((at) => {
      const { input, value } = cells.get(at);
      return { at, input, ...serializeValue(value), text: toText(value) };
    });
  }

  apply(raw, { base = this.#rev } = {}) {
    if (!Number.isInteger(base) || base < 0 || base > this.#rev) throw new BookError('BAD_BASE');
    let ops = Array.from(Array.isArray(raw) ? raw : [raw], prepare);
    if (!ops.length) throw new BookError('VALIDATION');
    if (base < this.#rev) {
      if (ops.length > 1 && ops.some(structural)) throw new BookError('STALE_BASE');
      const events = this.#journal.slice(base).flat();
      ops = ops.map((op) => rebase(op, events));
    }
    const before = this.#state;
    const state = cloneState(before);
    const baseline = cloneState(before);
    const forced = new WeakSet();
    const events = [];
    for (const op of ops) {
      applyOperation(state, op, forced);
      if (op.event) {
        events.push(op.event);
        applyEvent(baseline, op.event, forced, { baseline: true });
      }
    }
    recalculate(state, baseline, forced, this.#onEvaluate);
    this.#undo.push(capture(before, state, events));
    this.#redo.length = 0;
    this.#journal.push(events);
    this.#state = state;
    return { rev: ++this.#rev, ops: ops.map(publicOperation) };
  }

  #travel(forward) {
    const source = forward ? this.#redo : this.#undo;
    const target = forward ? this.#undo : this.#redo;
    if (!source.length) throw new BookError(forward ? 'NOTHING_TO_REDO' : 'NOTHING_TO_UNDO');
    const action = source.at(-1);
    const state = restoreState(this.#state, action, forward);
    const events = forward ? action.events : action.events.slice().reverse().map(inverse).filter(Boolean);
    const baseline = cloneState(this.#state);
    const forced = new WeakSet();
    const evaluateEvents = forward ? events : action.events.slice().reverse()
      .map((event) => event.kind === 'copy' ? event : inverse(event)).filter(Boolean);
    for (const event of evaluateEvents) applyEvent(baseline, event, forced, { baseline: true });
    recalculate(state, baseline, forced, this.#onEvaluate);
    source.pop();
    target.push(action);
    this.#journal.push(events);
    this.#state = state;
    return { rev: ++this.#rev };
  }

  undo() { return this.#travel(false); }
  redo() { return this.#travel(true); }

  // The persistence stage replaces this version 1 bridge with a full history file.
  save(file) {
    const sheets = [...this.#state.sheets].map(([name, cells]) => ({
      name, cells: Object.fromEntries([...cells].map(([at, cell]) => [at, cell.tree ? cell.input : cell.value])),
    }));
    const names = Object.fromEntries(this.names().filter(({ ref }) => ref !== '#REF!')
      .map(({ name, ref }) => [name, ref.replaceAll('$', '')]));
    writeFile(file, { sheets, names });
  }

  static open(file, options) {
    const book = new Book(options);
    try {
      const data = readFile(file);
      const state = { sheets: new Map(), names: new Map() };
      for (const { name, cells } of data.sheets) {
        if (!validSheet(name) || state.sheets.has(name)) throw new BookError('BAD_FILE');
        const entries = new Map();
        state.sheets.set(name, entries);
        for (const [at, raw] of Object.entries(cells)) {
          if (at !== cellName(parseCell(at))) throw new BookError('BAD_FILE');
          const cell = legacyCell(raw);
          entries.set(at, cell);
        }
      }
      if (!state.sheets.size) throw new BookError('BAD_FILE');
      for (const [name, text] of Object.entries(data.names)) {
        if (!validName(name)) throw new BookError('BAD_FILE');
        const ref = refNode(qualified(text, { range: true, legacy: true }));
        state.names.set(name, state.sheets.has(ref.sheet) ? ref : broken);
      }
      recalculate(state, { sheets: new Map(), names: new Map() }, new WeakSet(), book.#onEvaluate);
      book.#state = state;
      return book;
    } catch (error) {
      if (error.code === 'BAD_FILE') throw error;
      throw new BookError('BAD_FILE');
    }
  }
}

function legacyCell(raw) {
  if (typeof raw === 'boolean') return { input: toText(raw), value: raw };
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const shortest = String(raw);
    const [significand, exponent] = shortest.split('e');
    let plain = significand;
    if (exponent !== undefined) {
      const negative = significand.startsWith('-');
      const [whole, fraction = ''] = significand.replace('-', '').split('.');
      const digits = whole + fraction;
      const point = whole.length + Number(exponent);
      plain = point <= 0 ? '0.' + '0'.repeat(-point) + digits
        : point >= digits.length ? digits.padEnd(point, '0') : digits.slice(0, point) + '.' + digits.slice(point);
      if (negative) plain = '-' + plain;
    }
    const value = decimal(plain);
    return { input: toText(value), value };
  }
  if (typeof raw !== 'string') throw new BookError('BAD_FILE');
  if (raw.startsWith('=')) {
    try {
      const tree = parse(raw);
      return { input: '=' + print(tree), tree, value: null };
    } catch (error) {
      if (error.code !== 'BAD_FORMULA') throw error;
    }
  }
  return { input: "'" + raw, value: raw };
}

export const createBook = (options) => new Book(options);
export const openBook = (file, options) => Book.open(file, options);
