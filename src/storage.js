// Файл книги версии 2 (канонический JSON) и чтение версии 1.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { BookError } from './errors.js';
import { compareCodePoints, compareCells, isIdentifier, isSheetName, parseCell, cellName, parseRefString, quoteSheet } from './address.js';
import { parse, renderFormula } from './parser.js';
import {
  canonicalInput, parseInputValue, typeOf, valueFromStored, valueToJson,
  CellError, isError,
} from './values.js';
import { parseDecimal, inRange } from './decimal.js';

const ERROR_CODES = new Set(['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A', '#CYCLE!']);

function bad(msg) {
  throw new BookError('BAD_FILE', msg);
}

export function canonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort(compareCodePoints);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function encodeRecord(rec) {
  const type = typeOf(rec.value);
  const value = valueToJson(rec.value);
  const input = rec.kind === 'formula' ? rec.text : rec.input;
  return { input, type, value };
}

export function bookToObject(book) {
  const sheets = book.sheetList.map((sheet) => {
    const cells = {};
    for (const [addr, rec] of sheet.cells) {
      cells[addr] = encodeRecord(rec);
    }
    return { name: sheet.name, cells };
  });
  const names = {};
  for (const { name, ref } of book.names()) {
    names[name] = ref;
  }
  let history = {};
  try {
    history = book.exportHistory();
  } catch (e) {
    history = {};
  }
  return {
    history,
    names,
    rev: book.rev,
    sheets,
    v: 2,
  };
}

