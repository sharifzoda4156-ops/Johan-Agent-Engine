// Файл книги: канонический JSON версии 2 и чтение версии 1. Формат — в docs/format.md.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { keyName, nameKey } from './coords.js';
import { formatDecimal, fromNumber, parseDecimal } from './decimal.js';
import { BookError } from './errors.js';
import { isRangeName, isSheetName, orderCorners, parse, parseCorner, parseEntered, print } from './formula.js';
import { makeCell, nameRef, nameText } from './model.js';
import { Sheet } from './sheet.js';
import { ERRORS, compareText, literal, plain, typeOf } from './values.js';

const bad = (message) => new BookError('BAD_FILE', message);
const check = (ok, message = 'значение не того вида') => {
  if (!ok) throw bad(message);
};
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** JSON без пробелов с ключами по кодовым точкам на всех уровнях. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const entries = value instanceof Map ? [...value] : Object.entries(value);
  entries.sort(([a], [b]) => compareText(a, b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
}

/** Пишет рядом временный файл и переименовывает: прежний файл не бывает записан наполовину. */
function replaceFile(file, text) {
  let target = file;
  let mode = null;
  try {
    target = fs.realpathSync(file);
    mode = fs.statSync(target).mode & 0o7777;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const temporary = path.join(path.dirname(target), `.gridbook-${process.pid}-${randomBytes(6).toString('hex')}.tmp`);
  const fd = fs.openSync(temporary, 'wx');
  try {
    try {
      if (mode !== null) fs.fchmodSync(fd, mode);
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, target);
  } catch (e) {
    fs.rmSync(temporary, { force: true });
    throw e;
  }
}

export function writeFile(file, { model, rev, done, undone, log }) {
  const data = {
    v: 2,
    rev,
    sheets: model.sheets.map((sheet) => ({
      name: sheet.name,
      cells: new Map(sheet.keys.map((key) => {
        const { input, value } = sheet.cells.get(key);
        return [keyName(key), { input, type: typeOf(value), value: plain(value) }];
      })),
    })),
    names: new Map([...model.names].map(([name, ref]) => [name, nameText(ref)])),
    history: { done, undone, log: [...log] },
  };
  replaceFile(file, `${canonical(data)}\n`);
}

// ---- чтение

function addSheet(model, name, cells) {
  check(isSheetName(name) && !model.sheet(name), 'неверное имя листа');
  check(isObject(cells));
  const sheet = new Sheet(name);
  model.sheets.push(sheet);
  const entries = Object.entries(cells).map(([address, raw]) => {
    const key = nameKey(address);
    check(key !== null, `неверный адрес ${address}`);
    return [key, raw];
  });
  return { sheet, entries: entries.sort(([a], [b]) => a - b) };
}

function storedValue(type, value) {
  if (type === 'number') {
    const n = typeof value === 'string' ? parseDecimal(value) : null;
    check(typeof n === 'bigint' && formatDecimal(n) === value, 'неверное число');
    return n;
  }
  if (type === 'error') {
    check(ERRORS.has(value));
    return ERRORS.get(value);
  }
  check((type === 'text' && typeof value === 'string') || (type === 'bool' && typeof value === 'boolean'));
  return value;
}

const ACTIONS = new Set(['c', 'n', 'ins', 'del', 'ren', 'as', 'rs']);

function readHistory(history, rev) {
  const entries = (list) => Array.isArray(list) && list.every((e) => isObject(e) && Array.isArray(e.g)
    && Array.isArray(e.p) && e.p.every((a) => Array.isArray(a) && ACTIONS.has(a[0])));
  check(isObject(history) && entries(history.done) && entries(history.undone), 'неверная история');
  check(Array.isArray(history.log) && history.log.every((e) => Array.isArray(e) && Number.isInteger(e[0])
    && e[0] <= rev && Array.isArray(e[1])), 'неверная история');
  return { done: history.done, undone: history.undone, log: new Map(history.log) };
}

function readVersion2(data, model) {
  check(Number.isSafeInteger(data.rev) && data.rev >= 0, 'неверная ревизия');
  check(Array.isArray(data.sheets) && data.sheets.length > 0 && isObject(data.names));
  for (const stored of data.sheets) {
    check(isObject(stored));
    const { sheet, entries } = addSheet(model, stored.name, stored.cells);
    for (const [key, cell] of entries) {
      check(isObject(cell) && typeof cell.input === 'string' && cell.input !== '');
      let tree = null;
      if (cell.input[0] === '=') tree = parse(cell.input);
      else check(literal(cell.input) !== null, 'число вне предела');
      sheet.put(key, { input: cell.input, tree, value: storedValue(cell.type, cell.value) });
    }
  }
  for (const [name, ref] of Object.entries(data.names)) {
    check(isRangeName(name) && typeof ref === 'string');
    model.names.set(name, nameRef(ref));
  }
  model.restore();
  return { rev: data.rev, ...readHistory(data.history, data.rev) };
}

/** Значение версии 1 -> ввод, дающий то же значение того же типа. */
function inputOfVersion1(raw) {
  if (typeof raw === 'boolean') return raw ? 'TRUE' : 'FALSE';
  if (typeof raw === 'number') {
    const n = fromNumber(raw);
    check(n !== null, 'число вне предела');
    return formatDecimal(n);
  }
  check(typeof raw === 'string');
  if (raw[0] === '=') {
    try {
      return print(parseEntered(raw));
    } catch (e) {
      if (e.code !== 'BAD_FORMULA') throw e;
      return `'${raw}`;
    }
  }
  return raw !== '' && literal(raw) === raw ? raw : `'${raw}`;
}

function nameOfVersion1(text, model) {
  check(typeof text === 'string');
  const bang = text.lastIndexOf('!');
  let sheet = text.slice(0, bang);
  if (sheet.startsWith("'")) sheet = sheet.slice(1, -1).replaceAll("''", "'");
  const corners = text.slice(bang + 1).replaceAll('$', '').split(':').map(parseCorner);
  check(bang > 0 && corners.length <= 2 && corners.every(Boolean), 'неверная ссылка имени');
  if (!model.sheet(sheet)) return null;
  const [a, b] = corners.length === 2 ? orderCorners(...corners) : [corners[0], null];
  return { sheet, a, b };
}

function readVersion1(data, model) {
  check(Array.isArray(data.sheets) && data.sheets.length > 0);
  for (const stored of data.sheets) {
    check(isObject(stored));
    const { sheet, entries } = addSheet(model, stored.name, stored.cells);
    for (const [key, raw] of entries) {
      const cell = makeCell(inputOfVersion1(raw));
      sheet.put(key, cell);
      if (cell.tree) model.pending.add(cell);
    }
  }
  const names = data.names ?? {};
  check(isObject(names));
  for (const [name, ref] of Object.entries(names)) {
    check(isRangeName(name), `неверное имя ${name}`);
    model.names.set(name, nameOfVersion1(ref, model));
  }
  model.recalculate();
  return { rev: 0, done: [], undone: [], log: new Map() };
}

/** Заполняет пустую модель из файла; возвращает ревизию и историю. */
export function readFile(file, model) {
  const bytes = fs.readFileSync(file);
  try {
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    check(isObject(data), 'это не книга');
    if (data.v === 2) return readVersion2(data, model);
    check(data.v === undefined && data.version === 1, 'неизвестная версия файла');
    return readVersion1(data, model);
  } catch (e) {
    throw e.code === 'BAD_FILE' ? e : bad(`файл не читается: ${e.message}`);
  }
}
