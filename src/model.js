// Содержимое книги и элементарные обратимые действия над ним. Любая правка, отмена,
// повтор и откат пачки — это последовательность таких действий:
//   ['c', лист, ключ, было, стало, quiet]  ввод ячейки (null — пусто)
//   ['n', имя, было, стало, quiet]         ссылка имени строкой (null — имени нет)
//   ['ins' | 'del', лист, 'r' | 'c', at, count]  сдвиг ячеек
//   ['ren', старое, новое]
//   ['as' | 'rs', лист, место]             добавить или убрать пустой лист
// quiet: ссылки только переехали, значение формулы или имени не изменилось.
import { MAX_COL, keyCol, keyName, keyRow } from './coords.js';
import { Graph, components } from './graph.js';
import { Evaluator } from './evaluator.js';
import { parse, parseAddress, refText } from './formula.js';
import { CYCLE, literal, same } from './values.js';
import { Sheet } from './sheet.js';

export function makeCell(input) {
  const tree = input[0] === '=' ? parse(input) : null;
  return { input, tree, value: tree ? undefined : literal(input) };
}

/** Ссылка имени {sheet, a, b} <-> 'Лист!$A$1:$B$2'; null <-> '#REF!'. */
export function nameText(ref) {
  if (!ref) return '#REF!';
  const fixed = (p) => p && { ...p, ar: true, ac: true };
  return refText({ sheet: ref.sheet, a: fixed(ref.a), b: fixed(ref.b) });
}

export function nameRef(text) {
  if (text === '#REF!') return null;
  const cells = text.lastIndexOf('!') + 1; // `$` в имени листа не трогаем
  const ref = parseAddress(text.slice(0, cells) + text.slice(cells).replaceAll('$', ''));
  if (!ref) throw new Error(`неверная ссылка имени ${text}`);
  return ref;
}

export function inverse(action) {
  const [kind] = action;
  if (kind === 'c' || kind === 'n') {
    const out = action.slice();
    const i = kind === 'c' ? 3 : 2;
    [out[i], out[i + 1]] = [out[i + 1], out[i]];
    return out;
  }
  if (kind === 'ren') return ['ren', action[2], action[1]];
  const opposite = { ins: 'del', del: 'ins', as: 'rs', rs: 'as' };
  return [opposite[kind], ...action.slice(1)];
}

export class Model {
  constructor(onEvaluate) {
    this.onEvaluate = onEvaluate;
    this.sheets = [];
    this.names = new Map(); // имя -> ссылка или null
    this.graph = new Graph();
    this.epoch = 0;
    this.#settle();
    this.stale = true;
  }

  sheet(name) {
    return this.sheets.find((s) => s.name === name);
  }

