// Разреженный движок вычисления: обратный граф зависимостей, итеративный алгоритм Тарьяна,
// топологический инкрементальный пересчёт с ранней остановкой и onEvaluate.
import { cellKey, parseQualifiedRef } from './address.js';
import { decDiv, decMul, inLimit, ZERO } from './decimal.js';
import { FUNCTIONS } from './functions.js';
import {
  boolVal,
  compareValues,
  EMPTY,
  errVal,
  Fail,
  isError,
  numVal,
  textVal,
  toNumber,
  toText,
  valuesEqual,
} from './values.js';

const CYCLE_ERR = errVal('#CYCLE!');

function addToMapSet(map, key, item) {
  let s = map.get(key);
  if (!s) {
    s = new Set();
    map.set(key, s);
  }
  s.add(item);
}

function removeFromMapSet(map, key, item) {
  const s = map.get(key);
  if (!s) return;
  s.delete(item);
  if (s.size === 0) map.delete(key);
}

function rectsOverlap(a, b) {
  return a.r1 <= b.r2 && b.r1 <= a.r2 && a.c1 <= b.c2 && b.c1 <= a.c2;
}

/** Итеративный алгоритм Тарьяна (SCC) — без рекурсии JS, выдерживает 50 000+ узлов. */
export function tarjanSCC(nodeSet, getDepsInSet) {
  let nextIndex = 0;
  const index = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const tarjanStack = [];
  const sccs = [];

  for (const start of nodeSet) {
    if (index.has(start)) continue;
    const callStack = [];
    const enter = (node) => {
      index.set(node, nextIndex);
      lowlink.set(node, nextIndex);
      nextIndex++;
      tarjanStack.push(node);
      onStack.add(node);
      callStack.push({ node, deps: getDepsInSet(node), depIdx: 0 });
    };

    enter(start);

    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1];
      const { node, deps } = frame;
      if (frame.depIdx < deps.length) {
        const dep = deps[frame.depIdx++];
        if (!index.has(dep)) {
          enter(dep);
        } else if (onStack.has(dep)) {
          const depIdxVal = index.get(dep);
          if (depIdxVal < lowlink.get(node)) lowlink.set(node, depIdxVal);
        }
      } else {
        callStack.pop();
        if (callStack.length > 0) {
          const parent = callStack[callStack.length - 1].node;
          const nodeLow = lowlink.get(node);
          if (nodeLow < lowlink.get(parent)) lowlink.set(parent, nodeLow);
        }
        if (lowlink.get(node) === index.get(node)) {
          const scc = [];
          while (true) {
            const w = tarjanStack.pop();
            onStack.delete(w);
            scc.push(w);
            if (w === node) break;
          }
          sccs.push(scc);
        }
      }
    }
  }
  return sccs;
}

export class CalcEngine {
  /**
   * @param {object} provider - { getSheet(name), allSheets(), getNameRef(name), onEvaluate }
   */
  constructor(provider) {
    this.provider = provider;
    // Обратные зависимости:
    // sheetName -> Map<cellKey, Set<CellRecord>>
    this.cellDeps = new Map();
    // sheetName -> Set<CellRecord> (формулы с хотя бы одним диапазоном на этом листе)
    this.rangeDeps = new Map();
    // name -> Set<CellRecord>
    this.nameDeps = new Map();
    // sheetName -> Set<CellRecord> (формулы, ссылающиеся на этот лист — для addSheet/renameSheet)
    this.sheetRefDeps = new Map();
    // Кэш разобранных ссылок имён: name -> parsedRef | '#REF!'
    this.parsedNames = new Map();
  }

  /** Сбрасывает и перестраивает весь индекс зависимостей по текущим листам и именам. */
  rebuildIndex() {
    this.cellDeps.clear();
    this.rangeDeps.clear();
    this.nameDeps.clear();
    this.sheetRefDeps.clear();
    this.parsedNames.clear();

    for (const [name, refStr] of this.provider.allNameEntries()) {
      this._cacheName(name, refStr);
    }

    for (const sheet of this.provider.allSheets()) {
      for (const cell of sheet.formulas) {
        this.registerFormula(cell);
      }
    }
  }

