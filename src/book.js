import { cellName, compareCells, parseAddress, parseCell } from './address.js';
import { BookError } from './errors.js';
import { Evaluator } from './evaluator.js';
import { formatFormula, parse } from './parser.js';
import { renameInFormula, shiftRows } from './shift.js';
import { readFile, writeFile } from './storage.js';
import { displayValue, parseLiteralInput, toPublicValue } from './values.js';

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
    return displayValue(this.evaluator.value(sheet, addr));
  }

  get(at) {
    const { sheet, addr } = parseAddress(at);
    this.#need(sheet);
    const raw = this.sheetCells(sheet)[addr];
    const value = this.evaluator.value(sheet, addr);
    return {
      input: raw === undefined ? '' : String(raw),
      type: value.type,
      value: toPublicValue(value),
    };
  }

  /** Заполненные ячейки листа построчно. */
  cells(sheet) {
    this.#need(sheet);
    const cells = this.sheetCells(sheet);
    return Object.keys(cells).sort(compareCells).map((addr) => {
      const value = this.evaluator.value(sheet, addr);
      return {
        at: addr,
        input: String(cells[addr]),
        type: value.type,
        value: toPublicValue(value),
        text: displayValue(value),
      };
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
    this.evaluator = new Evaluator(this);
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
      const ast = parse(input);
      cells[addr] = formatFormula(ast);
    } else {
      parseLiteralInput(input);
      cells[addr] = input;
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
