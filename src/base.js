// Раздел 6 ТЗ: правки с устаревшей ревизии.
//
// Операция автора (нормализованная) проводится через каждую ревизию после base по
// порядку и внутри ревизии через каждую её операцию (действие ревизии, внешний
// канонический вид). Адреса в полях at/from/to/ref меняются теми же правилами, что
// ссылки в формулах (rewrite.js); формула в input переписывается, как если бы она
// уже стояла в своей ячейке; insert/delete at — как ссылка на целую строку (столбец),
// count растёт и сжимается вместе с ней; move целые строки и столбцы не двигает;
// имя листа в поле sheet следует за переименованием; ставшее #REF! — CONFLICT.
// Пропавшая ссылка внутри формулы input — не конфликт, а #REF! в тексте.
import { cellName, colName, colNumber, MAX_COL, MAX_ROW, sheetText } from './address.js';
import { BookError } from './errors.js';
import { parse, print } from './parser.js';
import { mapTreeWithSeed, insertRef, deleteRef, moveRef, renameRef } from './rewrite.js';

const conflict = (msg) => { throw new BookError('CONFLICT', msg ?? 'адрес пропал при проведении через ревизии'); };

// ---------------------------------------------------------------- обратные операции

/** Обратные операции к внешним каноническим (для журнала undo), в обратном порядке. */
export function inverseOps(ops) {
  const out = [];
  for (let i = ops.length - 1; i >= 0; i--) {
    const inv = inverseOp(ops[i]);
    if (inv) out.push(inv);
  }
  return out;
}

/** Обратная операция к одной (внешняя каноническая форма). */
export function inverseOp(op) {
  switch (op.op) {
    case 'insertRows': return { op: 'deleteRows', sheet: op.sheet, at: op.at, count: op.count };
    case 'deleteRows': return { op: 'insertRows', sheet: op.sheet, at: op.at, count: op.count };
    case 'insertCols': return { op: 'deleteCols', sheet: op.sheet, at: op.at, count: op.count };
    case 'deleteCols': return { op: 'insertCols', sheet: op.sheet, at: op.at, count: op.count };
    case 'move': return { op: 'move', from: moveBackFrom(op), to: rectCornerText(op.from) };
    case 'renameSheet': return { op: 'renameSheet', sheet: op.name, name: op.sheet };
    case 'addSheet': return { op: 'removeSheet', sheet: op.name };
    case 'removeSheet': return null; // адреса не меняет; содержимое вернёт снимок
    default: return op; // set, copy, defineName, removeName — адреса не меняют
  }
}

/** Обратный перенос: прямоугольник to (на месте назначения) -> левый верхний угол from. */
function moveBackFrom(op) {
  const to = parseRectText(op.to);
  const from = parseRectText(op.from);
  const dest = {
    sheet: to.sheet,
    r1: from.r1, r2: from.r1 + (to.r2 - to.r1),
    c1: from.c1, c2: from.c1 + (to.c2 - to.c1),
  };
  return rectText(dest);
}

// ---------------------------------------------------------------- строки адресов

/** «Лист!A1» / «'Мой лист'!A1:C3» -> { sheet, r1, r2, c1, c2 }. */
export function parseRectText(s) {
  const i = s.lastIndexOf('!');
  let sheet = s.slice(0, i);
  if (sheet[0] === "'" && sheet.at(-1) === "'") sheet = sheet.slice(1, -1).replaceAll("''", "'");
  const body = s.slice(i + 1);
  const [a, b = a] = body.split(':');
  const pa = parseAddr(a);
  const pb = parseAddr(b);
  return { sheet, r1: Math.min(pa.row, pb.row), r2: Math.max(pa.row, pb.row), c1: Math.min(pa.col, pb.col), c2: Math.max(pa.col, pb.col) };
}

function parseAddr(a) {
  const m = /^([A-Z]+)([0-9]+)$/.exec(a);
  return { row: Number(m[2]), col: colNumber(m[1]) };
}

/** Прямоугольник -> «Лист!A1» / «Лист!A1:C3». */
export function rectText(r) {
  const a = cellName({ row: r.r1, col: r.c1 });
  const b = cellName({ row: r.r2, col: r.c2 });
  return `${sheetText(r.sheet)}!${a === b ? a : `${a}:${b}`}`;
}

const cellText = (r) => `${sheetText(r.sheet)}!${cellName({ row: r.r1, col: r.c1 })}`;

