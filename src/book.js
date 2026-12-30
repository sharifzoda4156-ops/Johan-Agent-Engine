import { cellName, compareCells, qualified } from './address.js';
import { BookError } from './errors.js';
import { capture, inverse, rebase, restoreState } from './history.js';
import { applyEvent, applyOperation, cloneState, emptyState, isStructural, nameText, prepare, publicOperation } from './operations.js';
import { markCycles, recalculate } from './recalculate.js';
import { readFile, writeFile } from './storage.js';
import { compareText, serializeValue, toText } from './values.js';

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
    const inputs = Array.isArray(raw) ? raw : [raw];
    if (!inputs.length) throw new BookError('VALIDATION');
    if (base < this.#rev && inputs.length > 1 && inputs.some((operation) => isStructural(operation?.op))) {
      throw new BookError('STALE_BASE');
    }
    const pendingEvents = base < this.#rev ? this.#journal.slice(base).flat() : [];
    const result = [];
    const before = this.#state;
    const state = cloneState(before);
    const baseline = cloneState(before);
    const forced = new WeakSet();
    const events = [];
    for (const input of inputs) {
      const prepared = prepare(input);
      const op = pendingEvents.length ? rebase(prepared, pendingEvents) : prepared;
      applyOperation(state, op, forced);
      if (op.event) {
        events.push(op.event);
        applyEvent(baseline, op.event, forced, { baseline: true });
      }
      result.push(publicOperation(op));
    }
    recalculate(state, baseline, forced, this.#onEvaluate);
    this.#undo.push(capture(before, state, events));
    this.#redo.length = 0;
    this.#journal.push(events);
    this.#state = state;
    return { rev: ++this.#rev, ops: result };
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

  save(file) {
    writeFile(file, this.#state, this.#rev, { undo: this.#undo, redo: this.#redo, journal: this.#journal });
  }

  static open(file, options) {
    const book = new Book(options);
    const { state, legacy, rev, undo, redo, journal } = readFile(file);
    if (legacy) recalculate(state, { sheets: new Map(), names: new Map() }, new WeakSet(), book.#onEvaluate);
    else markCycles(state);
    book.#state = state;
    book.#rev = rev;
    book.#undo = undo;
    book.#redo = redo;
    book.#journal = journal;
    return book;
  }
}

export const createBook = (options) => new Book(options);
export const openBook = (file, options) => Book.open(file, options);
