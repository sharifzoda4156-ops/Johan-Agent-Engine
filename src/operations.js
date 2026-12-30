import {
  MAX_COL, MAX_ROW, cellName, colName, colNumber, parseCell, qualified, referenceText, validName, validSheet,
} from './address.js';
import { BookError } from './errors.js';
import { dependencies, mapReferences, parse, print } from './parser.js';
import { affectsValue, contains, copyReference, destination, inBounds, offset, transformReference } from './shift.js';
import { Fail, parseInput } from './values.js';

const axes = new Map([
  ['insertRows', ['row', true]], ['deleteRows', ['row', false]],
  ['insertCols', ['col', true]], ['deleteCols', ['col', false]],
]);
const fields = new Map([
  ['set', ['at', 'input']], ['copy', ['from', 'to']], ['move', ['from', 'to']],
  ['addSheet', ['name', 'index']], ['renameSheet', ['sheet', 'name']], ['removeSheet', ['sheet']],
  ['defineName', ['name', 'ref']], ['removeName', ['name']],
]);
export const isStructural = (op) => axes.has(op) || ['move', 'addSheet', 'renameSheet', 'removeSheet'].includes(op);
const invalid = () => { throw new BookError('VALIDATION'); };

export const nameText = (ref) => ref.type === 'error' ? ref.code : referenceText(ref, true);
export const refNode = (ref) => ({ type: 'ref', ...ref });

export function prepare(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
  const { op } = raw;
  const axis = axes.get(op);
  const allowed = axis ? ['sheet', 'at', 'count'] : fields.get(op);
  if (!allowed || Object.keys(raw).some((key) => key !== 'op' && !allowed.includes(key))) invalid();
  if (allowed.includes('sheet') && !validSheet(raw.sheet)) invalid();
  if (allowed.includes('name') && !(op.endsWith('Name') ? validName(raw.name) : validSheet(raw.name))) invalid();
  if (axis) {
    const [dimension, insert] = axis;
    const at = dimension === 'row' ? raw.at : (
      typeof raw.at === 'string' && /^[A-Za-z]{1,2}$/u.test(raw.at) ? colNumber(raw.at.toUpperCase()) : NaN
    );
    const limit = dimension === 'row' ? MAX_ROW : MAX_COL;
    const count = Object.hasOwn(raw, 'count') ? raw.count : 1;
    if (!Number.isInteger(at) || at < 1 || at > limit || !Number.isInteger(count)
      || count < 1 || count > limit || (!insert && at + count - 1 > limit)) invalid();
    return { op, event: { kind: 'axis', axis: dimension, insert, sheet: raw.sheet, at, count } };
  }
  switch (op) {
    case 'set': {
      if (typeof raw.input !== 'string') invalid();
      const at = qualified(raw.at);
      const input = raw.input;
      if (input.startsWith('=')) {
        const tree = parse(input);
        return { op, at, cell: { input: '=' + print(tree), tree, value: null } };
      }
      try {
        return { op, at, cell: input === '' ? null : { input, value: parseInput(input) } };
      } catch (error) {
        if (error instanceof Fail) invalid();
        throw error;
      }
    }
    case 'copy':
    case 'move': {
      const from = qualified(raw.from, { range: true });
      const to = destination(from, qualified(raw.to));
      return { op, event: { kind: op, from, to } };
    }
    case 'addSheet':
      if (Object.hasOwn(raw, 'index') && (!Number.isSafeInteger(raw.index) || raw.index < 0)) invalid();
      return { op, event: raw.index === undefined ? { kind: 'add', sheet: raw.name }
        : { kind: 'add', sheet: raw.name, index: raw.index } };
    case 'renameSheet': return { op, event: { kind: 'rename', sheet: raw.sheet, name: raw.name } };
    case 'removeSheet': return { op, event: { kind: 'remove', sheet: raw.sheet } };
    case 'defineName': return { op, name: raw.name, ref: refNode(qualified(raw.ref, { range: true })) };
    case 'removeName': return { op, name: raw.name };
  }
}

export function publicOperation(operation) {
  const { op, event } = operation;
  switch (event?.kind) {
    case 'axis': return {
      op, sheet: event.sheet, at: event.axis === 'row' ? event.at : colName(event.at), count: event.count,
    };
    case 'copy':
    case 'move': return { op, from: referenceText(event.from), to: referenceText({ ...event.to, end: null }) };
    case 'add': return event.index === undefined ? { op, name: event.sheet } : { op, name: event.sheet, index: event.index };
    case 'rename': return { op, sheet: event.sheet, name: event.name };
    case 'remove': return { op, sheet: event.sheet };
  }
  switch (op) {
    case 'set': return { op, at: referenceText(operation.at), input: operation.cell?.input ?? '' };
    case 'defineName': return { op, name: operation.name, ref: referenceText(operation.ref) };
    case 'removeName': return { op, name: operation.name };
  }
}

export const emptyState = () => ({ sheets: new Map([['Sheet1', new Map()]]), names: new Map() });
export const cloneState = (state) => ({
  sheets: new Map([...state.sheets].map(([sheet, cells]) => [sheet, new Map(cells)])),
  names: new Map(state.names),
});