  _cacheName(name, refStr) {
    if (refStr === undefined || refStr === null) {
      this.parsedNames.delete(name);
      return;
    }
    if (refStr === '#REF!') {
      this.parsedNames.set(name, '#REF!');
      return;
    }
    this.parsedNames.set(name, parseQualifiedRef(refStr, { allowRange: true, allowDollar: true }));
  }

  updateNameCache(name, refStr) {
    // Обновляем кэш имени и перерегистрируем зависящие формулы, если имя поменяло ссылки
    const affected = this.nameDeps.get(name) ? Array.from(this.nameDeps.get(name)) : [];
    for (const cell of affected) this.unregisterFormula(cell);
    this._cacheName(name, refStr);
    for (const cell of affected) this.registerFormula(cell);
  }

  _iterResolvedDeps(cell) {
    const refs = [];
    const ranges = [];
    const sheets = new Set();
    const { deps } = cell;
    for (const r of deps.refs) {
      refs.push(r);
      sheets.add(r.sheet);
    }
    for (const rg of deps.ranges) {
      ranges.push(rg);
      sheets.add(rg.sheet);
    }
    for (const name of deps.names) {
      const nr = this.parsedNames.get(name);
      if (!nr || nr === '#REF!') continue;
      sheets.add(nr.sheet);
      if (nr.kind === 'cell') refs.push({ sheet: nr.sheet, r: nr.r, c: nr.c });
      else ranges.push({ sheet: nr.sheet, r1: nr.r1, c1: nr.c1, r2: nr.r2, c2: nr.c2 });
    }
    return { refs, ranges, sheets };
  }

  registerFormula(cell) {
    if (!cell.deps) return;
    const { refs, ranges, sheets } = this._iterResolvedDeps(cell);
    for (const r of refs) {
      let sm = this.cellDeps.get(r.sheet);
      if (!sm) {
        sm = new Map();
        this.cellDeps.set(r.sheet, sm);
      }
      addToMapSet(sm, cellKey(r.r, r.c), cell);
    }
    for (const rg of ranges) {
      addToMapSet(this.rangeDeps, rg.sheet, cell);
    }
    for (const name of cell.deps.names) {
      addToMapSet(this.nameDeps, name, cell);
    }
    for (const sh of sheets) {
      addToMapSet(this.sheetRefDeps, sh, cell);
    }
    cell._indexedDeps = { refs, ranges, sheets, names: Array.from(cell.deps.names) };
  }

  unregisterFormula(cell) {
    const idx = cell._indexedDeps;
    if (!idx) return;
    for (const r of idx.refs) {
      const sm = this.cellDeps.get(r.sheet);
      if (sm) {
        removeFromMapSet(sm, cellKey(r.r, r.c), cell);
        if (sm.size === 0) this.cellDeps.delete(r.sheet);
      }
    }
    for (const rg of idx.ranges) {
      removeFromMapSet(this.rangeDeps, rg.sheet, cell);
    }
    for (const name of idx.names) {
      removeFromMapSet(this.nameDeps, name, cell);
    }
    for (const sh of idx.sheets) {
      removeFromMapSet(this.sheetRefDeps, sh, cell);
    }
    cell._indexedDeps = null;
  }

  /** Находит все формулы, прямо зависящие от конкретной ячейки (sheetName, r, c). */
  _collectDirectDependentsOfCoord(sheetName, r, c, out) {
    const sm = this.cellDeps.get(sheetName);
    if (sm) {
      const s = sm.get(cellKey(r, c));
      if (s) for (const dep of s) out.push(dep);
    }
    const rs = this.rangeDeps.get(sheetName);
    if (rs) {
      for (const dep of rs) {
        const idx = dep._indexedDeps;
        if (!idx) continue;
        for (const rg of idx.ranges) {
          if (rg.sheet === sheetName && r >= rg.r1 && r <= rg.r2 && c >= rg.c1 && c <= rg.c2) {
            out.push(dep);
            break;
          }
        }
      }
    }
  }

