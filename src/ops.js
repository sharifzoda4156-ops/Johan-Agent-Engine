// Операции: проверка полей, выполнение элементарными действиями, канонический вид.
import { MAX_COL, MAX_ROW, cellKey, colName, colNumber, keyCol, keyRow } from './coords.js';
import { BookError } from './errors.js';
import { isRangeName, isSheetName, parseAddress, parseEntered, print, refText } from './formula.js';
import { nameText } from './model.js';
import { copied, rewrite, transformRef } from './refs.js';
import { literal } from './values.js';

const invalid = (message) => new BookError('VALIDATION', message);

// ---- разбор полей

const address = (value, range) => {
  const ref = parseAddress(value);
  if (!ref || (!range && ref.b)) throw invalid(`неверный адрес: ${value}`);
  return ref;
};

const positive = (value, max = Number.MAX_SAFE_INTEGER) => {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw invalid(`неверное число: ${value}`);
  return value;
};

const sheetName = (value) => {
  if (!isSheetName(value)) throw invalid(`неверное имя листа: ${value}`);
  return value;
};

const rangeName = (value) => {
  if (!isRangeName(value)) throw invalid(`неверное имя: ${value}`);
  return value;
};

const string = (value) => {
  if (typeof value !== 'string') throw invalid('ожидалась строка');
  return value;
};

const column = (value) => {
  if (typeof value !== 'string' || !/^[A-Za-z]{1,2}$/.test(value)) throw invalid(`неверный столбец: ${value}`);
  return colNumber(value);
};

function input(value) {
  string(value);
  if (value[0] === '=') return { tree: parseEntered(value) };
  if (value !== '' && literal(value) === null) throw invalid('число вне предела');
  return { text: value };
}

const shape = (at) => ({ sheet: string, at, 'count?': positive });

const FIELDS = {
  set: { at: (v) => address(v), input },
  insertRows: shape((v) => positive(v, MAX_ROW)),
  deleteRows: shape((v) => positive(v, MAX_ROW)),
  insertCols: shape(column),
  deleteCols: shape(column),
  copy: { from: (v) => address(v, true), to: (v) => address(v) },
  move: { from: (v) => address(v, true), to: (v) => address(v) },
  addSheet: {
    name: sheetName,
    'index?': (v) => {
      if (!Number.isSafeInteger(v) || v < 0) throw invalid(`неверное место: ${v}`);
      return v;
    },
  },
  renameSheet: { sheet: string, name: sheetName },
  removeSheet: { sheet: string },
  defineName: { name: rangeName, ref: (v) => address(v, true) },
  removeName: { name: string },
};

export const STRUCTURAL = new Set(['insertRows', 'deleteRows', 'insertCols', 'deleteCols', 'move', 'addSheet', 'renameSheet', 'removeSheet']);

/** Проверяет поля операции и разбирает их; ничего о книге не знает. */
export function parseOp(raw) {
  if (raw === null || typeof raw !== 'object' || !Object.hasOwn(FIELDS, raw.op)) throw invalid(`неизвестная операция ${raw?.op}`);
  const fields = FIELDS[raw.op];
  for (const key of Object.keys(raw)) {
    const known = !key.endsWith('?') && (Object.hasOwn(fields, key) || Object.hasOwn(fields, `${key}?`));
    if (key !== 'op' && raw[key] !== undefined && !known) {
      throw invalid(`лишнее поле ${key}`);
    }
  }
  const op = { op: raw.op };
  for (const [field, check] of Object.entries(fields)) {
    const optional = field.endsWith('?');
    const key = optional ? field.slice(0, -1) : field;
    if (raw[key] !== undefined) op[key] = check(raw[key]);
    else if (!optional) throw invalid(`нет поля ${key}`);
  }
  if (fields['count?']) op.count ??= 1;
  return op;
}

// ---- выполнение

