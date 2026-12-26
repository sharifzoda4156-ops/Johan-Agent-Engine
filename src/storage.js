// Файл книги: версия 2 (канонический JSON) и чтение старой версии 1.
import fs from 'node:fs';
import path from 'node:path';
import { BookError } from './errors.js';
import {
  isIdentifier, isSheetName, formatNameRef, parseCell, formatCellNoAbs,
} from './address.js';
import { inLimit, formatNumber, parseDecimalRaw } from './decimal.js';
import { formatFormula, parseFormula } from './parser.js';
import { CellError, compareStrings, parseStoredValue, serializeValue } from './values.js';

const HISTORY_FORMAT = 'gridbook-history-v1';

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function badFile(msg = 'плохой файл') {
  throw new BookError('BAD_FILE', msg);
}

/** Канонический JSON: ключи по кодовым точкам Unicode, без пробелов, не-ASCII как есть. */
export function canonicalStringify(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'string' || t === 'number' || t === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalStringify(v)).join(',')}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort(compareStrings);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(',')}}`;
  }
  badFile('несериализуемое значение');
}

function cloneOp(op) {
  const keys = Object.keys(op).filter((k) => op[k] !== undefined);
  const out = {};
  for (const k of keys) out[k] = op[k];
  return JSON.parse(JSON.stringify(out));
}

function parseNameRefText(text) {
  if (typeof text !== 'string' || text.length === 0) badFile('плохая ссылка имени');
  let ast;
  try {
    ast = parseFormula(`=${text}`);
  } catch {
    badFile('плохая ссылка имени');
  }
  if (ast.type === 'ref' && ast.sheet !== null) {
    return {
      sheet: ast.sheet,
      from: { row: ast.addr.row, col: ast.addr.col },
      to: null,
    };
  }
  if (ast.type === 'range' && ast.sheet !== null) {
    return {
      sheet: ast.sheet,
      from: { row: ast.from.row, col: ast.from.col },
      to: { row: ast.to.row, col: ast.to.col },
    };
  }
  badFile('плохая ссылка имени');
}

function serializeNamesMap(map) {
  const names = {};
  const keys = [...map.keys()].sort(compareStrings);
  for (const name of keys) {
    const def = map.get(name);
    if (def === '#REF!' || def === null || def === undefined) names[name] = '#REF!';
    else names[name] = formatNameRef(def.sheet, def.from, def.to);
  }
  return names;
}

function parseNamesMap(raw, { allowMissingSheet = false, existingSheets = null } = {}) {
  if (!isPlainObject(raw)) badFile('плохие имена');
  const out = new Map();
  for (const [name, value] of Object.entries(raw)) {
    if (!isIdentifier(name)) badFile('плохое имя');
    const up = name.toUpperCase();
    if (up === 'TRUE' || up === 'FALSE') badFile('плохое имя');
    if (typeof value !== 'string') badFile('плохая ссылка имени');
    if (value === '#REF!') {
      out.set(name, '#REF!');
      continue;
    }
    const def = parseNameRefText(value);
    if (!allowMissingSheet && existingSheets && !existingSheets.has(def.sheet)) {
      out.set(name, '#REF!');
    } else {
      out.set(name, def);
    }
  }
  return out;
}

function parseCellFields(raw) {
  if (!isPlainObject(raw)) badFile('плохая ячейка');
  const keys = Object.keys(raw);
  for (const k of keys) {
    if (k !== 'input' && k !== 'type' && k !== 'value') badFile('лишнее поле ячейки');
  }
  if (typeof raw.input !== 'string') badFile('плохой input ячейки');
  if (typeof raw.type !== 'string') badFile('плохой type ячейки');
  const type = raw.type;
  if (type !== 'number' && type !== 'text' && type !== 'bool' && type !== 'error' && type !== 'empty') {
    badFile('плохой type ячейки');
  }
  if (!('value' in raw)) badFile('нет value ячейки');
  const val = parseStoredValue(type, raw.value);
  if (val === null && type !== 'empty') badFile('значение не того вида');
  if (type === 'empty' && raw.value !== null) badFile('значение не того вида');
  const input = raw.input;
  if (input[0] === '=') {
    let ast;
    try {
      ast = parseFormula(input);
    } catch {
      badFile('плохая формула');
    }
    return { input: formatFormula(ast), kind: 'formula', ast, value: val };
  }
  const kind = type === 'text' ? 'text' : type === 'number' ? 'number' : type === 'bool' ? 'bool' : type;
  return { input, kind, ast: null, value: val };
}

function cellFields(cell) {
  const sv = serializeValue(cell.value);
  return { input: cell.input, type: sv.type, value: sv.value };
}

function serializePatch(patch, cellId) {
  const changes = [...patch.cellChanges.values()].map((e) => ({
    sheet: e.sheet.id,
    addr: e.addr,
    before: e.before ? cellId.get(e.before) : null,
    after: e.after ? cellId.get(e.after) : null,
  }));
  changes.sort((a, b) => a.sheet - b.sheet || compareStrings(a.addr, b.addr));
  return {
    cellChanges: changes,
    metaBefore: patch.metaBefore.map(({ sheet, name }) => ({ sheet: sheet.id, name })),
    metaAfter: patch.metaAfter.map(({ sheet, name }) => ({ sheet: sheet.id, name })),
    namesBefore: serializeNamesMap(patch.namesBefore),
    namesAfter: serializeNamesMap(patch.namesAfter),
  };
}

function buildDocument(book) {
  const sheetSet = new Set(book.sheetList);
  const allEntries = [...book.undoStack, ...book.redoStack];
  for (const entry of allEntries) {
    const p = entry.patch;
    for (const m of p.metaBefore) sheetSet.add(m.sheet);
    for (const m of p.metaAfter) sheetSet.add(m.sheet);
    for (const e of p.cellChanges.values()) sheetSet.add(e.sheet);
  }
  const sheetObjects = [...sheetSet].sort((a, b) => a.id - b.id);

  const cellId = new Map();
  const cellList = [];
  const visitCell = (cell) => {
    if (!cell) return null;
    if (cellId.has(cell)) return cellId.get(cell);
    const id = String(cellList.length + 1);
    cellId.set(cell, id);
    cellList.push(cell);
    if (cell.origin) visitCell(cell.origin);
    return id;
  };

  for (const sheet of sheetObjects) {
    const addrs = [...sheet.cells.keys()].sort(compareStrings);
    for (const addr of addrs) visitCell(sheet.cells.get(addr));
  }
  for (const entry of allEntries) {
    const changes = [...entry.patch.cellChanges.values()].sort((a, b) => a.sheet.id - b.sheet.id || compareStrings(a.addr, b.addr));
    for (const e of changes) {
      visitCell(e.before);
      visitCell(e.after);
    }
  }

  const cellsRegistry = {};
  for (const cell of cellList) {
    const sv = serializeValue(cell.value);
    cellsRegistry[cellId.get(cell)] = {
      input: cell.input,
      origin: cell.origin ? cellId.get(cell.origin) : null,
      type: sv.type,
      value: sv.value,
    };
  }

  const sheetsRegistry = {};
  for (const sheet of sheetObjects) {
    const cells = {};
    const addrs = [...sheet.cells.keys()].sort(compareStrings);
    for (const addr of addrs) cells[addr] = cellId.get(sheet.cells.get(addr));
    sheetsRegistry[String(sheet.id)] = { name: sheet.name, cells };
  }

  const topSheets = book.sheetList.map((sheet) => {
    const cells = {};
    const addrs = [...sheet.cells.keys()].sort(compareStrings);
    for (const addr of addrs) cells[addr] = cellFields(sheet.cells.get(addr));
    return { name: sheet.name, cells };
  });

  const namesObj = {};
  for (const { name, ref } of book.names()) namesObj[name] = ref;

  const undo = book.undoStack.map((entry) => ({
    effectOps: entry.effectOps.map(cloneOp),
    patch: serializePatch(entry.patch, cellId),
    touchedRects: (entry.touchedRects ?? []).map((r) => ({
      sheetId: r.sheetId, r1: r.r1, r2: r.r2, c1: r.c1, c2: r.c2,
    })),
  }));
  const redo = book.redoStack.map((entry) => ({
    effectOps: entry.effectOps.map(cloneOp),
    patch: serializePatch(entry.patch, cellId),
    touchedRects: (entry.touchedRects ?? []).map((r) => ({
      sheetId: r.sheetId, r1: r.r1, r2: r.r2, c1: r.c1, c2: r.c2,
    })),
  }));

  const history = {
    format: HISTORY_FORMAT,
    nextSheetId: book.nextSheetId,
    current: book.sheetList.map((s) => s.id),
    revisions: book.revisions.map((r) => ({ ops: r.ops.map(cloneOp) })),
    undo,
    redo,
    cells: cellsRegistry,
    sheets: sheetsRegistry,
  };

  return {
    history,
    names: namesObj,
    rev: book.revNum,
    sheets: topSheets,
    v: 2,
  };
}

export function writeV2(file, book) {
  const text = `${canonicalStringify(buildDocument(book))}\n`;
  const dir = path.dirname(file);
  const base = path.basename(file);
  const tmp = path.join(dir, `.${base}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', 0o666);
    fs.writeFileSync(fd, text, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, file);
  } catch (e) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
}

