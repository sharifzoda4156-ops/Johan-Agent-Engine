// Временный адаптер версии 1 (полноценный формат версии 2 будет на этапе 5).
import fs from 'node:fs';
import { BookError } from './errors.js';
import { parseOpAddress } from './address.js';
import { parseDecimalRaw } from './decimal.js';
import { formatFormula, parseFormula } from './parser.js';
import { SCALE, inLimit } from './decimal.js';

export function writeV1(file, book) {
  const sheets = book.sheetList.map((sheet) => {
    const cells = {};
    for (const [addr, cell] of sheet.cells.entries()) {
      if (cell.kind === 'formula') cells[addr] = cell.input;
      else if (cell.kind === 'number') {
        const f = Number(cell.value) / Number(SCALE);
        cells[addr] = f;
      } else cells[addr] = cell.value;
    }
    return { name: sheet.name, cells };
  });
  const names = {};
  for (const { name, ref } of book.names()) {
    if (ref !== '#REF!') names[name] = ref.replaceAll('$', '');
  }
  fs.writeFileSync(file, `${JSON.stringify({ version: 1, sheets, names }, null, 2)}\n`);
}

function numberFromJson(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new BookError('BAD_FILE', 'плохое число');
  const n = parseDecimalRaw(String(v), { exponent: true });
  if (n === null || !inLimit(n)) throw new BookError('BAD_FILE', 'число вне предела');
  return n;
}

export function readV1(file, book) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new BookError('BAD_FILE', 'не JSON');
  }
  if (!data || data.version !== 1) throw new BookError('BAD_FILE', 'неизвестная версия файла');
  if (!Array.isArray(data.sheets)) throw new BookError('BAD_FILE', 'нет листов');
  book.sheetList = [];
  let id = 1;
  for (const rawSheet of data.sheets) {
    if (!rawSheet || typeof rawSheet.name !== 'string') throw new BookError('BAD_FILE', 'плохой лист');
    const sheet = { id: id++, name: rawSheet.name, cells: new Map() };
    const rawCells = rawSheet.cells ?? {};
    for (const [addr, v] of Object.entries(rawCells)) {
      let cell;
      if (typeof v === 'number') cell = { input: String(v), kind: 'number', value: numberFromJson(v) };
      else if (typeof v === 'boolean') cell = { input: String(v).toUpperCase(), kind: 'bool', value: v };
      else if (typeof v === 'string') {
        if (v.startsWith('=')) {
          try {
            const ast = parseFormula(v);
            cell = { input: formatFormula(ast), kind: 'formula', ast, value: null };
          } catch (e) {
            if (e instanceof BookError) cell = { input: v, kind: 'text', value: v };
            else throw e;
          }
        } else cell = { input: v, kind: 'text', value: v };
      } else throw new BookError('BAD_FILE', 'плохое значение ячейки');
      sheet.cells.set(addr, cell);
    }
    book.sheetList.push(sheet);
  }
  book.nextSheetId = id;
  book.nameDefs = new Map();
  const rawNames = data.names ?? {};
  for (const [name, ref] of Object.entries(rawNames)) {
    try {
      const parsed = parseOpAddress(ref, { range: true });
      if (!book.getSheetByName(parsed.sheet)) book.nameDefs.set(name, '#REF!');
      else book.nameDefs.set(name, { sheet: parsed.sheet, from: parsed.from, to: parsed.to });
    } catch {
      throw new BookError('BAD_FILE', 'плохое имя');
    }
  }
}