function need(model, name) {
  const sheet = model.sheet(name);
  if (!sheet) throw new BookError('NO_SHEET', `нет листа ${name}`);
  return sheet;
}

const limit = () => new BookError('LIMIT', 'заполненные ячейки вышли бы за край листа');

export function setCell(model, journal, sheet, key, after, quiet = false) {
  const before = sheet.cells.get(key)?.input ?? null;
  if (before === null && after === null) return;
  model.perform(['c', sheet.name, key, before, after, quiet ? 1 : 0], journal);
}

function setName(model, journal, name, after, quiet = false) {
  const before = model.names.has(name) ? nameText(model.names.get(name)) : null;
  model.perform(['n', name, before, after, quiet ? 1 : 0], journal);
}

/** Поправляет ссылки во всех формулах и именах. `skip` — ячейки, которые всё равно пропадут. */
function rewriteAll(model, journal, change, { skip, newHost } = {}) {
  for (const [name, ref] of model.names) {
    if (!ref) continue;
    const to = transformRef(ref.sheet, ref.a, ref.b, change);
    const after = nameText(to);
    if (after !== nameText(ref)) setName(model, journal, name, after, to !== null && !to.resized);
  }
  for (const sheet of model.sheets) {
    for (const key of sheet.keys) {
      const cell = sheet.cells.get(key);
      if (!cell.tree || skip?.(sheet, key)) continue;
      const host = newHost ? newHost(sheet, key) : change[0] === 'ren' && sheet.name === change[1] ? change[2] : sheet.name;
      const result = rewrite(cell.tree, sheet.name, host, change);
      // Замена содержимого не меняет набор ключей, поэтому обход остаётся верным.
      if (result.changed) setCell(model, journal, sheet, key, print(result.tree), !result.loud);
    }
  }
}

function shift(model, journal, op, kind, axis) {
  const sheet = need(model, op.sheet);
  const max = axis === 'r' ? MAX_ROW : MAX_COL;
  const coord = axis === 'r' ? keyRow : keyCol;
  const count = Math.min(op.count, max - op.at + 1);
  const change = [kind, axis, sheet.name, op.at, count];
  if (kind === 'ins') {
    // Сравниваем с исходным count: ячейка не должна уехать за край.
    if (sheet.keys.some((key) => coord(key) >= op.at && coord(key) + op.count > max)) throw limit();
    rewriteAll(model, journal, change);
  } else {
    const gone = (s, key) => s === sheet && coord(key) >= op.at && coord(key) < op.at + count;
    rewriteAll(model, journal, change, { skip: gone });
    for (const key of sheet.keys.filter((k) => gone(sheet, k))) setCell(model, journal, sheet, key, null);
  }
  model.perform([kind, sheet.name, axis, op.at, count], journal);
  return change;
}

/** Прямоугольники copy и move. */
function areas(model, op) {
  const source = need(model, op.from.sheet);
  const target = need(model, op.to.sheet);
  const { a } = op.from;
  const b = op.from.b ?? a;
  const dr = op.to.a.r - a.r;
  const dc = op.to.a.c - a.c;
  if (b.r + dr > MAX_ROW || b.c + dc > MAX_COL) throw limit();
  return {
    source, target, a, b, dr, dc,
    from: source.rect(a.r, a.c, b.r, b.c),
    into: () => target.rect(a.r + dr, a.c + dc, b.r + dr, b.c + dc),
  };
}

function copy(model, journal, op) {
  const { source, target, dr, dc, from, into } = areas(model, op);
  const items = from.map((key) => {
    const cell = source.cells.get(key);
    return {
      key: cellKey(keyRow(key) + dr, keyCol(key) + dc),
      input: cell.tree ? print(copied(cell.tree, dr, dc)) : cell.input,
    };
  });
  for (const key of into()) setCell(model, journal, target, key, null);
  for (const item of items) setCell(model, journal, target, item.key, item.input);
  return null;
}

