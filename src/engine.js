// Ядро вычислений книги: граф зависимостей, циклы, мемо и пересчёт пачкой.
//
// Ячейка формулы — { ast, text } (дерево из parser.js), обычная ячейка — { val }.
// Значение формулы лежит в memo (this.values). Пересчёт (recalc) получает список
// «грязных» ключей `лист!адрес` и:
//   * находит по статическим зависимостям (все ссылки и имена формулы, включая
//     невыбранные ветки) компоненты сильной связности (итеративный Тарьян);
//   * формулы-участники цикла (SCC из >1 вершины или ссылка на себя) получают
//     #CYCLE! и не вычисляются (onEvaluate не зовётся);
//   * остальные вычисляются один раз, в порядке зависимостей;
//   * вычисление выражения — на явном стеке кадров (без рекурсии вглубь), диапазоны
//     читаются по заполненным ячейкам листа (без перебора площади).
import { cellName, parseCell } from './address.js';
import { ERR, E, Fail, isError, compare, toCondition, toNumber, toText } from './values.js';
import { FUNCTIONS, callFunction, applyUnary, applyBinary, conditionOf } from './functions.js';
import { Range } from './ranges.js';
import { orderCorners } from './parser.js';

export const cellKey = (i, addr) => `${i}!${addr}`;

export function parseKey(key) {
  const dot = key.indexOf('!');
  return [Number(key.slice(0, dot)), key.slice(dot + 1)];
}

const at = (row, col) => cellName({ row, col });

/** Плоский список ссылок и имён формулы (статические зависимости). */
export function collectDeps(tree) {
  const refs = [];
  const names = [];
  const stack = [tree];
  while (stack.length) {
    const n = stack.pop();
    switch (n.type) {
      case 'ref': refs.push({ sheet: n.sheet, r1: n.a.row, r2: n.a.row, c1: n.a.col, c2: n.a.col }); break;
      case 'range': {
        const [p, q] = orderCorners(n.a, n.b);
        refs.push({ sheet: n.sheet, r1: p.row, r2: q.row, c1: p.col, c2: q.col });
        break;
      }
      case 'name': names.push(n.name); break;
      case 'paren': stack.push(n.inner); break;
      case 'unary': stack.push(n.arg); break;
      case 'binary': stack.push(n.left, n.right); break;
      case 'call': for (const a of n.args) stack.push(a); break;
      default: break;
    }
  }
  return { refs, names };
}

export const isFormulaCell = (cell) => cell !== undefined && cell.ast !== undefined;

export { isError as isErrorValue };

/**
 * Вычислитель книги. book: {
 *   sheets: [{ name, cells: Map(addr -> {ast, text} | {val}) }],
 *   rectCells(si, r1, r2, c1, c2) -> [{ addr, row, col, value }] (заполненные ячейки прямоугольника),
 *   lookupName(name) -> { sheet, r1, r2, c1, c2 } | null (ref: #REF!) | undefined (имени нет),
 *   sheetIndex(name) -> number (-1 нет),
 * }
 */
export class Engine {
  constructor(book) {
    this.book = book;
    this.values = new Map(); // ключ формулы -> значение
    this.asts = new Map(); // ключ -> дерево
    this.depsCache = new Map();
    this.rdeps = null;
    this.onEvaluate = null;
  }

  reset() { this.values.clear(); this.asts.clear(); this.resetGraph(); }

  resetGraph() {
    // после сдвига ячеек по тому же адресу может стоять другая формула
    this.depsCache.clear();
    this.asts.clear();
    this.rdeps = null;
  }

  /**
   * Значение ячейки для чтения. Если формула ещё не посчитана (например, после
   * openBook или undo), считаются она сама и весь её зависимостный куст в
   * топологическом порядке; цикл даёт #CYCLE!.
   */
  value(sheet, addr) {
    const i = this.book.sheetIndex(sheet);
    if (i < 0) return ERR['#REF!'];
    const key = cellKey(i, addr);
    const cell = this.book.sheets[i].cells.get(addr);
    if (cell === undefined) return null;
    if (cell.ast === undefined) return cell.val;
    if (this.values.has(key)) return this.values.get(key);
    this.recalcClosure(key);
    return this.values.has(key) ? this.values.get(key) : null;
  }