function validateOpObject(op) {
  if (!isPlainObject(op) || typeof op.op !== 'string') badFile('плохая операция истории');
  return cloneOp(op);
}

function validateOpsArray(arr) {
  if (!Array.isArray(arr)) badFile('плохой список операций истории');
  return arr.map(validateOpObject);
}

function parseTouchedRects(arr, sheetIds) {
  if (!Array.isArray(arr)) badFile('плохие затронутые области');
  return arr.map((r) => {
    if (!isPlainObject(r)) badFile('плохая область');
    for (const k of ['sheetId', 'r1', 'r2', 'c1', 'c2']) {
      if (!Number.isInteger(r[k])) badFile('плохая область');
    }
    if (!sheetIds.has(r.sheetId)) badFile('плохая область');
    return { sheetId: r.sheetId, r1: r.r1, r2: r.r2, c1: r.c1, c2: r.c2 };
  });
}

function parseHistory(data, book, topParsedSheets) {
  const rev = data.rev;
  const history = data.history;
  if (history === undefined || history === null) return null;
  if (!isPlainObject(history)) badFile('плохая история');
  if (history.format !== HISTORY_FORMAT) {
    // История чужого/упрощённого вида: открываем значения, без отмены и повтора.
    return null;
  }
  const allowed = new Set(['format', 'nextSheetId', 'current', 'revisions', 'undo', 'redo', 'cells', 'sheets']);
  for (const k of Object.keys(history)) if (!allowed.has(k)) badFile('лишнее поле истории');
  if (!Number.isInteger(history.nextSheetId) || history.nextSheetId < 1) badFile('плохой nextSheetId');
  if (!isPlainObject(history.cells)) badFile('плохой реестр ячеек');
  if (!isPlainObject(history.sheets)) badFile('плохой реестр листов');

  const cellMap = new Map();
  const originRefs = [];
  for (const [idKey, rec] of Object.entries(history.cells)) {
    if (!/^[1-9][0-9]*$/.test(idKey)) badFile('плохой id ячейки');
    if (!isPlainObject(rec)) badFile('плохая ячейка истории');
    const recKeys = Object.keys(rec);
    for (const k of recKeys) {
      if (k !== 'input' && k !== 'origin' && k !== 'type' && k !== 'value') badFile('лишнее поле ячейки истории');
    }
    if (!('origin' in rec)) badFile('нет origin ячейки истории');
    if (rec.origin !== null && (typeof rec.origin !== 'string' || !/^[1-9][0-9]*$/.test(rec.origin))) {
      badFile('плохой origin ячейки');
    }
    const parsed = parseCellFields({ input: rec.input, type: rec.type, value: rec.value });
    parsed.origin = null;
    cellMap.set(idKey, parsed);
    originRefs.push([parsed, rec.origin]);
  }
  for (const [cell, originId] of originRefs) {
    if (originId !== null) {
      const target = cellMap.get(originId);
      if (!target) badFile('origin не найден');
      cell.origin = target;
    }
  }
  // Проверка отсутствия циклов в origin.
  const state = new Map();
  for (const cell of cellMap.values()) {
    let cur = cell;
    while (cur) {
      const st = state.get(cur) ?? 0;
      if (st === 1) badFile('цикл origin');
      if (st === 2) break;
      state.set(cur, 1);
      cur = cur.origin;
    }
    cur = cell;
    while (cur && state.get(cur) === 1) {
      state.set(cur, 2);
      cur = cur.origin;
    }
  }

  const sheetMap = new Map();
  for (const [idKey, rec] of Object.entries(history.sheets)) {
    if (!/^[1-9][0-9]*$/.test(idKey)) badFile('плохой id листа');
    if (!isPlainObject(rec)) badFile('плохой лист истории');
    const keys = Object.keys(rec);
    for (const k of keys) if (k !== 'name' && k !== 'cells') badFile('лишнее поле листа истории');
    if (typeof rec.name !== 'string' || !isSheetName(rec.name)) badFile('плохое имя листа');
    if (!isPlainObject(rec.cells)) badFile('плохие ячейки листа');
    const id = Number(idKey);
    const sheet = { id, name: rec.name, cells: new Map() };
    for (const [addr, cellIdKey] of Object.entries(rec.cells)) {
      if (typeof cellIdKey !== 'string') badFile('плохая ссылка на ячейку');
      const cell = cellMap.get(cellIdKey);
      if (!cell) badFile('ячейка листа не найдена');
      const p = parseCell(addr);
      if (formatCellNoAbs(p) !== addr) badFile('неканонический адрес ячейки');
      sheet.cells.set(addr, cell);
    }
    if (sheetMap.has(id)) badFile('повтор id листа');
    sheetMap.set(id, sheet);
  }

  if (!Array.isArray(history.current)) badFile('плохой список текущих листов');
  if (history.current.length !== topParsedSheets.length) badFile('листы не совпадают с историей');
  const currentSheets = [];
  const seenCurrent = new Set();
  for (let i = 0; i < history.current.length; i++) {
    const id = history.current[i];
    if (!Number.isInteger(id) || seenCurrent.has(id)) badFile('плохой текущий лист');
    const sheet = sheetMap.get(id);
    if (!sheet) badFile('текущий лист не найден');
    seenCurrent.add(id);
    const top = topParsedSheets[i];
    sheet.name = top.name;
    const newCells = new Map();
    for (const [addr, parsed] of top.cells) {
      const reg = sheet.cells.get(addr);
      let use = parsed;
      if (reg
        && reg.input === parsed.input
        && serializeValue(reg.value).type === serializeValue(parsed.value).type
        && serializeValue(reg.value).value === serializeValue(parsed.value).value) {
        use = reg;
      }
      newCells.set(addr, use);
    }
    sheet.cells = newCells;
    currentSheets.push(sheet);
  }
  let maxSheetId = 0;
  for (const id of sheetMap.keys()) if (id > maxSheetId) maxSheetId = id;
  if (history.nextSheetId <= maxSheetId) badFile('плохой nextSheetId');

  if (!Array.isArray(history.revisions)) badFile('плохая история ревизий');
  if (history.revisions.length !== rev + 1) badFile('ревизии не совпадают');
  const revisions = history.revisions.map((r) => {
    if (!isPlainObject(r)) badFile('плохая ревизия');
    const keys = Object.keys(r);
    for (const k of keys) if (k !== 'ops') badFile('лишнее поле ревизии');
    if (!('ops' in r)) badFile('нет ops ревизии');
    return { ops: validateOpsArray(r.ops) };
  });

  const parseEntry = (raw) => {
    if (!isPlainObject(raw)) badFile('плохая запись отмены');
    const keys = Object.keys(raw);
    for (const k of keys) if (k !== 'effectOps' && k !== 'patch' && k !== 'touchedRects') badFile('лишнее поле отмены');
    if (!('effectOps' in raw) || !('patch' in raw)) badFile('неполная запись отмены');
    const effectOps = validateOpsArray(raw.effectOps);
    if (!isPlainObject(raw.patch)) badFile('плохой патч');
    const patch = raw.patch;
    const pkeys = Object.keys(patch);
    for (const k of pkeys) {
      if (k !== 'cellChanges' && k !== 'metaBefore' && k !== 'metaAfter' && k !== 'namesBefore' && k !== 'namesAfter') {
        badFile('лишнее поле патча');
      }
    }
    if (!Array.isArray(patch.cellChanges)) badFile('плохие изменения ячеек');
    const cellChanges = new Map();
    for (const ch of patch.cellChanges) {
      if (!isPlainObject(ch)) badFile('плохое изменение ячейки');
      const ckeys = Object.keys(ch);
      for (const k of ckeys) if (k !== 'sheet' && k !== 'addr' && k !== 'before' && k !== 'after') badFile('лишнее поле изменения');
      if (!Number.isInteger(ch.sheet)) badFile('плохой лист изменения');
      const sheet = sheetMap.get(ch.sheet);
      if (!sheet) badFile('лист изменения не найден');
      if (typeof ch.addr !== 'string') badFile('плохой адрес изменения');
      const p = parseCell(ch.addr);
      if (formatCellNoAbs(p) !== ch.addr) badFile('неканонический адрес изменения');
      const before = ch.before === null ? null : cellMap.get(ch.before);
      const after = ch.after === null ? null : cellMap.get(ch.after);
      if (ch.before !== null && !before) badFile('ячейка before не найдена');
      if (ch.after !== null && !after) badFile('ячейка after не найдена');
      const key = `${sheet.id}|${ch.addr}`;
      if (cellChanges.has(key)) badFile('повтор изменения ячейки');
      cellChanges.set(key, { sheet, addr: ch.addr, before, after });
    }
    const parseMeta = (arr) => {
      if (!Array.isArray(arr)) badFile('плохие листы патча');
      const out = [];
      const seen = new Set();
      for (const m of arr) {
        if (!isPlainObject(m)) badFile('плохой лист патча');
        const mkeys = Object.keys(m);
        for (const k of mkeys) if (k !== 'sheet' && k !== 'name') badFile('лишнее поле листа патча');
        if (!Number.isInteger(m.sheet)) badFile('плохой лист патча');
        const sheet = sheetMap.get(m.sheet);
        if (!sheet) badFile('лист патча не найден');
        if (seen.has(m.sheet)) badFile('повтор листа патча');
        seen.add(m.sheet);
        if (typeof m.name !== 'string' || !isSheetName(m.name)) badFile('плохое имя листа патча');
        out.push({ sheet, name: m.name });
      }
      return out;
    };
    const metaBefore = parseMeta(patch.metaBefore);
    const metaAfter = parseMeta(patch.metaAfter);
    const namesBefore = parseNamesMap(patch.namesBefore, { allowMissingSheet: true });
    const namesAfter = parseNamesMap(patch.namesAfter, { allowMissingSheet: true });
    const touchedRects = raw.touchedRects === undefined ? [] : parseTouchedRects(raw.touchedRects, new Set(sheetMap.keys()));
    return {
      patch: { cellChanges, metaBefore, namesBefore, metaAfter, namesAfter },
      effectOps,
      touchedRects,
    };
  };
  if (!Array.isArray(history.undo)) badFile('плохой стек отмены');
  if (!Array.isArray(history.redo)) badFile('плохой стек повтора');
  const undoStack = history.undo.map(parseEntry);
  const redoStack = history.redo.map(parseEntry);

  return {
    sheets: currentSheets,
    nextSheetId: history.nextSheetId,
    revisions,
    undoStack,
    redoStack,
  };
}