function need(state, sheet) {
  const cells = state.sheets.get(sheet);
  if (!cells) throw new BookError('NO_SHEET');
  return cells;
}

function rewrite(cell, transform, forced, dirty) {
  const tree = mapReferences(cell.tree, transform);
  const input = '=' + print(tree);
  const next = input === cell.input ? cell : { ...cell, tree, input };
  if (dirty || forced.has(cell)) forced.add(next);
  return next;
}

function transformFormula(cell, host, nextHost, event, forced, touchedNames, moved) {
  if (!cell.tree) return cell;
  let dirty = moved;
  const tree = mapReferences(cell.tree, (ref) => {
    const next = transformReference(ref, host, nextHost, event);
    dirty ||= affectsValue(ref, next, host, event);
    return next;
  });
  if (!dirty && touchedNames.size) {
    for (const dep of dependencies(tree)) {
      if (dep.type === 'name' && touchedNames.has(dep.name)) { dirty = true; break; }
    }
  }
  const input = '=' + print(tree);
  const next = cell.input === input ? cell : { ...cell, input, tree };
  if (dirty || forced.has(cell)) forced.add(next);
  return next;
}

export function applyEvent(state, event, forced, { baseline = false } = {}) {
  const { kind, sheet } = event;
  if (kind === 'add') {
    if (baseline) return;
    if (state.sheets.has(sheet)) throw new BookError('SHEET_EXISTS');
    const sheets = [...state.sheets];
    sheets.splice(event.index ?? sheets.length, 0, [sheet, new Map()]);
    state.sheets = new Map(sheets);
    return;
  }
  if (kind === 'axis' || kind === 'rename' || kind === 'remove') {
    if (!baseline) need(state, sheet);
    if (!baseline && kind === 'remove' && state.sheets.size === 1) throw new BookError('LAST_SHEET');
    if (!baseline && kind === 'rename' && state.sheets.has(event.name)) throw new BookError('SHEET_EXISTS');
  }
  if (kind === 'copy' || kind === 'move') {
    if (!baseline) {
      need(state, event.from.sheet);
      need(state, event.to.sheet);
      if (!inBounds(event.to.end)) throw new BookError('LIMIT');
    }
  }

  const touchedNames = new Set();
  for (const [name, ref] of state.names) {
    const next = transformReference(ref, null, null, event);
    if (affectsValue(ref, next, null, event)) touchedNames.add(name);
    state.names.set(name, next);
  }

  const input = state.sheets;
  const output = new Map();
  for (const name of input.keys()) {
    if (kind === 'remove' && name === sheet) continue;
    output.set(kind === 'rename' && name === sheet ? event.name : name, new Map());
  }

  const moving = kind === 'move';
  const copying = kind === 'copy';
  const source = event.from;
  const target = event.to;
  const transferred = [];
  for (const [host, cells] of input) {
    if (kind === 'remove' && host === sheet) continue;
    const outHost = kind === 'rename' && host === sheet ? event.name : host;
    for (const [at, cell] of cells) {
      const point = parseCell(at);
      const rect = { start: point };
      const from = (moving || copying) && host === source.sheet && contains(source, rect);
      const to = (moving || copying) && host === target.sheet && contains(target, rect);
      if (from && (moving || !baseline)) {
        const rows = target.start.row - source.start.row;
        const cols = target.start.col - source.start.col;
        let placed;
        if (copying) {
          placed = { ...cell };
          if (cell.tree) placed = rewrite(placed, (ref) => copyReference(ref, rows, cols), forced, true);
        } else {
          placed = transformFormula(cell, host, target.sheet, event, forced, touchedNames, true);
        }
        transferred.push([cellName(offset(point, rows, cols)), placed]);
        if (moving) continue;
      }
      if (to && (!copying || !baseline)) continue;
      if (to && copying && baseline && cell.tree) forced.add(cell);
      let nextAt = at;
      if (kind === 'axis' && host === sheet) {
        const next = transformReference({ sheet, start: point, end: null }, host, host, event);
        if (next.type === 'error') {
          if (event.insert && !baseline) throw new BookError('LIMIT');
          continue;
        }
        nextAt = cellName(next.start);
      }
      output.get(outHost).set(nextAt, transformFormula(cell, host, outHost, event, forced, touchedNames, false));
    }
  }
  if ((moving || copying) && (!copying || !baseline)) {
    const out = output.get(target.sheet);
    if (out) for (const [at, cell] of transferred) out.set(at, cell);
  }
  state.sheets = output;
}

export function applyOperation(state, operation, forced) {
  const { op, event } = operation;
  if (event) { applyEvent(state, event, forced); return; }
  if (op === 'set') {
    const { at, cell } = operation;
    const cells = need(state, at.sheet);
    const key = cellName(at.start);
    if (cell) cells.set(key, cell);
    else cells.delete(key);
  } else if (op === 'defineName') {
    need(state, operation.ref.sheet);
    state.names.set(operation.name, operation.ref);
  } else if (!state.names.delete(operation.name)) throw new BookError('NO_NAME');
}