function move(model, journal, op) {
  const { source, target, a, b, dr, dc, from, into } = areas(model, op);
  const change = ['mv', source.name, a.r, a.c, b.r, b.c, target.name, a.r + dr, a.c + dc];
  const moving = new Set(from);
  const moved = (sheet, key) => sheet === source && moving.has(key);
  const lost = new Set(into());
  rewriteAll(model, journal, change, {
    skip: (sheet, key) => sheet === target && lost.has(key) && !moved(sheet, key),
    newHost: (sheet, key) => (moved(sheet, key) ? target.name : sheet.name),
  });
  const items = from.map((key) => ({ key: cellKey(keyRow(key) + dr, keyCol(key) + dc), input: source.cells.get(key).input }));
  for (const key of from) setCell(model, journal, source, key, null);
  for (const key of into()) setCell(model, journal, target, key, null);
  for (const item of items) setCell(model, journal, target, item.key, item.input);
  return change;
}

const at = (ref) => refText(ref);

/**
 * Выполняет разобранную операцию. Возвращает {op: каноническая запись, change: правка адресов или null}.
 */
export function execute(model, journal, op) {
  switch (op.op) {
    case 'set': {
      const sheet = need(model, op.at.sheet);
      const text = op.input.tree ? print(op.input.tree) : op.input.text;
      setCell(model, journal, sheet, cellKey(op.at.a.r, op.at.a.c), text === '' ? null : text);
      return { op: { op: 'set', at: at(op.at), input: text }, change: null };
    }
    case 'insertRows':
    case 'deleteRows':
    case 'insertCols':
    case 'deleteCols': {
      const rows = op.op.endsWith('Rows');
      const change = shift(model, journal, op, op.op.startsWith('insert') ? 'ins' : 'del', rows ? 'r' : 'c');
      return { op: { op: op.op, sheet: op.sheet, at: rows ? op.at : colName(op.at), count: op.count }, change };
    }
    case 'copy':
    case 'move': {
      const change = (op.op === 'copy' ? copy : move)(model, journal, op);
      return { op: { op: op.op, from: at(op.from), to: at(op.to) }, change };
    }
    case 'addSheet': {
      if (model.sheet(op.name)) throw new BookError('SHEET_EXISTS', `лист ${op.name} уже есть`);
      const index = Math.min(op.index ?? model.sheets.length, model.sheets.length);
      model.perform(['as', op.name, index], journal);
      return { op: { op: op.op, name: op.name, index }, change: ['add', op.name] };
    }
    case 'renameSheet': {
      need(model, op.sheet);
      if (model.sheet(op.name)) throw new BookError('SHEET_EXISTS', `лист ${op.name} уже есть`);
      const change = ['ren', op.sheet, op.name];
      rewriteAll(model, journal, change);
      model.perform(change, journal);
      return { op: { op: op.op, sheet: op.sheet, name: op.name }, change };
    }
    case 'removeSheet': {
      const sheet = need(model, op.sheet);
      if (model.sheets.length === 1) throw new BookError('LAST_SHEET', 'единственный лист удалить нельзя');
      const change = ['rm', sheet.name];
      rewriteAll(model, journal, change, { skip: (s) => s === sheet });
      for (const key of [...sheet.keys]) setCell(model, journal, sheet, key, null);
      model.perform(['rs', sheet.name, model.sheets.indexOf(sheet)], journal);
      return { op: { op: op.op, sheet: op.sheet }, change };
    }
    case 'defineName': {
      need(model, op.ref.sheet);
      const ref = nameText(op.ref);
      setName(model, journal, op.name, ref);
      return { op: { op: op.op, name: op.name, ref: at(op.ref) }, change: null };
    }
    default: {
      if (!model.names.has(op.name)) throw new BookError('NO_NAME', `нет имени ${op.name}`);
      setName(model, journal, op.name, null);
      return { op: { op: op.op, name: op.name }, change: null };
    }
  }
}