  /** Находит все формулы, ссылающиеся на любую ячейку в прямоугольнике rect. */
  collectDependentsOfRect(sheetName, r1, c1, r2, c2, outSet) {
    const sm = this.cellDeps.get(sheetName);
    if (sm) {
      const area = (r2 - r1 + 1) * (c2 - c1 + 1);
      if (area <= sm.size) {
        for (let r = r1; r <= r2; r++) {
          for (let c = c1; c <= c2; c++) {
            const s = sm.get(cellKey(r, c));
            if (s) for (const dep of s) outSet.add(dep);
          }
        }
      } else {
        for (const [k, s] of sm) {
          const c = k & 1023;
          const r = (k - c) / 1024;
          if (r >= r1 && r <= r2 && c >= c1 && c <= c2) {
            for (const dep of s) outSet.add(dep);
          }
        }
      }
    }
    const rs = this.rangeDeps.get(sheetName);
    if (rs) {
      const rect = { r1, c1, r2, c2 };
      for (const dep of rs) {
        const idx = dep._indexedDeps;
        if (!idx) continue;
        for (const rg of idx.ranges) {
          if (rg.sheet === sheetName && rectsOverlap(rg, rect)) {
            outSet.add(dep);
            break;
          }
        }
      }
    }
  }

  /** Статически помечает циклы (используется при загрузке v2 без вычислений). */
  markCyclesOnly() {
    const allFormulas = new Set();
    for (const sheet of this.provider.allSheets()) {
      for (const cell of sheet.formulas) {
        cell.inCycle = false;
        allFormulas.add(cell);
      }
    }
    if (allFormulas.size === 0) return;
    const { getDeps, hasSelfLoop } = this._makeDepResolver(allFormulas);
    const sccs = tarjanSCC(allFormulas, getDeps);
    for (const scc of sccs) {
      const isCycle = scc.length > 1 || hasSelfLoop(scc[0]);
      if (isCycle) {
        for (const cell of scc) cell.inCycle = true;
      }
    }
  }

  /** Полный пересчёт всех формул книги (например, при миграции v1). */
  recalculateAll() {
    const directDirty = new Set();
    for (const sheet of this.provider.allSheets()) {
      for (const cell of sheet.formulas) directDirty.add(cell);
    }
    this.recalculate({ directDirty, valueChangedCoords: [], preValues: new Map() });
  }