  /** Всё, что накоплено для пересчёта, отработано. */
  #settle() {
    this.before = new Map(); // лист -> ключ -> значение до пачки
    this.namesBefore = new Map();
    this.pending = new Set(); // формулы, которые надо вычислить в любом случае
    this.sheetsChanged = false;
  }

  /**
   * Выполняет действие. В `journal` остаётся всё, что нужно для отката: само действие
   * и прежний объект (ячейка или лист).
   */
  perform(action, journal) {
    const [kind, name] = action;
    let previous = null;
    if (kind === 'c') {
      const [, , key, , after, quiet] = action;
      const sheet = this.sheet(name);
      previous = sheet.cells.get(key) ?? null;
      const cell = after === null ? null : makeCell(after);
      if (quiet && previous && cell) {
        cell.value = previous.value;
        cell.cyclic = previous.cyclic;
        cell.bind = previous.bind;
        if (this.pending.has(previous)) this.pending.add(cell);
      } else {
        let values = this.before.get(sheet);
        if (!values) this.before.set(sheet, (values = new Map()));
        if (!values.has(key)) values.set(key, previous?.value ?? null);
        if (cell?.tree) this.pending.add(cell);
      }
      this.#place(sheet, key, cell, previous);
    } else if (kind === 'n') {
      const [, , before, after, quiet] = action;
      if (!quiet && !this.namesBefore.has(name)) this.namesBefore.set(name, before);
      this.#setName(name, after);
    } else if (kind === 'ins' || kind === 'del') {
      const [, , axis, at, count] = action;
      const sheet = this.sheet(name);
      const delta = kind === 'ins' ? count : -count;
      sheet.shift(axis, at, delta);
      this.#shiftBefore(sheet, axis, at, delta);
      this.stale = true;
    } else if (kind === 'ren') {
      this.sheet(name).name = action[2];
      this.stale = this.sheetsChanged = true;
    } else if (kind === 'as') {
      this.sheets.splice(action[2], 0, new Sheet(name));
      this.stale = this.sheetsChanged = true;
    } else {
      [previous] = this.sheets.splice(action[2], 1);
      this.before.delete(previous);
      this.stale = this.sheetsChanged = true;
    }
    journal.push([action, previous]);
  }

  #place(sheet, key, cell, previous) {
    if (!this.stale && previous?.tree) this.graph.remove(previous);
    if (cell) sheet.put(key, cell);
    else sheet.delete(key);
    if (!this.stale && cell?.tree) this.graph.add(cell, this.names);
  }

  #setName(name, text) {
    if (text === null) this.names.delete(name);
    else this.names.set(name, nameRef(text));
    this.stale = true;
  }

  #shiftBefore(sheet, axis, at, delta) {
    const values = this.before.get(sheet);
    if (!values) return;
    const moved = new Map();
    for (const [key, value] of values) {
      const coord = axis === 'r' ? keyRow(key) : keyCol(key);
      if (coord < at) moved.set(key, value);
      else if (delta > 0 || coord >= at - delta) moved.set(key + delta * (axis === 'r' ? MAX_COL : 1), value);
    }
    this.before.set(sheet, moved);
  }

  /** Возвращает содержимое к состоянию до действий из `journal`; пересчёта ещё не было. */
  rollback(journal) {
    for (const [action, previous] of journal.reverse()) {
      const [kind, name] = action;
      if (kind === 'c') {
        const sheet = this.sheet(name);
        if (previous) sheet.put(action[2], previous);
        else sheet.delete(action[2]);
      } else if (kind === 'n') this.#setName(name, action[2]);
      else if (kind === 'ins' || kind === 'del') {
        this.sheet(name).shift(action[2], action[3], kind === 'ins' ? -action[4] : action[4]);
      } else if (kind === 'ren') this.sheet(action[2]).name = name;
      else if (kind === 'as') this.sheets.splice(action[2], 1);
      else this.sheets.splice(action[2], 0, previous);
    }
    this.stale = true;
    this.#settle();
  }

  // ---- граф и пересчёт

  #index() {
    if (!this.stale) return;
    this.graph.clear();
    for (const sheet of this.sheets) {
      for (const cell of sheet.cells.values()) if (cell.tree) this.graph.add(cell, this.names);
    }
    this.stale = false;
  }

  #resolve(cell) {
    return cell.deps.map((dep) => this.sheet(dep.sheet) ?? null);
  }

  /** Зависимости среди формул из `inside`; диапазон — промежуточный узел. */
  #successors(vertex, inside) {
    const out = [];
    const push = (cell) => {
      if (cell?.tree && inside(cell)) out.push(cell);
    };
    if (vertex.deps) {
      for (const dep of vertex.deps) {
        if (dep.range) out.push(dep.range);
        else push(this.sheet(dep.sheet)?.cells.get(dep.key));
      }
    } else {
      const sheet = this.sheet(vertex.sheet);
      if (sheet) for (const key of sheet.rect(vertex.r1, vertex.c1, vertex.r2, vertex.c2)) push(sheet.cells.get(key));
    }
    return out;
  }

  /** Формулы компонент в порядке вычисления; `cyclic` — зависит от себя. */
  #ordered(cells, inside, fn) {
    components(cells, (v) => this.#successors(v, inside), (group) => {
      const formulas = group.filter((v) => v.deps);
      const cyclic = group.length > 1
        || formulas.some((c) => c.deps.some((d) => !d.range && d.key === c.key && d.sheet === c.sheet.name));
      for (const cell of formulas) fn(cell, cyclic);
    });
  }

  /** Для книги из файла: значения уже есть, нужны только зависимости и участники циклов. */
  restore() {
    this.#index();
    this.#ordered(this.graph.formulas, () => true, (cell, cyclic) => {
      cell.cyclic = cyclic;
      cell.bind = this.#resolve(cell);
    });
    this.#settle();
  }

  /** Пересчитывает то, что затронуто накопленными изменениями; каждую формулу не больше раза. */
  recalculate() {
    this.#index();
    this.#forceRebound();
    const epoch = ++this.epoch;
    const affected = [];
    const reach = (cell) => {
      if (cell.seen === epoch) return;
      cell.seen = epoch;
      affected.push(cell);
    };
    const dirty = (cell) => {
      cell.dirty = epoch;
    };
    const changed = (sheet, key) => this.graph.users(sheet.name, key, 'fired', epoch, dirty);

    for (const cell of this.pending) if (cell.sheet.cells.get(cell.key) === cell && this.sheets.includes(cell.sheet)) reach(cell);
    for (const [sheet, values] of this.before) {
      for (const [key, old] of values) {
        this.graph.users(sheet.name, key, 'seen', epoch, reach);
        const cell = sheet.cells.get(key);
        if (!cell?.tree && !same(old, cell?.value ?? null)) changed(sheet, key);
      }
    }
    for (let i = 0; i < affected.length; i++) {
      this.graph.users(affected[i].sheet.name, affected[i].key, 'seen', epoch, reach);
    }

    this.#ordered(affected, (cell) => cell.seen === epoch, (cell, cyclic) => {
      const values = this.before.get(cell.sheet);
      const old = values?.has(cell.key) ? values.get(cell.key) : cell.value;
      if (cyclic) cell.value = CYCLE;
      else if (this.pending.has(cell) || cell.dirty === epoch || cell.cyclic) {
        this.onEvaluate?.(cell.sheet.name, keyName(cell.key));
        cell.value = new Evaluator(this.#context(), cell.sheet.name).run(cell.tree);
      }
      cell.cyclic = cyclic;
      cell.bind = this.#resolve(cell);
      if (!same(old, cell.value)) changed(cell.sheet, cell.key);
    });
    this.#settle();
  }

  #context() {
    return { sheet: (name) => this.sheet(name), names: this.names };
  }

  /** Появился или пропал лист, на который ссылались, или изменилось имя. */
  #forceRebound() {
    const names = new Set();
    for (const [name, before] of this.namesBefore) {
      const now = this.names.has(name) ? nameText(this.names.get(name)) : null;
      if (now !== before) names.add(name);
    }
    if (!names.size && !this.sheetsChanged) return;
    for (const cell of this.graph.formulas) {
      const renamed = names.size && [...cell.names].some((n) => names.has(n));
      const rebound = this.sheetsChanged && cell.bind
        && this.#resolve(cell).some((sheet, i) => sheet !== cell.bind[i]);
      if (renamed || rebound) this.pending.add(cell);
    }
  }
}