  /** Посчитать формулу key и всё, от чего она зависит (замыкание по зависимостям). */
  recalcClosure(key) {
    const closure = new Set();
    const stack = [key];
    while (stack.length) {
      const k = stack.pop();
      if (closure.has(k) || !this.isFormulaKey(k)) continue;
      closure.add(k);
      for (const d of this.depKeysOf(k)) if (!closure.has(d)) stack.push(d);
    }
    for (const comp of this.tarjan(closure)) {
      if (comp.cyclic) {
        for (const k of comp.keys) this.values.set(k, ERR['#CYCLE!']);
        continue;
      }
      const k = comp.keys[0];
      if (!this.values.has(k)) this.values.set(k, this.compute(k));
    }
  }

  /** Ключи формул, от которых прямо зависит формула key (без вычисления значений). */
  depKeysOf(key) {
    const out = [];
    for (const d of this.staticDeps(key)) {
      if (d.r1 === d.r2 && d.c1 === d.c2) {
        const a = cellKey(d.si, at(d.r1, d.c1));
        if (this.isFormulaKey(a)) out.push(a);
      } else {
        for (const f of this.filledInRange(d.si, d.r1, d.r2, d.c1, d.c2)) {
          if (f.formula) out.push(cellKey(d.si, f.addr));
        }
      }
    }
    return out;
  }

  /** Заполненные ячейки прямоугольника без вычисления: [{ addr, row, col, formula }]. */
  filledInRange(si, r1, r2, c1, c2) {
    const cells = this.book.sheets[si]?.cells;
    if (!cells || cells.size === 0) return [];
    const out = [];
    for (const [addr, cell] of cells) {
      const { row, col } = parseCell(addr);
      if (row < r1 || row > r2 || col < c1 || col > c2) continue;
      out.push({ addr, row, col, formula: cell.ast !== undefined });
    }
    return out;
  }

  /** Дерево формулы ключа (кэш). */
  tree(key) {
    let t = this.asts.get(key);
    if (t !== undefined) return t;
    const [i, addr] = parseKey(key);
    const cell = this.book.sheets[i].cells.get(addr);
    t = cell && cell.ast !== undefined ? cell.ast : { type: 'literal', value: 0n };
    this.asts.set(key, t);
    return t;
  }

  isFormulaKey(key) {
    const [i, addr] = parseKey(key);
    const cell = this.book.sheets[i]?.cells.get(addr);
    return cell !== undefined && cell.ast !== undefined;
  }

  /**
   * Статические зависимости формулы ключа: все ссылки и имена в тексте формулы
   * (включая невыбранные ветки IF). Возвращает [{ si, r1, r2, c1, c2, sheetName?, named? }];
   * лист, которого нет, зависимостей не даёт (значение формулы — #REF!).
   */
  staticDeps(key) {
    let cached = this.depsCache.get(key);
    if (cached) return cached;
    const [i] = parseKey(key);
    const out = [];
    const collected = collectDeps(this.tree(key));
    const push = (sheetName, r) => {
      const si = sheetName === null ? i : this.book.sheetIndex(sheetName);
      if (si < 0) return;
      out.push({ si, r1: r.r1, r2: r.r2, c1: r.c1, c2: r.c2, sheetName });
    };
    for (const ref of collected.refs) push(ref.sheet, ref);
    for (const name of collected.names) {
      const def = this.book.lookupName(name);
      if (def === undefined || def === null) continue;
      const si = def.sheet === null ? i : this.book.sheetIndex(def.sheet);
      if (si < 0) continue;
      out.push({ si, r1: def.r1, r2: def.r2, c1: def.c1, c2: def.c2, named: name, sheetName: def.sheet });
    }
    this.depsCache.set(key, out);
    return out;
  }

  /** Обратный граф: ключ ячейки -> Set ключей формул, которые от неё зависят. */
  graph() {
    if (this.rdeps) return this.rdeps;
    const rdeps = new Map();
    const link = (from, to) => {
      let set = rdeps.get(from);
      if (!set) { set = new Set(); rdeps.set(from, set); }
      set.add(to);
    };
    for (let i = 0; i < this.book.sheets.length; i++) {
      for (const [addr, cell] of this.book.sheets[i].cells) {
        if (cell.ast === undefined) continue;
        const to = cellKey(i, addr);
        for (const d of this.staticDeps(to)) {
          if (d.r1 === d.r2 && d.c1 === d.c2) link(cellKey(d.si, at(d.r1, d.c1)), to);
          else for (const f of this.filledInRange(d.si, d.r1, d.r2, d.c1, d.c2)) link(cellKey(d.si, f.addr), to);
        }
      }
    }
    this.rdeps = rdeps;
    return rdeps;
  }

