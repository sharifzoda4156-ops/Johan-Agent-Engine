import { cellName, parseCell } from './address.js';
import { evaluate } from './evaluator.js';
import { nameText } from './operations.js';
import { dependencies } from './parser.js';
import { CellError, sameValue } from './values.js';

function sortedPoints(keys) {
  return [...keys].map((at) => ({ at, ...parseCell(at) }))
    .sort((a, b) => a.row - b.row || a.col - b.col);
}

function* within(points, start, end) {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (points[mid].row < start.row) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < points.length && points[i].row <= end.row; i++) {
    const point = points[i];
    if (point.col >= start.col && point.col <= end.col) yield point;
  }
}

function graph(state) {
  const sheets = new Map();
  const nodes = [];
  for (const [sheet, cells] of state.sheets) {
    const formulas = new Map();
    sheets.set(sheet, formulas);
    for (const [at, cell] of cells) {
      if (!cell.tree) continue;
      const node = { sheet, at, cell, refs: [], names: [], edges: [], parents: [] };
      formulas.set(at, node);
      nodes.push(node);
    }
  }
  const points = new Map([...sheets].map(([sheet, nodes]) => [sheet, sortedPoints(nodes.keys())]));
  for (const node of nodes) {
    const edges = new Set();
    for (const dep of dependencies(node.cell.tree)) {
      if (dep.type === 'name') node.names.push(dep.name);
      const ref = dep.type === 'name' ? state.names.get(dep.name) : dep;
      if (!ref || ref.type !== 'ref') continue;
      const sheet = ref.sheet ?? node.sheet;
      node.refs.push({ ...ref, sheet });
      const formulas = sheets.get(sheet);
      if (!formulas?.size) continue;
      if (ref.end) {
        for (const { at } of within(points.get(sheet), ref.start, ref.end)) edges.add(formulas.get(at));
      } else {
        const child = formulas.get(cellName(ref.start));
        if (child) edges.add(child);
      }
    }
    node.edges = [...edges];
    node.self = edges.has(node);
    for (const child of node.edges) child.parents.push(node);
  }
  return nodes;
}

// Kosaraju's two passes use explicit stacks so dependency depth does not use the call stack.
function components(nodes) {
  const order = [];
  for (const root of nodes) {
    if (root.visited) continue;
    const stack = [{ node: root, next: 0 }];
    root.visited = true;
    while (stack.length) {
      const current = stack.at(-1);
      const child = current.node.edges[current.next++];
      if (!child) {
        order.push(current.node);
        stack.pop();
      } else if (!child.visited) {
        child.visited = true;
        stack.push({ node: child, next: 0 });
      }
    }
  }
  for (let i = order.length - 1; i >= 0; i--) {
    const root = order[i];
    if (root.assigned) continue;
    const members = [root];
    root.assigned = true;
    for (let n = 0; n < members.length; n++) {
      for (const parent of members[n].parents) {
        if (parent.assigned) continue;
        parent.assigned = true;
        members.push(parent);
      }
    }
    if (members.length > 1 || root.self) for (const member of members) member.cycle = true;
  }
  return order;
}

const valueAt = (state, sheet, at) => state.sheets.get(sheet)?.get(at)?.value ?? null;

export function recalculate(state, baseline, forced, beforeEvaluate) {
  const indexes = new Map();
  const changedIndexes = new Map();
  function entriesFor(sheet, union) {
    const cache = union ? changedIndexes : indexes;
    if (!cache.has(sheet)) {
      const keys = new Set(state.sheets.get(sheet)?.keys());
      if (union) for (const key of baseline.sheets.get(sheet)?.keys() ?? []) keys.add(key);
      cache.set(sheet, sortedPoints(keys));
    }
    return cache.get(sheet);
  }
  const context = {
    hasSheet: (sheet) => state.sheets.has(sheet),
    name: (name) => state.names.get(name),
    value: (sheet, at) => valueAt(state, sheet, at),
    *entries(sheet, start, end) {
      for (const point of within(entriesFor(sheet, false), start, end)) {
        yield { ...point, value: valueAt(state, sheet, point.at) };
      }
    },
  };
  function changed({ sheet, start, end }) {
    if (baseline.sheets.has(sheet) !== state.sheets.has(sheet)) return true;
    const differs = (at) => !sameValue(valueAt(baseline, sheet, at), valueAt(state, sheet, at));
    if (!end) return differs(cellName(start));
    for (const { at } of within(entriesFor(sheet, true), start, end)) if (differs(at)) return true;
    return false;
  }
  function changedName(name) {
    const old = baseline.names.get(name);
    const next = state.names.get(name);
    return old !== next && (!old || !next || nameText(old) !== nameText(next));
  }

  const order = components(graph(state));
  for (const node of order) {
    if (!node.cycle) continue;
    const previous = baseline.sheets.get(node.sheet)?.get(node.at);
    const value = previous?.cycle ? previous.value : new CellError('#CYCLE!');
    if (!node.cell.cycle || !sameValue(node.cell.value, value)) {
      state.sheets.get(node.sheet).set(node.at, { ...node.cell, value, cycle: true });
    }
  }
  for (const node of order) {
    if (node.cycle) continue;
    const { sheet, at, cell } = node;
    const previous = baseline.sheets.get(sheet)?.get(at);
    const dirty = !previous?.tree || previous.input !== cell.input || previous.cycle
      || forced.has(cell) || forced.has(previous) || node.names.some(changedName) || node.refs.some(changed);
    let value = previous?.value;
    if (dirty) {
      beforeEvaluate?.(sheet, at);
      value = evaluate(cell.tree, sheet, context);
    }
    if (cell.value !== value || cell.cycle) state.sheets.get(sheet).set(at, { ...cell, value, cycle: false });
  }
}

export function markCycles(state) {
  for (const node of components(graph(state))) {
    if (node.cycle) state.sheets.get(node.sheet).set(node.at, { ...node.cell, cycle: true });
  }
}
