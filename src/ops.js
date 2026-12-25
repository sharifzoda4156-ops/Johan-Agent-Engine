// Операции книги: проверка полей (VALIDATION), канонизация и применение к состоянию.
// Здесь только чистые функции над состоянием { sheets, names } и структурные правки;
// пересчёт и история — в book.js.
import { MAX_COL, MAX_ROW, cellName, colName, colNumber, parseCell, parseCellParts, parseAddress, sheetText } from './address.js';
import { BookError } from './errors.js';
import { parse, print } from './parser.js';

const bad = (msg) => { throw new BookError('VALIDATION', msg); };

export const OPS = new Set(['set', 'insertRows', 'deleteRows', 'insertCols', 'deleteCols', 'copy', 'move',
  'addSheet', 'renameSheet', 'removeSheet', 'defineName', 'removeName']);
export const STRUCTURAL = new Set(['insertRows', 'deleteRows', 'insertCols', 'deleteCols', 'copy', 'move',
  'addSheet', 'renameSheet', 'removeSheet']);

/** Имя листа: 1..64 символа Unicode без управляющих. */
export function checkSheetName(name) {
  if (typeof name !== 'string') bad('имя листа должно быть строкой');
  if ([...name].length < 1 || [...name].length > 64) bad('имя листа: длина 1..64 символа');
  if (/[\u0000-\u001f]/.test(name)) bad('имя листа: управляющий символ');
  return name;
}

/** Идентификатор: буква Unicode или _, затем буквы, цифры, _. */
export const isIdent = (s) => /^[\p{L}_][\p{L}\p{N}_]*$/u.test(s);

/** Годный адрес в операции: «Лист!B2» без $ (или с ним? — ТЗ: «адреса ... без $», ошибка). */
function cellAddress(s, field) {
  if (typeof s !== 'string') bad(`поле ${field} должно быть строкой`);
  const m = /^([^!]+)!(.+)$/.exec(s);
  if (!m) bad(`неверный адрес в ${field}: ${s}`);
  let sheet = m[1];
  if (sheet[0] === "'") {
    if (!/^'(?:[^']|'')*'$/.test(sheet)) bad(`неверное имя листа в ${field}: ${s}`);
    sheet = sheet.slice(1, -1).replaceAll("''", "'");
  } else if (sheet === '') bad(`неверный адрес в ${field}: ${s}`);
  const inner = m[2];
  if (inner.includes('$')) bad(`адрес с $ в поле ${field}: ${s}`);
  const parts = /^([A-Za-z]{1,3})([1-9][0-9]*)$/.exec(inner);
  if (!parts) bad(`неверный адрес в ${field}: ${s}`);
  const row = Number(parts[2]);
  const col = colNumber(parts[1].toUpperCase());
  if (row > MAX_ROW || col > MAX_COL) bad(`адрес за краем листа в ${field}: ${s}`);
  return { sheet, addr: cellName({ row, col }), title: `${sheetText(sheet)}!${cellName({ row, col })}` };
}

/** Адрес ячейки или диапазона с листом: «Лист!A1» / «Лист!A1:C3» без $. */
export function rectAddress(s, field, { range = true } = {}) {
  if (typeof s !== 'string') bad(`поле ${field} должно быть строкой`);
  const m = /^([^!]+)!([^:]+)(?::(.+))?$/.exec(s);
  if (!m) bad(`неверный адрес в ${field}: ${s}`);
  const whole = cellAddress(`${m[1]}!${m[2]}`, field);
  if (!m[3]) return { sheet: whole.sheet, r1: rowOf(whole.addr), r2: rowOf(whole.addr), c1: colOf(whole.addr), c2: colOf(whole.addr), title: whole.title };
  if (!range) bad(`в поле ${field} нужна ячейка, а не диапазон: ${s}`);
  const b = cellAddress(`${m[1]}!${m[3]}`, field);
  if (b.sheet !== whole.sheet) bad(`углы диапазона на разных листах: ${s}`);
  const a1 = { row: rowOf(whole.addr), col: colOf(whole.addr) };
  const b1 = { row: rowOf(b.addr), col: colOf(b.addr) };
  const r1 = Math.min(a1.row, b1.row); const r2 = Math.max(a1.row, b1.row);
  const c1 = Math.min(a1.col, b1.col); const c2 = Math.max(a1.col, b1.col);
  const title = `${sheetText(whole.sheet)}!${cellName({ row: r1, col: c1 })}:${cellName({ row: r2, col: c2 })}`;
  return { sheet: whole.sheet, r1, r2, c1, c2, title };
}

const rowOf = (addr) => parseCell(addr).row;
const colOf = (addr) => parseCell(addr).col;

export const rectText = (sheet, r) => {
  const a = { row: r.r1, col: r.c1 };
  const b = { row: r.r2, col: r.c2 };
  const t = a.row === b.row && a.col === b.col ? cellName(a) : `${cellName(a)}:${cellName(b)}`;
  return `${sheetText(sheet)}!${t}`;
};

/** Число строк/столбцов: целое > 0, по умолчанию 1. */
function countField(op) {
  const c = op.count === undefined ? 1 : op.count;
  if (!Number.isInteger(c) || c < 1) bad('count должен быть целым положительным');
  return c;
}