  /** Формулы, прямо (статически) зависящие от ячейки (для copy/move/имен). */
  rdepsOf(si, addr) {
    const g = this.graph();
    return g.get(cellKey(si, addr)) ?? new Set();
  }

  /**
   * Пересчёт пачкой: seeds — Set ключей формул, обязанных пересчитаться;
   * beforeValues — Map значений всех заполненных ячеек до ревизии (null — только
   * по memo). Зависимые формулы вычисляются только если значение их зависимости
   * изменилось относительно beforeValues. Каждая формула вычисляется не больше
   * одного раза. Циклы — по статическим зависимостям: участник цикла получает
   * #CYCLE! без вычисления (onEvaluate не зовётся). Возвращает вычисленные ключи.
   */
  recalc(seeds, beforeValues = null) {
    const graph = this.graph();
    const candidates = new Set();
    const queue = [];
    for (const k of seeds) {
      if (!candidates.has(k) && this.isFormulaKey(k)) { candidates.add(k); queue.push(k); }
    }
    while (queue.length) {
      const k = queue.pop();
      const next = graph.get(k);
      if (!next) continue;
      for (const n of next) if (!candidates.has(n) && this.isFormulaKey(n)) { candidates.add(n); queue.push(n); }
    }
    if (!candidates.size) return [];
    const had = new Map();
    for (const k of candidates) had.set(k, this.values.has(k));
    const comps = this.tarjan(candidates);
    const evaluated = [];
    const changed = new Set();
    for (const comp of comps) {
      if (comp.cyclic) {
        for (const k of comp.keys) {
          const prev = this.values.get(k);
          this.values.set(k, ERR['#CYCLE!']);
          if (!had.get(k) || prev !== ERR['#CYCLE!']) changed.add(k);
        }
        continue;
      }
      const k = comp.keys[0];
      if (!seeds.has(k) && !this.#dependencyChanged(k, beforeValues, changed)) continue;
      const v = this.compute(k);
      evaluated.push(k);
      this.values.set(k, v);
      if (!had.get(k) || !sameValue(beforeValues?.get(k), v)) changed.add(k);
    }
    return evaluated;
  }

  /** Изменилось ли значение какой-либо прямой зависимости формулы (относительно «до пачки»). */
  #dependencyChanged(key, beforeValues, changed) {
    const was = (a) => (beforeValues ? beforeValues.get(a) : undefined);
    for (const d of this.staticDeps(key)) {
      const first = d.r1 === d.r2 && d.c1 === d.c2 ? [{ addr: at(d.r1, d.c1), formula: this.isFormulaKey(cellKey(d.si, at(d.r1, d.c1))) }]
        : this.filledInRange(d.si, d.r1, d.r2, d.c1, d.c2);
      for (const f of first) {
        const a = cellKey(d.si, f.addr);
        if (f.formula) { if (changed.has(a)) return true; continue; }
        if (!beforeValues || !beforeValues.has(a) || !sameValue(was(a), this.#currentValue(a))) return true;
      }
    }
    return false;
  }

  /** Текущее значение ячейки (обычной — val; формулы — memo). */
  #currentValue(key) {
    const [i, addr] = parseKey(key);
    const cell = this.book.sheets[i]?.cells.get(addr);
    if (cell === undefined) return null;
    if (cell.ast === undefined) return cell.val;
    return this.values.has(key) ? this.values.get(key) : null;
  }

  /** Все ключи формул книги. */
  allFormulaKeys() {
    const out = [];
    for (let i = 0; i < this.book.sheets.length; i++) {
      for (const [addr, cell] of this.book.sheets[i].cells) if (cell.ast !== undefined) out.push(cellKey(i, addr));
    }
    return out;
  }

  /** Ссылается ли формула на лист по имени (явно или через имя диапазона). */
  usesSheetName(key) {
    for (const d of this.staticDeps(key)) {
      if (d.sheetName !== undefined && d.sheetName !== null) return true;
      if (d.named) return true;
    }
    return false;
  }

  /** Итеративный Тарьян по зависимостям внутри dirty. */
  tarjan(dirty) {
    const edgeCache = new Map();
    const edgesOf = (k) => {
      let e = edgeCache.get(k);
      if (e) return e;
      e = [];
      for (const d of this.staticDeps(k)) {
        if (d.r1 === d.r2 && d.c1 === d.c2) {
          const to = cellKey(d.si, at(d.r1, d.c1));
          if (dirty.has(to)) e.push(to);
        } else {
          for (const f of this.filledInRange(d.si, d.r1, d.r2, d.c1, d.c2)) {
            const to = cellKey(d.si, f.addr);
            if (dirty.has(to)) e.push(to);
          }
        }
      }
      edgeCache.set(k, e);
      return e;
    };
    const index = new Map();
    const low = new Map();
    const on = new Set();
    const stack = [];
    const comps = [];
    let counter = 0;
    for (const root of dirty) {
      if (index.has(root)) continue;
      const call = [{ v: root, edges: null, i: 0 }];
      while (call.length) {
        const f = call.at(-1);
        if (f.edges === null) {
          f.edges = edgesOf(f.v);
          index.set(f.v, counter); low.set(f.v, counter); counter++;
          stack.push(f.v); on.add(f.v);
        }
        if (f.i < f.edges.length) {
          const w = f.edges[f.i++];
          if (!index.has(w)) { call.push({ v: w, edges: null, i: 0 }); continue; }
          if (on.has(w)) low.set(f.v, Math.min(low.get(f.v), index.get(w)));
          continue;
        }
        if (low.get(f.v) === index.get(f.v)) {
          const keys = [];
          for (;;) {
            const w = stack.pop();
            on.delete(w);
            keys.push(w);
            if (w === f.v) break;
          }
          comps.push({ keys, cyclic: keys.length > 1 || f.edges.includes(f.v) });
        }
        call.pop();
        if (call.length) {
          const p = call.at(-1);
          low.set(p.v, Math.min(low.get(p.v), low.get(f.v)));
        }
      }
    }
    return comps;
  }

  // ------------------------------------------------------------ вычисление формулы

  /** Вычисляет формулу ключа (все её зависимости уже имеют значения). */
  compute(key) {
    const [i, addr] = parseKey(key);
    const sheet = this.book.sheets[i].name;
    if (this.onEvaluate) this.onEvaluate(sheet, addr);
    let v;
    try {
      v = this.evalTree(this.tree(key), i);
    } catch (e) {
      if (!(e instanceof Fail)) throw e;
      v = ERR[e.code] ?? new E(e.code);
    }
    if (v === null) v = 0n; // пустой результат формулы — число 0
    if (v !== null && typeof v === 'object' && v.kind === 'range') v = ERR['#VALUE!']; // диапазон только аргумент функции
    return v;
  }

  /** Значение ячейки листа si (sheetName === null — лист формулы; иначе имя). */
  cellValue(self, sheetName, row, col) {
    const si = sheetName === null ? self : this.book.sheetIndex(sheetName);
    if (si < 0) return ERR['#REF!'];
    const a = at(row, col);
    const cell = this.book.sheets[si].cells.get(a);
    if (cell === undefined) return null;
    if (cell.ast === undefined) return cell.val;
    const key = cellKey(si, a);
    return this.values.has(key) ? this.values.get(key) : null;
  }

  makeRange(self, sheetName, r1, r2, c1, c2) {
    const si = sheetName === null ? self : this.book.sheetIndex(sheetName);
    const get = (row, col) => this.cellValue(self, sheetName, row, col);
    const entries = () => (si < 0 ? [] : this.book.rectCells(si, r1, r2, c1, c2));
    const name = sheetName === null ? this.book.sheets[self].name : sheetName;
    return new Range(name, r1, r2, c1, c2, get, entries);
  }

  /** Вычисление дерева на явном стеке кадров (без рекурсии вглубь). */
  evalTree(tree, self) {
    const stack = [{ n: tree, s: 0, vals: null }];
    let ret;
    for (;;) {
      const f = stack.at(-1);
      if (!f) return ret;
      const n = f.n;
      switch (f.s) {
        case 0:
          switch (n.type) {
            case 'literal': ret = n.value; stack.pop(); break;
            case 'error': ret = ERR[n.code] ?? new E(n.code); stack.pop(); break;
            case 'ref':
              // ссылка-аргумент функции (SUMIF, MATCH, INDEX, SUM, …) — диапазон 1x1: из
              // диапазонов функции берут только числа, а не «как число»;
              ret = f.arg ? this.makeRange(self, n.sheet, n.a.row, n.a.row, n.a.col, n.a.col)
                : this.cellValue(self, n.sheet, n.a.row, n.a.col);
              stack.pop();
              break;
            case 'range': {
              const [p, q] = orderCorners(n.a, n.b);
              ret = this.makeRange(self, n.sheet, p.row, q.row, p.col, q.col);
              stack.pop();
              break;
            }
            case 'name': {
              const def = this.book.lookupName(n.name);
              if (def === undefined) ret = ERR['#NAME?'];
              else if (def === null) ret = ERR['#REF!'];
              else if (def.sheet !== null && this.book.sheetIndex(def.sheet) < 0) ret = ERR['#REF!'];
              else if (def.r1 === def.r2 && def.c1 === def.c2) ret = f.arg ? this.makeRange(self, def.sheet, def.r1, def.r1, def.c1, def.c1) : this.cellValue(self, def.sheet, def.r1, def.c1);
              else ret = this.makeRange(self, def.sheet, def.r1, def.r2, def.c1, def.c2);
              stack.pop();
              break;
            }
            case 'paren': f.s = 1; stack.push({ n: n.inner, s: 0, vals: null }); break;
            case 'unary': f.s = 1; stack.push({ n: n.arg, s: 0, vals: null }); break;
            case 'binary': f.s = 1; f.vals = []; stack.push({ n: n.left, s: 0, vals: null }); break;
            case 'call': {
              const fn = FUNCTIONS[n.name];
              if (!fn) { ret = ERR['#NAME?']; stack.pop(); break; }
              if (fn.lazy) { f.s = 2; f.stage = 0; break; }
              f.s = 3; f.vals = [];
              stack.push({ n: n.args[0], s: 0, vals: null, arg: true });
              break;
            }
            default: throw new Error(`неизвестный узел ${n.type}`);
          }
          break;
        case 1: // пришло значение аргумента унарного/бинарного узла
          if (n.type === 'paren') { stack.pop(); break; }
          if (n.type === 'unary') {
            ret = applyUnary(n.op, ret);
            stack.pop();
            break;
          }
          f.vals.push(ret);
          if (f.vals.length === 1) { stack.push({ n: n.right, s: 0, vals: null }); break; }
          ret = applyBinary(n.op, f.vals[0], f.vals[1]);
          stack.pop();
          break;
        case 2: // ленивые: IF, IFERROR
          if (n.name === 'IF') {
            if (f.stage === 0) { f.stage = 1; stack.push({ n: n.args[0], s: 0, vals: null }); break; }
            if (f.stage === 1) {
              const cond = isError(ret) ? ret : toCond(ret);
              if (isError(cond)) { ret = cond; stack.pop(); break; }
              const branch = cond ? n.args[1] : (n.args.length > 2 ? n.args[2] : undefined);
              if (branch === undefined) { ret = false; stack.pop(); break; }
              f.stage = 2;
              stack.push({ n: branch, s: 0, vals: null });
              break;
            }
            stack.pop();
            break;
          }
          if (f.stage === 0) { f.stage = 1; stack.push({ n: n.args[0], s: 0, vals: null }); break; }
          if (f.stage === 1) {
            if (!isError(ret)) { stack.pop(); break; }
            f.stage = 2;
            stack.push({ n: n.args[1], s: 0, vals: null });
            break;
          }
          stack.pop();
          break;
        case 3: // обычная функция: аргументы по порядку
          f.vals.push(ret);
          if (f.vals.length < n.args.length) { stack.push({ n: n.args[f.vals.length], s: 0, vals: null, arg: true }); break; }
          ret = callFunction(n.name, f.vals);
          stack.pop();
          break;
        default: throw new Error('bad state');
      }
    }
  }
}

const toCond = (v) => {
  try { return toCondition(v); } catch (e) { if (e instanceof Fail) return ERR[e.code] ?? new E(e.code); throw e; }
};


/** Равенство значений (числа — по значению BigInt, ошибки — по коду). */
export function sameValue(a, b) {
  if (a === b) return true;
  if (a instanceof E && b instanceof E) return a.code === b.code;
  return false;
}
