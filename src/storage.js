import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { MAX_COL, MAX_ROW, cellName, parseCell, qualified, validName, validSheet } from './address.js';
import { BookError } from './errors.js';
import { nameText, refNode } from './operations.js';
import { parse, print } from './parser.js';
import { broken, inBounds } from './shift.js';
import { CellError, DECIMAL, ERROR_CODES, compareText, decimal, parseInput, serializeValue, toText } from './values.js';

const badFile = () => { throw new BookError('BAD_FILE'); };
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.hasOwn(value, key);
const integer = (value, min, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= min && value <= max;

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (!object(value)) return JSON.stringify(value);
  return '{' + Object.keys(value).sort(compareText).map((key) => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
}

function serializeCell(cell) {
  return cell === null ? null : { input: cell.input, ...serializeValue(cell.value) };
}

function serializeChanges(changes, convert) {
  return changes.map(([key, old, next]) => [key, old === null ? null : convert(old), next === null ? null : convert(next)]);
}

function serializeAction(action) {
  return {
    order: action.order,
    events: action.events,
    sheets: action.sheets.map(([sheet, changes]) => [sheet, serializeChanges(changes, serializeCell)]),
    names: serializeChanges(action.names, nameText),
  };
}

export function writeFile(file, state, rev, { undo, redo, journal }) {
  const sheets = [...state.sheets].map(([name, cells]) => ({
    name, cells: Object.fromEntries([...cells].map(([at, cell]) => [at, serializeCell(cell)])),
  }));
  const names = Object.fromEntries([...state.names].map(([name, ref]) => [name, nameText(ref)]));
  const history = { undo: undo.map(serializeAction), redo: redo.map(serializeAction), journal };
  const target = path.resolve(file);
  const temp = path.join(path.dirname(target), '.gridbook-' + randomUUID() + '.tmp');
  let fd;
  let created = false;
  try {
    fd = fs.openSync(temp, 'wx', 0o600);
    created = true;
    fs.writeFileSync(fd, canonical({ history, names, rev, sheets, v: 2 }) + '\n');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temp, target);
    created = false;
  } finally {
    try {
      if (fd !== undefined) fs.closeSync(fd);
    } finally {
      if (created) fs.rmSync(temp, { force: true });
    }
  }
}

function address(at) {
  if (typeof at !== 'string' || cellName(parseCell(at)) !== at) badFile();
  return at;
}

function readValue(type, value) {
  switch (type) {
    case 'number': {
      if (typeof value !== 'string' || !DECIMAL.test(value)) badFile();
      const number = decimal(value);
      if (toText(number) !== value) badFile();
      return number;
    }
    case 'text': if (typeof value === 'string') return value; break;
    case 'bool': if (typeof value === 'boolean') return value; break;
    case 'error': if (ERROR_CODES.has(value)) return new CellError(value); break;
    case 'empty': if (value === null) return value; break;
  }
  return badFile();
}

function readCell(cell) {
  if (!object(cell) || typeof cell.input !== 'string' || !own(cell, 'type') || !own(cell, 'value')) badFile();
  const { input, type } = cell;
  const value = readValue(type, cell.value);
  const tree = input.startsWith('=') ? parse(input, { internal: true }) : undefined;
  if (!tree && input && DECIMAL.test(input)) decimal(input);
  return { input, value, tree };
}

function readName(ref, legacy, sheets) {
  if (ref === '#REF!' && !legacy) return broken;
  const node = refNode(qualified(ref, { range: true, locks: !legacy, legacy }));
  return legacy && !sheets.has(node.sheet) ? broken : node;
}

function readRect(rect) {
  if (!object(rect) || !validSheet(rect.sheet)) badFile();
  for (const point of [rect.start, rect.end]) {
    if (point === null && rect.start !== null) continue;
    if (!object(point) || !integer(point.row, 1, MAX_ROW) || !integer(point.col, 1, MAX_COL)
        || (own(point, 'lockRow') && typeof point.lockRow !== 'boolean')
        || (own(point, 'lockCol') && typeof point.lockCol !== 'boolean')) badFile();
  }
  if (!rect.start || rect.end && (rect.end.row < rect.start.row || rect.end.col < rect.start.col)) badFile();
}

function readEvents(events) {
  if (!Array.isArray(events)) badFile();
  for (const event of events) {
    if (!object(event)) badFile();
    const { kind, axis, at, count, sheet, name, insert, index, from, to } = event;
    if (kind === 'move' || kind === 'copy') {
      readRect(from);
      readRect(to);
      if (!to.end || !inBounds(to.end)) badFile();
      continue;
    }
    if (!validSheet(sheet)) badFile();
    switch (kind) {
      case 'axis': {
        const limit = axis === 'row' ? MAX_ROW : axis === 'col' ? MAX_COL : 0;
        if (!integer(at, 1, limit) || !integer(count, 1, limit) || typeof insert !== 'boolean') badFile();
        break;
      }
      case 'rename': if (!validSheet(name)) badFile(); break;
      case 'add': if (index !== undefined && (!Number.isInteger(index) || index < 0)) badFile(); break;
      case 'remove': break;
      default: badFile();
    }
  }
  return events;
}