function rowField(op) {
  if (!Number.isInteger(op.at) || op.at < 1 || op.at > MAX_ROW) bad('at: номер строки 1..100000');
  return op.at;
}

/** Имя столбца в операции: 'B' (1..702). */
function colField(op) {
  if (typeof op.at !== 'string' || !/^[A-Za-z]{1,3}$/.test(op.at)) bad('at: имя столбца');
  const c = colNumber(op.at.toUpperCase());
  if (c < 1 || c > MAX_COL) bad('at: столбец за краем листа');
  return c;
}

/** Проверка набора полей: лишнее, отсутствующее или негодное — VALIDATION. */
function onlyFields(op, allowed) {
  for (const k of Object.keys(op)) if (!allowed.includes(k)) bad(`лишнее поле ${k} у операции ${op.op}`);
}

const SHEET_LIKE = (v) => {
  if (typeof v !== 'string') bad('имя листа должно быть строкой');
  return v;
};

/**
 * Проверяет и канонизирует операцию в «внутренний вид»:
 * { op, ... } с заранее разобранными полями (лист, адреса, прямоугольники, формула).
 */
export function normalizeOp(op) {
  if (op === null || typeof op !== 'object' || Array.isArray(op)) bad('операция должна быть объектом');
  if (typeof op.op !== 'string' || !OPS.has(op.op)) bad(`неизвестная операция ${String(op.op)}`);
  switch (op.op) {
    case 'set': {
      onlyFields(op, ['op', 'at', 'input']);
      const at = cellAddress(op.at, 'at');
      if (typeof op.input !== 'string') bad('input должен быть строкой');
      // формула канонизируется сразу: разбор здесь же даёт BAD_FORMULA
      let input = op.input;
      if (input[0] === '=') input = print(parse(input));
      return { op: 'set', at, input };
    }
    case 'insertRows':
    case 'deleteRows': {
      onlyFields(op, ['op', 'sheet', 'at', 'count']);
      return { op: op.op, sheet: SHEET_LIKE(op.sheet), at: rowField(op), count: countField(op) };
    }
    case 'insertCols':
    case 'deleteCols': {
      onlyFields(op, ['op', 'sheet', 'at', 'count']);
      return { op: op.op, sheet: SHEET_LIKE(op.sheet), at: colField(op), count: countField(op) };
    }
    case 'copy':
    case 'move': {
      onlyFields(op, ['op', 'from', 'to']);
      const from = rectAddress(op.from, 'from');
      const toRect = rectAddress(op.to, 'to', { range: false });
      if (from.sheet !== toRect.sheet) bad('copy/move: листы from и to должны совпадать');
      const to = { sheet: toRect.sheet, row: toRect.r1, col: toRect.c1, title: toRect.title };
      return { op: op.op, from, to };
    }
    case 'addSheet': {
      onlyFields(op, ['op', 'name', 'index']);
      const name = checkSheetName(op.name);
      let index;
      if (op.index !== undefined) {
        if (!Number.isInteger(op.index) || op.index < 0) bad('index: неотрицательное целое');
        index = op.index;
      }
      return { op: 'addSheet', name, index };
    }
    case 'renameSheet': {
      onlyFields(op, ['op', 'sheet', 'name']);
      return { op: 'renameSheet', sheet: SHEET_LIKE(op.sheet), name: checkSheetName(op.name) };
    }
    case 'removeSheet': {
      onlyFields(op, ['op', 'sheet']);
      return { op: 'removeSheet', sheet: SHEET_LIKE(op.sheet) };
    }
    case 'defineName': {
      onlyFields(op, ['op', 'name', 'ref']);
      if (typeof op.name !== 'string' || !isIdent(op.name) || /^(true|false)$/i.test(op.name)) bad(`имя диапазона: ${String(op.name)}`);
      const ref = rectAddress(op.ref, 'ref');
      return { op: 'defineName', name: op.name, ref };
    }
    case 'removeName': {
      onlyFields(op, ['op', 'name']);
      if (typeof op.name !== 'string') bad('name должно быть строкой');
      return { op: 'removeName', name: op.name };
    }
    default:
      throw new BookError('VALIDATION', `неизвестная операция ${op.op}`);
  }
}

/** Внутренний вид -> операция в каноническом виде (для ответа ops и хранения в истории). */
export function externalOp(n) {
  switch (n.op) {
    case 'set':
      return { op: 'set', at: n.at.title, input: n.input };
    case 'insertRows':
    case 'deleteRows':
      return { op: n.op, sheet: n.sheet, at: n.at, count: n.count };
    case 'insertCols':
    case 'deleteCols':
      return { op: n.op, sheet: n.sheet, at: colName(n.at), count: n.count };
    case 'copy':
    case 'move':
      return { op: n.op, from: n.from.title, to: n.to.title };
    case 'addSheet':
      return { op: 'addSheet', name: n.name, ...(n.index === undefined ? {} : { index: n.index }) };
    case 'renameSheet':
      return { op: 'renameSheet', sheet: n.sheet, name: n.name };
    case 'removeSheet':
      return { op: 'removeSheet', sheet: n.sheet };
    case 'defineName':
      return { op: 'defineName', name: n.name, ref: n.ref.title };
    case 'removeName':
      return { op: 'removeName', name: n.name };
    default:
      throw new Error(`неизвестная операция ${n.op}`);
  }
}
