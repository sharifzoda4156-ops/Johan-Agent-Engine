import { MAX_COL, MAX_ROW } from './address.js';
import { BookError } from './errors.js';
import { cloneState } from './operations.js';
import { mapReferences, print } from './parser.js';
import { axisInterval, destination, transformReference } from './shift.js';

export function structural(operation) {
  return operation.event && operation.event.kind !== 'copy';
}

export function inverse(event) {
  switch (event.kind) {
    case 'axis': return { ...event, insert: !event.insert };
    case 'rename': return { ...event, sheet: event.name, name: event.sheet };
    case 'add': return { kind: 'remove', sheet: event.sheet };
    case 'move': return { ...event, from: event.to, to: destination(event.to, event.from) };
    default: return null;
  }
}

function checkedRef(ref, event) {
  const result = transformReference(ref, ref.sheet, ref.sheet, event);
  if (result.type === 'error') throw new BookError('CONFLICT');
  return result;
}

function sheetField(sheet, event) {
  if (sheet !== event.sheet) return sheet;
  if (event.kind === 'remove') throw new BookError('CONFLICT');
  return event.kind === 'rename' ? event.name : sheet;
}

export function rebase(operation, events) {
  let op = operation;
  for (const event of events) {
    if (event.kind === 'copy' || event.kind === 'add') continue;
    if (op.op === 'set') {
      const at = checkedRef(op.at, event);
      let cell = op.cell;
      if (cell?.tree) {
        const tree = mapReferences(cell.tree, (ref) => transformReference(ref, op.at.sheet, at.sheet, event));
        cell = { ...cell, tree, input: '=' + print(tree) };
      }
      op = { ...op, at, cell };
    } else if (op.op === 'defineName') {
      op = { ...op, ref: checkedRef(op.ref, event) };
    } else if (op.event?.kind === 'move' || op.event?.kind === 'copy') {
      const from = checkedRef(op.event.from, event);
      const anchor = checkedRef({ ...op.event.to, end: null }, event);
      op = { ...op, event: { ...op.event, from, to: destination(from, anchor) } };
    } else if (op.event && op.event.kind !== 'add') {
      const next = { ...op.event, sheet: sheetField(op.event.sheet, event) };
      if (next.kind === 'axis' && event.kind === 'axis' && next.axis === event.axis && next.sheet === event.sheet) {
        const last = next.insert ? next.at : next.at + next.count - 1;
        const limit = next.axis === 'row' ? MAX_ROW : MAX_COL;
        const interval = axisInterval(next.at, last, event.at, event.count, event.insert, limit);
        if (!interval) throw new BookError('CONFLICT');
        next.at = interval[0];
        if (!next.insert) next.count = interval[1] - interval[0] + 1;
      }
      op = { ...op, event: next };
    }
  }
  return op;
}

function differences(before, after) {
  const changes = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(key) ?? null;
    const b = after.get(key) ?? null;
    if (a !== b) changes.push([key, a, b]);
  }
  return changes;
}

export function capture(before, after, events) {
  const oldOrder = [...before.sheets.keys()];
  const newOrder = [...after.sheets.keys()];
  const sheets = [];
  for (const name of new Set([...oldOrder, ...newOrder])) {
    const changes = differences(before.sheets.get(name) ?? new Map(), after.sheets.get(name) ?? new Map());
    if (changes.length) sheets.push([name, changes]);
  }
  return { order: [oldOrder, newOrder], sheets, names: differences(before.names, after.names), events };
}

function restore(entries, changes, index) {
  for (const change of changes) {
    const [key] = change;
    const value = change[index];
    if (value === null) entries.delete(key);
    else entries.set(key, value);
  }
}

export function restoreState(state, action, forward) {
  const next = cloneState(state);
  const position = forward ? 1 : 0;
  next.sheets = new Map(action.order[position].map((name) => [name, next.sheets.get(name) ?? new Map()]));
  for (const [sheet, changes] of action.sheets) {
    const entries = next.sheets.get(sheet);
    if (entries) restore(entries, changes, position + 1);
  }
  restore(next.names, action.names, position + 1);
  return next;
}
