// Перестройка ссылок в дереве формулы (раздел 4 ТЗ). Узлы-ссылки в дереве всегда
// каноничны: диапазон хранит углы «левый верхний : правый нижний» (`a` — меньший
// ряд/столбец), $ остаётся при своей координате (absRow/absCol).
//
// mapRef(ref) получает { sheet: string|null, r1, r2, c1, c2 } (sheet === null —
// ссылка без листа, значит лист самой формулы) и возвращает такой же объект
// (можно с другим sheet) или null — ссылка пропала (#REF!).

/** Прямоугольник узла-ссылки. */
export function nodeRect(n) {
  if (n.type === 'ref') return { sheet: n.sheet, r1: n.a.row, r2: n.a.row, c1: n.a.col, c2: n.a.col };
  return { sheet: n.sheet, r1: n.a.row, r2: n.b.row, c1: n.a.col, c2: n.b.col };
}

/** Узел по прямоугольнику: $ остаётся при координате, если она не изменилась. */
function nodeFromRect(node, ref) {
  const abs = (old, row, col, key, val) => {
    if (old.absRow !== undefined && old.absRow === key) return val;
    return val;
  };
  if (ref.r1 === ref.r2 && ref.c1 === ref.c2) {
    const old = node.type === 'range' ? node.a : node.a;
    return {
      type: 'ref',
      sheet: ref.sheet,
      a: {
        row: ref.r1, col: ref.c1,
        // одиночная ссылка была или углом диапазона — $ по совпадению координат
        absRow: old.row === ref.r1 ? old.absRow : (node.type === 'range' ? node.b.absRow : false),
        absCol: old.col === ref.c1 ? old.absCol : (node.type === 'range' ? node.b.absCol : false),
      },
    };
  }
  if (node.type === 'ref') {
    return { type: 'range', sheet: ref.sheet, a: { row: ref.r1, col: ref.c1, absRow: false, absCol: false }, b: { row: ref.r2, col: ref.c2, absRow: false, absCol: false } };
  }
  // диапазон: углы могли переставиться — $ при координате (по значению)
  const a = {
    row: ref.r1, col: ref.c1,
    absRow: node.a.row === ref.r1 ? node.a.absRow : node.b.absRow,
    absCol: node.a.col === ref.c1 ? node.a.absCol : node.b.absCol,
  };
  const b = {
    row: ref.r2, col: ref.c2,
    absRow: node.b.row === ref.r2 ? node.b.absRow : node.a.absRow,
    absCol: node.b.col === ref.c2 ? node.b.absCol : node.a.absCol,
  };
  return { type: 'range', sheet: ref.sheet, a, b };
}

/**
 * Обходит дерево, переписывая узлы ссылок/диапазонов через mapRef.
 * mapRef(ref) -> ref | null (null — узел станет error #REF!).
 * Возвращает новое дерево; неизменившиеся части разделяются.
 */
export function mapTree(tree, mapRef) {
  const walk = (n) => {
    switch (n.type) {
      case 'literal':
      case 'error':
        return n;
      case 'ref':
      case 'range': {
        const ref = nodeRect(n);
        const out = mapRef(ref, n);
        if (out === null) return { type: 'error', code: '#REF!' };
        if (out.sheet === ref.sheet && out.r1 === ref.r1 && out.r2 === ref.r2 && out.c1 === ref.c1 && out.c2 === ref.c2) return n;
        return nodeFromRect(n, out);
      }
      case 'name':
        return n;
      case 'paren': {
        const inner = walk(n.inner);
        return inner === n.inner ? n : { ...n, inner };
      }
      case 'unary':
        return { ...n, arg: walk(n.arg) };
      case 'binary':
        return { ...n, left: walk(n.left), right: walk(n.right) };
      case 'call':
        return { ...n, args: n.args.map(walk) };
      default:
        throw new Error(`неизвестный узел ${n.type}`);
    }
  };
  return walk(tree);
}

/** Есть ли в дереве хоть одна ссылка, к которой применится mapRef (для раннего выхода). */
export function mapTreeChanged(tree, mapRef) {
  let changed = false;
  const out = mapTree(tree, (ref, n) => {
    const r = mapRef(ref, n);
    if (r === null || r.sheet !== ref.sheet || r.r1 !== ref.r1 || r.r2 !== ref.r2 || r.c1 !== ref.c1 || r.c2 !== ref.c2) changed = true;
    return r;
  });
  return { tree: out, changed };
}

/**
 * Обходит дерево и переписывает узлы ссылок/диапазонов через fn(node) -> node | null
 * (null — #REF!). Возвращает { tree, changed }.
 */
export function mapNodes(tree, fn) {
  const walk = (n) => {
    switch (n.type) {
      case 'literal':
      case 'error':
      case 'name':
        return n;
      case 'ref':
      case 'range': {
        const out = fn(n);
        return out === null ? { type: 'error', code: '#REF!' } : out;
      }
      case 'paren': {
        const a = walk(n.inner);
        return a === n.inner ? n : { ...n, inner: a };
      }
      case 'unary': {
        const a = walk(n.arg);
        return a === n.arg ? n : { ...n, arg: a };
      }
      case 'binary': {
        const l = walk(n.left);
        const r = walk(n.right);
        return l === n.left && r === n.right ? n : { ...n, left: l, right: r };
      }
      case 'call': {
        const args = n.args.map(walk);
        return args.every((a, i) => a === n.args[i]) ? n : { ...n, args };
      }
      default:
        throw new Error(`неизвестный узел ${n.type}`);
    }
  };
  const out = walk(tree);
  return { tree: out, changed: out !== tree };
}

/** Есть ли в дереве узел-ссылка, к которой можно применить fn (быстрый тест). */
export const hasRefs = (tree) => {
  const stack = [tree];
  while (stack.length) {
    const n = stack.pop();
    if (n.type === 'ref' || n.type === 'range') return true;
    if (n.type === 'paren') stack.push(n.inner);
    else if (n.type === 'unary') stack.push(n.arg);
    else if (n.type === 'binary') stack.push(n.left, n.right);
    else if (n.type === 'call') stack.push(...n.args);
  }
  return false;
};