  /**
   * Инкрементальный пересчёт после пачки операций / undo / redo.
   *
   * @param {object} params
   * @param {Set<CellRecord>} params.directDirty - формулы, обязанные пересчитаться напрямую
   * @param {Array<{sheet: string, r: number, c: number}>} params.valueChangedCoords - неформульные/очищенные ячейки, чьё значение изменилось
   * @param {Map<CellRecord, Value>} params.preValues - прежние значения изменённых формул до пачки (для ранней остановки)
   */
  recalculate({ directDirty, valueChangedCoords, preValues }) {
    // 1. Определяем начальные затронутые формулы и строим кандидатное подмножество A обратным BFS.
    const candidates = new Set();
    const queue = [];
    const triggeredByValue = new Set();

    const enqueue = (cell) => {
      if (!candidates.has(cell)) {
        candidates.add(cell);
        queue.push(cell);
      }
    };

    for (const cell of directDirty) {
      if (cell.ast) enqueue(cell);
    }

    const temp = [];
    for (const coord of valueChangedCoords) {
      temp.length = 0;
      this._collectDirectDependentsOfCoord(coord.sheet, coord.r, coord.c, temp);
      for (let i = 0; i < temp.length; i++) {
        triggeredByValue.add(temp[i]);
        enqueue(temp[i]);
      }
    }

    // Обратный BFS для сбора всех потенциально затронутых формул и возможных новых/разорванных циклов
    for (let qi = 0; qi < queue.length; qi++) {
      const cur = queue[qi];
      temp.length = 0;
      this._collectDirectDependentsOfCoord(cur.sheet.name, cur.r, cur.c, temp);
      for (let i = 0; i < temp.length; i++) {
        enqueue(temp[i]);
      }
    }

    if (candidates.size === 0) return;

    // 2. Итеративный Тарьян на подграфе candidates -> SCC в топологическом порядке (зависимости первыми).
    const { getDeps, hasSelfLoop } = this._makeDepResolver(candidates);
    const sccs = tarjanSCC(candidates, getDeps);

    // 3. Обрабатываем SCC по порядку с ранней остановкой.
    const onEvaluate = this.provider.onEvaluate;

    const markDependentsTriggered = (cell) => {
      temp.length = 0;
      this._collectDirectDependentsOfCoord(cell.sheet.name, cell.r, cell.c, temp);
      for (let i = 0; i < temp.length; i++) {
        triggeredByValue.add(temp[i]);
      }
    };

    for (let si = 0; si < sccs.length; si++) {
      const scc = sccs[si];
      const isCycle = scc.length > 1 || hasSelfLoop(scc[0]);
      if (isCycle) {
        for (let i = 0; i < scc.length; i++) {
          const cell = scc[i];
          const oldVal = preValues.has(cell) ? preValues.get(cell) : cell.val;
          cell.inCycle = true;
          cell.val = CYCLE_ERR;
          if (!valuesEqual(oldVal, CYCLE_ERR)) {
            markDependentsTriggered(cell);
          }
        }
        continue;
      }

      const cell = scc[0];
      const wasInCycle = cell.inCycle;
      cell.inCycle = false;

      const shouldEval = wasInCycle || directDirty.has(cell) || triggeredByValue.has(cell);
      if (!shouldEval) continue;

      if (onEvaluate) onEvaluate(cell.sheet.name, cell.addr);
      const oldVal = preValues.has(cell) ? preValues.get(cell) : cell.val;
      const newVal = this.evaluateFormula(cell.ast, cell.sheet.name);
      cell.val = newVal;

      if (!valuesEqual(oldVal, newVal)) {
        markDependentsTriggered(cell);
      }
    }
  }

  _makeDepResolver(nodeSet) {
    const selfLoopSet = new Set();
    const getDeps = (cell) => {
      const idx = cell._indexedDeps;
      if (!idx) return [];
      const out = [];
      for (const r of idx.refs) {
        const sheet = this.provider.getSheet(r.sheet);
        if (!sheet) continue;
        const target = sheet.get(r.r, r.c);
        if (!target || !target.ast) continue;
        if (target === cell) selfLoopSet.add(cell);
        if (nodeSet.has(target)) out.push(target);
      }
      for (const rg of idx.ranges) {
        const sheet = this.provider.getSheet(rg.sheet);
        if (!sheet || sheet.formulas.size === 0) continue;
        // Выбираем меньшее: обход формул листа или диапазона
        if (sheet.formulas.size <= 64 || (rg.r2 - rg.r1 + 1) * (rg.c2 - rg.c1 + 1) > sheet.formulas.size * 4) {
          for (const target of sheet.formulas) {
            if (target.r >= rg.r1 && target.r <= rg.r2 && target.c >= rg.c1 && target.c <= rg.c2) {
              if (target === cell) selfLoopSet.add(cell);
              if (nodeSet.has(target)) out.push(target);
            }
          }
        } else {
          for (const target of sheet.iterRange(rg.r1, rg.c1, rg.r2, rg.c2)) {
            if (!target.ast) continue;
            if (target === cell) selfLoopSet.add(cell);
            if (nodeSet.has(target)) out.push(target);
          }
        }
      }
      return out;
    };
    return {
      getDeps,
      hasSelfLoop: (cell) => selfLoopSet.has(cell),
    };
  }

