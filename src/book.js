import { cellName, compareCells, parseAddress, parseCell } from './address.js';
import { BookError } from './errors.js';
import { Evaluator } from './evaluator.js';
import { parse } from './parser.js';
import { renameInFormula, shiftRows } from './shift.js';
import { readFile, writeFile } from './storage.js';
import { Fail, parseInput, toText, typeOf } from './values.js';

/**
 * Книга: листы с ячейками. Ячейка хранит введённое: число, текст, логическое значение
 * или формулу строкой с `=` в начале.
 */
export class Book {
  constructor() {
    this.data = { sheets: [{ name: 'Sheet1', cells: {} }], names: {} };
    this.evaluator = new Evaluator(this);
    this.last = null; // состояние до последней правки
  }

  // ---- чтение

  sheets() {
    return this.data.sheets.map((s) => s.name);
  }

  sheetCells(name) {
    return this.data.sheets.find((s) => s.name === name)?.cells;
  }

  nameRef(name) {
    return this.data.names[name];
  }

  names() {
    return Object.keys(this.data.names).sort().map((name) => ({ name, ref: this.data.names[name] }));
  }

  /** Значение так, как его видит человек. */
  display(at) {
    const { sheet, addr } = parseAddress(at);
    this.#need(sheet);
    return toText(this.evaluator.value(sheet, addr));
  }

  get(at) {
    const { sheet, addr } = parseAddress(at);
    this.#need(sheet);
    const raw = this.sheetCells(sheet)[addr];
    const value = this.evaluator.value(sheet, addr);
    return { input: raw === undefined ? '' : toText(raw), type: typeOf(value), value: toText(value) };
  }

  /** Заполненные ячейки листа построчно. */
  cells(sheet) {
    this.#need(sheet);
    const cells = this.sheetCells(sheet);
    return Object.keys(cells).sort(compareCells).map((addr) => {
      const value = this.evaluator.value(sheet, addr);
      return { at: addr, input: toText(cells[addr]), type: typeOf(value), value: toText(value), text: toText(value) };
    });
  }

  // ---- правка

  /** Применяет операцию или список операций. */
  apply(ops) {
    this.last = structuredClone(this.data.sheets);
    for (const op of Array.isArray(ops) ? ops : [ops]) this.#applyOne(op);
    this.evaluator = new Evaluator(this);
  }

  undo() {
    if (!this.last) throw new BookError('NOTHING_TO_UNDO', 'нечего отменять');
    this.data.sheets = this.last;
    this.last = null;
  }

  #applyOne(op) {
    switch (op.op) {
      case 'set': return this.#set(op);
      case 'insertRows': return this.#shift(op.sheet, op.at, op.count ?? 1);
      case 'deleteRows': return this.#shift(op.sheet, op.at, -(op.count ?? 1));
      case 'addSheet':
        if (this.sheetCells(op.name)) throw new BookError('SHEET_EXISTS', `лист ${op.name} уже есть`);
        this.data.sheets.push({ name: op.name, cells: {} });
        return undefined;
      case 'renameSheet': return this.#rename(op);
      case 'defineName':
        parseAddress(op.ref.split(':')[0]);
        this.data.names[op.name] = op.ref;
        return undefined;
      default: throw new BookError('VALIDATION', `неизвестная операция ${op.op}`);
    }
  }

  #set({ at, input }) {
    const { sheet, addr } = parseAddress(at);
    this.#need(sheet);
    const cells = this.sheetCells(sheet);
    if (input === '') delete cells[addr];
    else if (input[0] === '=') {
      parse(input);
      cells[addr] = input;
    } else {
      try { cells[addr] = parseInput(input); }
      catch (error) { if (error instanceof Fail) throw new BookError('VALIDATION'); throw error; }
    }
  }

  #shift(target, at, delta) {
    this.#need(target);
    for (const sheet of this.data.sheets) {
      for (const [addr, raw] of Object.entries(sheet.cells)) {
        if (typeof raw === 'string' && raw[0] === '=') sheet.cells[addr] = shiftRows(raw, sheet.name, target, at, delta);
      }
    }
    const moved = {};
    for (const [addr, raw] of Object.entries(this.sheetCells(target))) {
      const { row, col } = parseCell(addr);
      if (row < at) moved[addr] = raw;
      else if (delta > 0 || row >= at - delta) moved[cellName({ row: row + delta, col })] = raw;
    }
    this.data.sheets.find((s) => s.name === target).cells = moved;
  }

  #rename({ sheet, name }) {
    this.#need(sheet);
    if (this.sheetCells(name)) throw new BookError('SHEET_EXISTS', `лист ${name} уже есть`);
    this.data.sheets.find((s) => s.name === sheet).name = name;
    for (const { cells } of this.data.sheets) {
      for (const [addr, raw] of Object.entries(cells)) {
        if (typeof raw === 'string' && raw[0] === '=') cells[addr] = renameInFormula(raw, sheet, name);
      }
    }
  }

  #need(sheet) {
    if (!this.sheetCells(sheet)) throw new BookError('NO_SHEET', `нет листа ${sheet}`);
  }

  save(file) {
    writeFile(file, this.data);
  }
}

export function createBook() {
  return new Book();
}

export function openBook(file) {
  const book = new Book();
  book.data = readFile(file);
  return book;
}