function readChanges(changes, validKey, read) {
  if (!Array.isArray(changes)) badFile();
  const keys = new Set();
  return changes.map((entry) => {
    if (!Array.isArray(entry) || entry.length !== 3 || !validKey(entry[0]) || keys.has(entry[0])) badFile();
    const [key, old, next] = entry;
    keys.add(key);
    return [key, old === null ? null : read(old), next === null ? null : read(next)];
  });
}

function readActions(stack) {
  if (!Array.isArray(stack)) badFile();
  return stack.map((action) => {
    if (!object(action)) badFile();
    const { order, sheets, names, events } = action;
    if (!Array.isArray(order) || order.length !== 2 || !order.every((list) =>
      Array.isArray(list) && list.length && list.every(validSheet) && new Set(list).size === list.length)
      || !Array.isArray(sheets)) badFile();
    const patchSheets = new Set();
    return {
      order, events: readEvents(events),
      sheets: sheets.map((entry) => {
        if (!Array.isArray(entry) || entry.length !== 2 || !validSheet(entry[0]) || patchSheets.has(entry[0])
            || !order.some((list) => list.includes(entry[0]))) badFile();
        patchSheets.add(entry[0]);
        return [entry[0], readChanges(entry[1], address, readCell)];
      }),
      names: readChanges(names, validName, (ref) => readName(ref, false)),
    };
  });
}

export function readFile(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!object(data)) badFile();
    const legacy = !own(data, 'v') && data.version === 1;
    if (!legacy && data.v !== 2) badFile();
    if (!Array.isArray(data.sheets) || !data.sheets.length) badFile();
    const state = { sheets: new Map(), names: new Map() };
    for (const sheet of data.sheets) {
      if (!object(sheet) || !validSheet(sheet.name) || !object(sheet.cells) || state.sheets.has(sheet.name)) badFile();
      const entries = new Map();
      state.sheets.set(sheet.name, entries);
      for (const [at, raw] of Object.entries(sheet.cells)) {
        entries.set(address(at), legacy ? legacyCell(raw) : readCell(raw));
      }
    }
    const names = legacy && !own(data, 'names') ? {} : data.names;
    if (!object(names)) badFile();
    for (const [name, ref] of Object.entries(names)) {
      if (!validName(name)) badFile();
      state.names.set(name, readName(ref, legacy, state.sheets));
    }
    if (legacy) return { state, legacy, rev: 0, undo: [], redo: [], journal: [] };
    const { rev, history } = data;
    if (!integer(rev, 0) || !object(history) || !Array.isArray(history.journal) || history.journal.length !== rev) badFile();
    return {
      state, legacy, rev, undo: readActions(history.undo), redo: readActions(history.redo),
      journal: history.journal.map(readEvents),
    };
  } catch {
    return badFile();
  }
}

function legacyNumber(raw) {
  if (!Number.isFinite(raw)) badFile();
  const [significand, exponent] = String(raw).split('e');
  if (exponent === undefined) return decimal(significand);
  const negative = significand.startsWith('-');
  const [whole, fraction = ''] = significand.replace('-', '').split('.');
  const digits = whole + fraction;
  const point = whole.length + Number(exponent);
  let plain;
  if (point <= 0) plain = '0.' + '0'.repeat(-point) + digits;
  else if (point >= digits.length) plain = digits.padEnd(point, '0');
  else plain = digits.slice(0, point) + '.' + digits.slice(point);
  return decimal(negative ? '-' + plain : plain);
}

function legacyCell(raw) {
  if (typeof raw === 'boolean') return { input: toText(raw), value: raw };
  if (typeof raw === 'number') {
    const value = legacyNumber(raw);
    return { input: toText(value), value };
  }
  if (typeof raw !== 'string') return badFile();
  if (raw.startsWith('=')) {
    try {
      const tree = parse(raw);
      return { input: '=' + print(tree), tree, value: null };
    } catch (error) {
      if (error.code !== 'BAD_FORMULA') throw error;
      return { input: "'" + raw, value: raw };
    }
  }
  const escaped = !raw || raw.startsWith("'") || DECIMAL.test(raw) || /^(?:true|false)$/iu.test(raw);
  return { input: escaped ? "'" + raw : raw, value: raw };
}