  /** Вычисляет AST формулы (предполагается, что все зависимости уже актуальны). */
  evaluateFormula(ast, sheetName) {
    const ctx = {
      sheetName,
      getSheet: (name) => this.provider.getSheet(name),
      resolveName: (name) => {
        if (!this.parsedNames.has(name)) return errVal('#NAME?');
        const ref = this.parsedNames.get(name);
        if (ref === '#REF!') return errVal('#REF!');
        return ref;
      },
      evalScalarSafe: (node) => this._evalScalarSafe(node, ctx),
    };
    const res = this._evalScalarSafe(ast, ctx);
    if (res.type === 'empty') return numVal(ZERO);
    return res;
  }

  _evalScalarSafe(node, ctx) {
    try {
      return this._evalScalar(node, ctx);
    } catch (e) {
      if (e instanceof Fail) return errVal(e.code);
      throw e;
    }
  }

  _evalScalar(node, ctx) {
    switch (node.type) {
      case 'number':
        return numVal(node.value);
      case 'text':
        return textVal(node.value);
      case 'bool':
        return boolVal(node.value);
      case 'error':
        return errVal(node.code);
      case 'paren':
        return this._evalScalar(node.expr, ctx);
      case 'ref': {
        const sheetName = node.explicitSheet ? node.sheet : ctx.sheetName;
        const sheet = ctx.getSheet(sheetName);
        if (!sheet) return errVal('#REF!');
        const cell = sheet.get(node.r, node.c);
        return cell ? cell.val : EMPTY;
      }
      case 'range':
        return errVal('#VALUE!');
      case 'name': {
        const resolved = ctx.resolveName(node.name);
        if (isError(resolved)) return resolved;
        if (resolved.kind === 'range') return errVal('#VALUE!');
        const sheet = ctx.getSheet(resolved.sheet);
        if (!sheet) return errVal('#REF!');
        const cell = sheet.get(resolved.r, resolved.c);
        return cell ? cell.val : EMPTY;
      }
      case 'unary': {
        const v = this._evalScalar(node.arg, ctx);
        if (isError(v)) return v;
        const n = toNumber(v);
        const res = node.op === '-' && n !== ZERO ? -n : n;
        if (!inLimit(res)) return errVal('#NUM!');
        return numVal(res);
      }
      case 'chain': {
        let acc = this._evalScalar(node.first, ctx);
        for (let i = 0; i < node.rest.length; i++) {
          const { op, right } = node.rest[i];
          const rv = this._evalScalar(right, ctx);
          if (isError(acc)) return acc;
          if (isError(rv)) return rv;
          acc = this._binary(op, acc, rv);
          if (isError(acc)) return acc;
        }
        return acc;
      }
      case 'call': {
        const fn = FUNCTIONS[node.name];
        if (!fn) return errVal('#NAME?');
        return fn(node.args, ctx);
      }
      default:
        throw new Error(`неизвестный узел AST: ${node.type}`);
    }
  }

  _binary(op, a, b) {
    switch (op) {
      case '+': {
        const res = toNumber(a) + toNumber(b);
        if (!inLimit(res)) return errVal('#NUM!');
        return numVal(res);
      }
      case '-': {
        const res = toNumber(a) - toNumber(b);
        if (!inLimit(res)) return errVal('#NUM!');
        return numVal(res);
      }
      case '*': {
        const res = decMul(toNumber(a), toNumber(b));
        if (!inLimit(res)) return errVal('#NUM!');
        return numVal(res);
      }
      case '/': {
        const n = toNumber(a);
        const d = toNumber(b);
        if (d === ZERO) return errVal('#DIV/0!');
        const res = decDiv(n, d);
        if (!inLimit(res)) return errVal('#NUM!');
        return numVal(res);
      }
      case '&':
        return textVal(toText(a) + toText(b));
      case '=':
        return boolVal(compareValues(a, b) === 0);
      case '<>':
        return boolVal(compareValues(a, b) !== 0);
      case '<':
        return boolVal(compareValues(a, b) < 0);
      case '<=':
        return boolVal(compareValues(a, b) <= 0);
      case '>':
        return boolVal(compareValues(a, b) > 0);
      default:
        return boolVal(compareValues(a, b) >= 0);
    }
  }
}