export function writeBookFile(file, book) {
  const text = `${canonicalJson(bookToObject(book))}\n`;
  const dir = path.dirname(file);
  const base = path.basename(file);
  const tmp = path.join(dir, `.${base}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
}

function parseCellRecord(sheetName, addr, rec, historyIds) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) bad('ячейка должна быть объектом');
  const keys = Object.keys(rec);
  for (const k of keys) {
    if (!['input', 'type', 'value'].includes(k)) bad(`лишнее поле ячейки ${k}`);
  }
  if (!('input' in rec) || !('type' in rec) || !('value' in rec)) bad('неполная ячейка');
  if (typeof rec.input !== 'string') bad('input должен быть строкой');
  const type = rec.type;
  if (!['number', 'text', 'bool', 'error', 'empty'].includes(type)) bad('неизвестный тип ячейки');
  const value = valueFromStored(type, rec.value, 'BAD_FILE');
  if (rec.input.startsWith('=')) {
    let ast;
    try {
      ast = parse(rec.input);
    } catch (e) {
      bad('формулу нельзя разобрать');
    }
    const text = renderFormula(ast);
    let id = null;
    if (Array.isArray(historyIds)) {
      const found = historyIds.find((row) => Array.isArray(row) && row[0] === sheetName && row[1] === addr);
      if (found && Number.isSafeInteger(found[2])) id = found[2];
    }
    return { kind: 'formula', id: id ?? null, text, ast, value, cycle: false };
  }
  if (type === 'empty') bad('пустая ячейка не хранится в файле');
  if (type === 'error') bad('ошибка без формулы');
  return { kind: 'value', value, input: rec.input };
}

function loadV2(data, book) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) bad('корень файла должен быть объектом');
  if (data.v !== 2) bad('версия файла не 2');
  const keys = Object.keys(data);
  for (const k of keys) {
    if (!['history', 'names', 'rev', 'sheets', 'v'].includes(k)) bad(`лишнее поле файла ${k}`);
  }
  if (!Number.isSafeInteger(data.rev) || data.rev < 0) bad('неверная ревизия');
  if (!Array.isArray(data.sheets) || data.sheets.length === 0) bad('нет листов');
  if (!data.names || typeof data.names !== 'object' || Array.isArray(data.names)) bad('неверные имена');
  const history = data.history;
  if (!history || typeof history !== 'object' || Array.isArray(history)) bad('неверная история');
  if (!Array.isArray(history.revs) || history.revs.length !== data.rev) bad('история не совпадает с ревизией');
  if (!Array.isArray(history.undo) || !Array.isArray(history.redo)) bad('неверные стеки истории');
  if (history.ids !== undefined && !Array.isArray(history.ids)) bad('неверные id формул');
  const usedNames = new Set();
  const sheets = [];
  let maxSheetId = 0;
  let needFreshId = false;
  const historySheetIds = Array.isArray(history.sheetIds) ? history.sheetIds : [];
  for (const sheetData of data.sheets) {
    if (!sheetData || typeof sheetData !== 'object' || Array.isArray(sheetData)) bad('лист должен быть объектом');
    for (const k of Object.keys(sheetData)) {
      if (!['name', 'cells'].includes(k)) bad(`лишнее поле листа ${k}`);
    }
    if (typeof sheetData.name !== 'string' || !isSheetName(sheetData.name)) bad('неверное имя листа');
    if (usedNames.has(sheetData.name)) bad('повторяющееся имя листа');
    usedNames.add(sheetData.name);
    if (!sheetData.cells || typeof sheetData.cells !== 'object' || Array.isArray(sheetData.cells)) bad('неверные ячейки');
    const cells = new Map();
    for (const [addr, recData] of Object.entries(sheetData.cells)) {
      let c;
      try { c = parseCell(addr); } catch { bad('неверный адрес ячейки'); }
      if (cellName(c) !== addr) bad('адрес ячейки не канонический');
      const rec = parseCellRecord(sheetData.name, addr, recData, history.ids);
      if (rec.kind === 'formula' && rec.id === null) needFreshId = true;
      cells.set(addr, rec);
    }
    let id = 0;
    const hid = historySheetIds.find((row) => Array.isArray(row) && row[0] === sheetData.name);
    if (hid && Number.isSafeInteger(hid[1])) id = hid[1];
    if (!id) id = ++maxSheetId;
    if (id > maxSheetId) maxSheetId = id;
    sheets.push({ id, name: sheetData.name, cells, version: 0, indexCache: null });
  }
  // уникальность id листов
  const seenSheetIds = new Set();
  for (const s of sheets) {
    if (seenSheetIds.has(s.id)) {
      bad('повторяющийся id листа');
    }
    seenSheetIds.add(s.id);
  }
  const names = new Map();
  for (const [name, ref] of Object.entries(data.names)) {
    if (!isIdentifier(name) || ['TRUE', 'FALSE'].includes(name.toUpperCase())) bad('неверное имя диапазона');
    if (typeof ref !== 'string') bad('ссылка имени должна быть строкой');
    if (ref === '#REF!') { names.set(name, null); continue; }
    let parsed;
    try {
      parsed = parseRefString(ref, { allowAbs: true, allowRange: true, code: 'BAD_FILE' });
    } catch {
      bad('неверная ссылка имени');
    }
    names.set(name, {
      sheet: parsed.sheet,
      from: { col: parsed.from.col, row: parsed.from.row },
      to: parsed.to ? { col: parsed.to.col, row: parsed.to.row } : null,
    });
  }
  book.sheetList = sheets;
  book.nameMap = names;
  book.rev = data.rev;
  book.timeline = [];
  book.undoStack = [];
  book.redoStack = [];
  book.nextSheetId = Math.max(maxSheetId, history.nextSheetId ?? 1) + 1;
  book.nextFormulaId = history.nextFormulaId ?? 1;
  let maxFormulaId = 0;
  for (const s of sheets) for (const rec of s.cells.values()) if (rec.kind === 'formula' && Number.isSafeInteger(rec.id)) maxFormulaId = Math.max(maxFormulaId, rec.id);
  for (const e of history.undo) {
    if (e && e.patch && e.patch.cells) {
      for (const sid of Object.keys(e.patch.cells)) {
        for (const rec of Object.values(e.patch.cells[sid] ?? {})) {
          if (rec && rec.k === 'f' && Number.isSafeInteger(rec.id)) maxFormulaId = Math.max(maxFormulaId, rec.id);
        }
      }
    }
  }
  if (book.nextFormulaId <= maxFormulaId) book.nextFormulaId = maxFormulaId + 1;
  try {
    book.importHistory(history);
  } catch (e) {
    if (e instanceof BookError) throw e;
    if (e && e.code === 'BAD_FILE') throw e;
    bad('неверная история');
  }
  // Присвоить id формулам без id в истории
  for (const s of sheets) {
    for (const rec of s.cells.values()) {
      if (rec.kind === 'formula' && !Number.isSafeInteger(rec.id)) {
        rec.id = book.nextFormulaId++;
      }
    }
  }
  if (book.nextFormulaId <= maxFormulaId) book.nextFormulaId = maxFormulaId + 1;
  book.rebuildFormulaLoc();
}

function loadV1(data, book) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) bad('корень файла должен быть объектом');
  if (data.version !== 1) bad('неизвестная версия файла');
  if (!Array.isArray(data.sheets) || data.sheets.length === 0) bad('нет листов');
  const used = new Set();
  const sheets = [];
  let sid = 0;
  let fid = 1;
  const parseV1Number = (n) => {
    if (typeof n !== 'number' || !Number.isFinite(n)) bad('неверное число');
    if (Math.abs(n) >= 1e18) bad('число вне предела');
    const text = String(n);
    const scaled = parseDecimal(text);
    if (scaled === null || !inRange(scaled)) bad('число вне предела');
    return scaled;
  };
  for (const sheetData of data.sheets) {
    if (!sheetData || typeof sheetData !== 'object' || Array.isArray(sheetData)) bad('неверный лист');
    if (typeof sheetData.name !== 'string' || !isSheetName(sheetData.name)) bad('неверное имя листа');
    if (used.has(sheetData.name)) bad('повторяющееся имя листа');
    used.add(sheetData.name);
    if (!sheetData.cells || typeof sheetData.cells !== 'object' || Array.isArray(sheetData.cells)) bad('неверные ячейки');
    const cells = new Map();
    for (const [addr, raw] of Object.entries(sheetData.cells)) {
      let c;
      try { c = parseCell(addr); } catch { bad('неверный адрес ячейки'); }
      if (cellName(c) !== addr) bad('адрес ячейки не канонический');
      if (typeof raw === 'number') {
        const value = parseV1Number(raw);
        cells.set(addr, { kind: 'value', value, input: canonicalInput('number', value) });
      } else if (typeof raw === 'boolean') {
        cells.set(addr, { kind: 'value', value: raw, input: canonicalInput('bool', raw) });
      } else if (typeof raw === 'string') {
        if (raw.startsWith('=')) {
          let ast = null;
          try { ast = parse(raw); } catch { ast = null; }
          if (ast) {
            const text = renderFormula(ast);
            cells.set(addr, { kind: 'formula', id: fid++, text, ast, value: null, cycle: false });
          } else {
            cells.set(addr, { kind: 'value', value: raw, input: canonicalInput('text', raw) });
          }
        } else {
          cells.set(addr, { kind: 'value', value: raw, input: canonicalInput('text', raw) });
        }
      } else {
        bad('значение ячейки не того вида');
      }
    }
    sheets.push({ id: ++sid, name: sheetData.name, cells, version: 0, indexCache: null });
  }
  const names = new Map();
  if (data.names !== undefined) {
    if (!data.names || typeof data.names !== 'object' || Array.isArray(data.names)) bad('неверные имена');
    for (const [name, ref] of Object.entries(data.names)) {
      if (!isIdentifier(name) || ['TRUE', 'FALSE'].includes(name.toUpperCase())) bad('неверное имя диапазона');
      if (typeof ref !== 'string') bad('ссылка имени должна быть строкой');
      let parsed;
      try {
        parsed = parseRefString(ref, { allowAbs: false, allowRange: true, code: 'BAD_FILE' });
      } catch {
        const bang = ref.lastIndexOf('!');
        if (bang < 1) bad('неверная ссылка имени');
        const rawSheet = ref.slice(0, bang);
        const rest = ref.slice(bang + 1);
        if (rawSheet.startsWith("'") || !isSheetName(rawSheet)) bad('неверная ссылка имени');
        try {
          parsed = parseRefString(`${quoteSheet(rawSheet)}!${rest}`, { allowAbs: false, allowRange: true, code: 'BAD_FILE' });
        } catch {
          bad('неверная ссылка имени');
        }
      }
      if (!used.has(parsed.sheet)) {
        names.set(name, null);
      } else {
        names.set(name, {
          sheet: parsed.sheet,
          from: { col: parsed.from.col, row: parsed.from.row },
          to: parsed.to ? { col: parsed.to.col, row: parsed.to.row } : null,
        });
      }
    }
  }
  book.sheetList = sheets;
  book.nameMap = names;
  book.rev = 0;
  book.timeline = [];
  book.undoStack = [];
  book.redoStack = [];
  book.nextSheetId = sid + 1;
  book.nextFormulaId = fid;
  book.rebuildFormulaLoc();
  // Вычислить формулы (значений в версии 1 нет)
  book.evaluateAllFormulas();
}

export function readBookFile(file, book) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    bad('файл недоступен');
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    bad('не JSON');
  }
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    if (data.v === 2) return loadV2(data, book);
    if (data.version === 1) return loadV1(data, book);
  }
  bad('неизвестная версия файла');
}