const rectCornerText = (s) => {
  const r = parseRectText(s);
  return cellText(r);
};

// ---------------------------------------------------------------- проведение операции

/**
 * Проводит нормализованную операцию через ревизии base+1..rev книги.
 * Возвращает нормализованную операцию (её затем снова проверяет normalizeOp).
 */
export function replayOp(book, op, base) {
  let cur = op;
  for (let r = base + 1; r <= book.rev; r++) {
    const entry = book.journal[r - 1];
    if (!entry) continue;
    for (const action of entry.actions) cur = transformOp(cur, action);
  }
  return cur;
}

/** Внешний вид нормализованной операции -> внешний канонический (для журнала). */
export function toExternal(op) { return op; }

/**
 * Одно действие ревизии (внешняя каноническая операция) над нормализованной
 * операцией автора. Может бросить CONFLICT.
 */
export function transformOp(op, action) {
  switch (action.op) {
    case 'set':
    case 'defineName':
    case 'removeName':
    case 'addSheet':
      return op;
    case 'insertRows': return onRowColEdit(op, action.sheet, 'row', 1, action.at, action.count);
    case 'deleteRows': return onRowColEdit(op, action.sheet, 'row', -1, action.at, action.count);
    case 'insertCols': return onRowColEdit(op, action.sheet, 'col', 1, action.at, action.count);
    case 'deleteCols': return onRowColEdit(op, action.sheet, 'col', -1, action.at, action.count);
    case 'move': return onMove(op, parseRectText(action.from), parseRectText(action.to));
    case 'copy': return op; // копирование адреса автора не меняет
    case 'renameSheet': return onRename(op, action.sheet, action.name);
    case 'removeSheet': return onRemoveSheet(op, action.sheet);
    default: return op;
  }
}

/** Правило над прямоугольником-ссылкой (полем адреса). */
function mapRect(rect, rule, field) {
  const out = rule(rect);
  if (out === null) conflict(`поле ${field} стало #REF!`);
  if (out.r1 < 1 || out.r1 > MAX_ROW || out.r2 > MAX_ROW || out.c1 < 1 || out.c1 > MAX_COL || out.c2 > MAX_COL) {
    conflict(`поле ${field} вышло за край листа`);
  }
  return out;
}

/** Вставка/удаление строк (столбцов) на листе sheetName: delta > 0 — вставка. */
function onRowColEdit(op, sheetName, axis, delta, at, count) {
  const rule = (rect) => {
    if (rect.sheet !== sheetName) return rect;
    return delta > 0 ? insertRef(rect, axis, at, count) : deleteRef(rect, axis, at, count);
  };
  // сначала собственные at/count у insert/delete того же листа и оси
  let cur = op;
  if ((cur.op === 'insertRows' || cur.op === 'deleteRows' || cur.op === 'insertCols' || cur.op === 'deleteCols')
    && cur.sheet === sheetName && (cur.op.endsWith('Rows') ? 'row' : 'col') === axis) {
    cur = editAtCount(cur, axis, delta, at, count);
  }
  return mapFields(cur, sheetName, rule);
}

/** at/count: at ведёт себя как ссылка на целую строку (столбец), count растёт и сжимается. */
function editAtCount(op, axis, delta, at, count) {
  // Прямоугольник «целые строки/столбцы»: [at, at+count-1] поперёк листа.
  const span = axis === 'row'
    ? { sheet: op.sheet, r1: op.at, r2: op.at + op.count - 1, c1: 1, c2: MAX_COL }
    : { sheet: op.sheet, r1: 1, r2: MAX_ROW, c1: op.at, c2: op.at + op.count - 1 };
  const out = delta > 0 ? insertRef(span, axis, at, count) : deleteRef(span, axis, at, count);
  if (out === null) conflict('вставляемые или удаляемые строки (столбцы) пропали');
  const lo = axis === 'row' ? out.r1 : out.c1;
  const hi = axis === 'row' ? out.r2 : out.c2;
  return { ...op, at: lo, count: hi - lo + 1 };
}

/** Перенос прямоугольника from -> to: адреса следуют move; целые строки не двигает. */
function onMove(op, from, to) {
  const dest = { r1: to.r1, r2: to.r1 + (from.r2 - from.r1), c1: to.c1, c2: to.c1 + (from.c2 - from.c1) };
  const rule = (rect) => (rect.sheet === from.sheet ? moveRef(rect, from, dest) : rect);
  // at/count insert/delete от move не меняются (move целые строки и столбцы не двигает)
  return mapFields(op, from.sheet, rule);
}