function loadV2(data, book) {
  const allowed = new Set(['history', 'names', 'rev', 'sheets', 'v']);
  for (const k of Object.keys(data)) if (!allowed.has(k)) badFile('лишнее поле файла');
  if (!Number.isInteger(data.rev) || data.rev < 0) badFile('плохой rev');
  if (!Array.isArray(data.sheets) || data.sheets.length === 0) badFile('нет листов');
  if (!isPlainObject(data.names)) badFile('плохие имена');
  const topParsedSheets = [];
  const topNames = new Set();
  for (const rawSheet of data.sheets) {
    if (!isPlainObject(rawSheet)) badFile('плохой лист');
    const skeys = Object.keys(rawSheet);
    for (const k of skeys) if (k !== 'name' && k !== 'cells') badFile('лишнее поле листа');
    if (typeof rawSheet.name !== 'string' || !isSheetName(rawSheet.name)) badFile('плохое имя листа');
    if (topNames.has(rawSheet.name)) badFile('повтор имени листа');
    topNames.add(rawSheet.name);
    if (!isPlainObject(rawSheet.cells)) badFile('плохие ячейки листа');
    const cells = new Map();
    for (const [addr, rawCell] of Object.entries(rawSheet.cells)) {
      const p = parseCell(addr);
      if (formatCellNoAbs(p) !== addr) badFile('неканонический адрес ячейки');
      const cell = parseCellFields(rawCell);
      if (cell.kind === 'formula') cell.origin = null;
      cells.set(addr, cell);
    }
    topParsedSheets.push({ name: rawSheet.name, cells });
  }
  const parsedHistory = parseHistory(data, book, topParsedSheets);

  let sheets;
  let nextSheetId;
  let revisions;
  let undoStack;
  let redoStack;
  if (parsedHistory) {
    sheets = parsedHistory.sheets;
    nextSheetId = parsedHistory.nextSheetId;
    revisions = parsedHistory.revisions;
    undoStack = parsedHistory.undoStack;
    redoStack = parsedHistory.redoStack;
  } else {
    let id = 1;
    sheets = topParsedSheets.map((s) => ({ id: id++, name: s.name, cells: s.cells }));
    nextSheetId = id;
    revisions = [];
    while (revisions.length < data.rev + 1) revisions.push({ ops: [] });
    undoStack = [];
    redoStack = [];
  }
  while (revisions.length < data.rev + 1) revisions.push({ ops: [] });
  if (revisions.length > data.rev + 1) revisions = revisions.slice(0, data.rev + 1);

  book.sheetList = sheets;
  book.nextSheetId = nextSheetId;
  book.revNum = data.rev;
  book.revisions = revisions;
  book.undoStack = undoStack;
  book.redoStack = redoStack;
  book.nameDefs = parseNamesMap(data.names, { existingSheets: new Set(book.sheetList.map((s) => s.name)) });
  book.cycleCells = new Set();
  book.cycleDirty = true;
  book.tx = null;
}

