// Книга — публичный интерфейс: чтение, пачки операций, отмена, файл.
import { cellKey, keyName } from './coords.js';
import { BookError } from './errors.js';
import { compareText, plain, toText, typeOf } from './values.js';
import { parseAddress } from './formula.js';
import { Model, inverse, nameText } from './model.js';
import { STRUCTURAL, execute, parseOp } from './ops.js';
import { rebase } from './rebase.js';
import { invertChange } from './refs.js';
import { readFile, writeFile } from './storage.js';
import { Sheet } from './sheet.js';

export class Book {
  #model;
  #rev = 0;
  #done = []; // {p: действия, g: правки адресов}
  #undone = [];
  #log = new Map(); // ревизия -> правки адресов; только непустые

  constructor(model, { rev = 0, done = [], undone = [], log = new Map() } = {}) {
    this.#model = model;
    this.#rev = rev;
    this.#done = done;
    this.#undone = undone;
    this.#log = log;
  }

  get rev() {
    return this.#rev;
  }

  // ---- чтение

  #need(name) {
    const sheet = this.#model.sheet(name);
    if (!sheet) throw new BookError('NO_SHEET', `нет листа ${name}`);
    return sheet;
  }

  #value(at) {
    const ref = parseAddress(at);
    if (!ref || ref.b) throw new BookError('VALIDATION', `неверный адрес: ${at}`);
    const cell = this.#need(ref.sheet).cells.get(cellKey(ref.a.r, ref.a.c));
    return { input: cell?.input ?? '', value: cell?.value ?? null };
  }

  get(at) {
    const { input, value } = this.#value(at);
    return { input, type: typeOf(value), value: plain(value) };
  }

  /** Значение так, как его видит человек. */
  display(at) {
    return toText(this.#value(at).value);
  }

  /** Заполненные ячейки листа построчно. */
  cells(name) {
    const sheet = this.#need(name);
    return sheet.keys.map((key) => {
      const { input, value } = sheet.cells.get(key);
      return { at: keyName(key), input, type: typeOf(value), value: plain(value), text: toText(value) };
    });
  }

  sheets() {
    return this.#model.sheets.map((s) => s.name);
  }

  names() {
    return [...this.#model.names.keys()].sort(compareText).map((name) => ({ name, ref: nameText(this.#model.names.get(name)) }));
  }

  // ---- правка

  /** Правки адресов всех ревизий после `base` по порядку. */
  #since(base) {
    const out = [];
    for (const [rev, changes] of this.#log) if (rev > base) for (const change of changes) out.push(change);
    return out;
  }

  apply(ops, { base = this.#rev } = {}) {
    const list = Array.isArray(ops) ? ops : [ops];
    if (!list.length) throw new BookError('VALIDATION', 'пустая пачка');
    let parsed = list.map(parseOp);
    if (!Number.isInteger(base) || base < 0 || base > this.#rev) throw new BookError('BAD_BASE', `нет ревизии ${base}`);
    if (base < this.#rev) {
      if (parsed.length > 1 && parsed.some((op) => STRUCTURAL.has(op.op))) {
        throw new BookError('STALE_BASE', 'пачку со структурной правкой нужно составить заново');
      }
      const changes = this.#since(base);
      parsed = parsed.map((op) => rebase(op, changes));
    }
    const journal = [];
    const results = [];
    try {
      for (const op of parsed) results.push(execute(this.#model, journal, op));
    } catch (e) {
      this.#model.rollback(journal);
      throw e;
    }
    const changes = results.flatMap((r) => (r.change ? [r.change] : []));
    this.#done.push({ p: journal.map(([action]) => action), g: changes });
    this.#undone = [];
    this.#commit(changes);
    return { rev: this.#rev, ops: results.map((r) => r.op) };
  }

  /** Пересчитывает и заводит новую ревизию; `changes` — как она сдвинула адреса. */
  #commit(changes) {
    this.#rev++;
    if (changes.length) this.#log.set(this.#rev, changes);
    this.#model.recalculate();
  }

  #replay(actions) {
    const journal = [];
    for (const action of actions) this.#model.perform(action, journal);
  }

  undo() {
    const entry = this.#done.pop();
    if (!entry) throw new BookError('NOTHING_TO_UNDO', 'нечего отменять');
    this.#replay(entry.p.map(inverse).reverse());
    this.#undone.push(entry);
    this.#commit(entry.g.map(invertChange).reverse());
    return { rev: this.#rev };
  }

  redo() {
    const entry = this.#undone.pop();
    if (!entry) throw new BookError('NOTHING_TO_REDO', 'нечего повторять');
    this.#replay(entry.p);
    this.#done.push(entry);
    this.#commit(entry.g);
    return { rev: this.#rev };
  }

  save(file) {
    writeFile(file, { model: this.#model, rev: this.#rev, done: this.#done, undone: this.#undone, log: this.#log });
  }
}

export function createBook({ onEvaluate } = {}) {
  const model = new Model(onEvaluate);
  model.sheets.push(new Sheet('Sheet1'));
  return new Book(model);
}

export function openBook(file, { onEvaluate } = {}) {
  const model = new Model(onEvaluate);
  return new Book(model, readFile(file, model));
}