/** Переименование листа: поле sheet и лист в адресах. */
function onRename(op, from, to) {
  const renamed = op.sheet === from ? { ...op, sheet: to } : op;
  return mapFields(renamed, from, (rect) => (rect.sheet === from ? { ...rect, sheet: to } : rect));
}

function onRemoveSheet(op, sheet) {
  if (op.sheet === sheet) conflict(`лист ${sheet} удалён`);
  const rule = (rect) => (rect.sheet === sheet ? null : rect);
  return mapFields(op, sheet, rule);
}

/**
 * Переписывает адресные поля операции (at у set, from/to у copy/move, ref у
 * defineName) правилом rule; формула в input переписывается так, как если бы она
 * уже стояла в своей ячейке. Операция возвращается в нормализованном виде.
 */
function mapFields(op, touchedSheet, rule) {
  let out = { ...op };
  if (out.op === 'set') {
    const r = { sheet: out.at.sheet, r1: rowOf(out.at.addr), r2: rowOf(out.at.addr), c1: colOf(out.at.addr), c2: colOf(out.at.addr) };
    const mapped = mapRect(r, rule, 'at');
    const cellSheet = mapped.sheet;
    out.at = { sheet: cellSheet, addr: cellName({ row: mapped.r1, col: mapped.c1 }), title: `${sheetText(cellSheet)}!${cellName({ row: mapped.r1, col: mapped.c1 })}` };
    if (out.input[0] === '=') out.input = rewriteFormula(out.input, r.sheet, cellSheet, rule);
    return out;
  }
  if (out.op === 'copy' || out.op === 'move') {
    const fromR = { sheet: out.from.sheet, r1: out.from.r1, r2: out.from.r2, c1: out.from.c1, c2: out.from.c2 };
    const mappedFrom = mapRect(fromR, rule, 'from');
    const toR = { sheet: out.to.sheet, r1: out.to.row, r2: out.to.row, c1: out.to.col, c2: out.to.col };
    const mappedTo = mapRect(toR, rule, 'to');
    out.from = { sheet: mappedFrom.sheet, r1: mappedFrom.r1, r2: mappedFrom.r2, c1: mappedFrom.c1, c2: mappedFrom.c2, title: rectText(mappedFrom) };
    out.to = { sheet: mappedTo.sheet, row: mappedTo.r1, col: mappedTo.c1, title: cellText(mappedTo) };
    return out;
  }
  if (out.op === 'defineName') {
    const r = { sheet: out.ref.sheet, r1: out.ref.r1, r2: out.ref.r2, c1: out.ref.c1, c2: out.ref.c2 };
    const mapped = mapRect(r, rule, 'ref');
    out.ref = { sheet: mapped.sheet, r1: mapped.r1, r2: mapped.r2, c1: mapped.c1, c2: mapped.c2, title: rectText(mapped) };
    return out;
  }
  if ((out.op === 'insertRows' || out.op === 'deleteRows' || out.op === 'insertCols' || out.op === 'deleteCols')
    && out.sheet === touchedSheet && rule({ sheet: touchedSheet, r1: 1, r2: 1, c1: 1, c2: 1 }) === null) {
    conflict(`лист ${touchedSheet} удалён`);
  }
  return out;
}

const rowOf = (addr) => parseAddr(addr).row;
const colOf = (addr) => parseAddr(addr).col;

/**
 * Формула автора, сто́ящая в ячейке листа cellSheet, после действия doneRule:
 * ссылки без листа относятся к листу ячейки; ссылки с листом — к своим листам.
 * Пропавшая ссылка становится #REF! в тексте (не конфликт).
 */
function rewriteFormula(input, oldCellSheet, newCellSheet, doneRule) {
  const tree = parse(input);
  const out = mapTreeWithSeed(tree, (ref) => {
    const sheet = ref.sheet === null ? oldCellSheet : ref.sheet;
    const mapped = doneRule({ ...ref, sheet });
    if (mapped === null) return null;
    // Ссылка без листа, которая осталась на листе ячейки: если лист ячейки
    // переименован, ссылка тоже сменит имя (без листа она — на своей ячейке);
    // если ячейка переехала на другой лист — маловероятно в наших правилах.
    if (ref.sheet === null && mapped.sheet === newCellSheet) return { ...mapped, sheet: null };
    return mapped;
  });
  return print(out.tree);
}