// ---- версия 1 (docs/format.md прежней версии)

const V1_SIGNED_DECIMAL = /^[+-]?[0-9]+(?:\.[0-9]+)?$/;

function v1TextInput(v) {
  if (v === '' || v[0] === "'" || v[0] === '=' || V1_SIGNED_DECIMAL.test(v) || /^(?:true|false)$/i.test(v)) {
    return `'${v}`;
  }
  return v;
}

function numberFromJson(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) badFile('плохое число');
  const n = parseDecimalRaw(String(v), { exponent: true });
  if (n === null || !inLimit(n)) badFile('число вне предела');
  return n;
}

function loadV1(data, book) {
  const allowed = new Set(['version', 'sheets', 'names']);
  for (const k of Object.keys(data)) if (!allowed.has(k)) badFile('лишнее поле файла');
  if (!Array.isArray(data.sheets) || data.sheets.length === 0) badFile('нет листов');
  const sheetNames = new Set();
  const sheets = [];
  let id = 1;
  for (const rawSheet of data.sheets) {
    if (!isPlainObject(rawSheet)) badFile('плохой лист');
    const skeys = Object.keys(rawSheet);
    for (const k of skeys) if (k !== 'name' && k !== 'cells') badFile('лишнее поле листа');
    if (typeof rawSheet.name !== 'string' || !isSheetName(rawSheet.name)) badFile('плохое имя листа');
    if (sheetNames.has(rawSheet.name)) badFile('повтор имени листа');
    sheetNames.add(rawSheet.name);
    if (!isPlainObject(rawSheet.cells)) badFile('плохие ячейки листа');
    const cells = new Map();
    for (const [addr, v] of Object.entries(rawSheet.cells)) {
      const p = parseCell(addr);
      if (formatCellNoAbs(p) !== addr) badFile('неканонический адрес ячейки');
      let cell;
      if (typeof v === 'number') {
        const n = numberFromJson(v);
        const input = formatNumber(n);
        cell = { input, kind: 'number', value: n };
      } else if (typeof v === 'boolean') {
        cell = { input: v ? 'TRUE' : 'FALSE', kind: 'bool', value: v };
      } else if (typeof v === 'string') {
        if (v[0] === '=') {
          try {
            const ast = parseFormula(v);
            cell = { input: formatFormula(ast), kind: 'formula', ast, value: null };
          } catch (e) {
            if (e instanceof BookError) cell = { input: v1TextInput(v), kind: 'text', value: v };
            else throw e;
          }
        } else {
          cell = { input: v1TextInput(v), kind: 'text', value: v };
        }
      } else {
        badFile('плохое значение ячейки');
      }
      cells.set(addr, cell);
    }
    sheets.push({ id: id++, name: rawSheet.name, cells });
  }
  const rawNames = data.names ?? {};
  if (!isPlainObject(rawNames)) badFile('плохие имена');
  const nameDefs = new Map();
  for (const [name, ref] of Object.entries(rawNames)) {
    if (!isIdentifier(name)) badFile('плохое имя');
    const up = name.toUpperCase();
    if (up === 'TRUE' || up === 'FALSE') badFile('плохое имя');
    if (typeof ref !== 'string') badFile('плохая ссылка имени');
    const def = parseNameRefText(ref);
    if (!sheetNames.has(def.sheet)) nameDefs.set(name, '#REF!');
    else nameDefs.set(name, def);
  }
  book.sheetList = sheets;
  book.nextSheetId = id;
  book.nameDefs = nameDefs;
  book.revNum = 0;
  book.revisions = [{ ops: [] }];
  book.undoStack = [];
  book.redoStack = [];
  book.cycleCells = new Set();
  book.cycleDirty = false;
  book.tx = null;
}

export function readBook(file, book) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    badFile('файл не читается');
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    badFile('не JSON');
  }
  if (!isPlainObject(data)) badFile('не объект JSON');
  if (data.v === 2) {
    loadV2(data, book);
    return 2;
  }
  if (data.version === 1) {
    loadV1(data, book);
    return 1;
  }
  badFile('неизвестная версия файла');
}
