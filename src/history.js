// Журнал трансформаций ревизий и перенос правок с устаревшей ревизии (раздел 6).
import { MAX_COL, MAX_ROW } from './address.js';
import { BookError } from './errors.js';
import { formatFormula } from './parser.js';
import { rewriteAst, rewriteRef } from './rewrite.js';

function refRect(ref) {
  if (ref.kind === 'cell') {
    return { sheet: ref.sheet, r1: ref.r, c1: ref.c, r2: ref.r, c2: ref.c };
  }
  return { sheet: ref.sheet, r1: ref.r1, c1: ref.c1, r2: ref.r2, c2: ref.c2 };
}

/**
 * Извлекает адресную трансформацию (для журнала OT) из применённой нормализованной операции.
 * Возвращает null, если операция не меняет адреса/листы.
 */
export function opToForwardTransform(op) {
  switch (op.op) {
    case 'insertRows':
    case 'deleteRows':
    case 'insertCols':
    case 'deleteCols':
      return { op: op.op, sheet: op.sheet, at: op.at, count: op.count };
    case 'move': {
      const from = refRect(op.fromRef);
      return {
        op: 'move',
        from,
        to: { sheet: op.toRef.sheet, r: op.toRef.r, c: op.toRef.c },
      };
    }
    case 'renameSheet':
      return { op: 'renameSheet', sheet: op.sheet, name: op.name };
    case 'removeSheet':
      return { op: 'removeSheet', sheet: op.sheet };
    default:
      return null;
  }
}

/**
 * Обратная адресная трансформация при отмене (undo) применённой нормализованной операции:
 * - insert <-> delete
 * - move -> перенос прямоугольника назад
 * - renameSheet -> обратное переименование
 * - addSheet -> удаление листа
 * - остальные адресов не меняют
 */
export function opToInverseTransform(op) {
  switch (op.op) {
    case 'insertRows':
      return { op: 'deleteRows', sheet: op.sheet, at: op.at, count: op.count };
    case 'deleteRows':
      return { op: 'insertRows', sheet: op.sheet, at: op.at, count: op.count };
    case 'insertCols':
      return { op: 'deleteCols', sheet: op.sheet, at: op.at, count: op.count };
    case 'deleteCols':
      return { op: 'insertCols', sheet: op.sheet, at: op.at, count: op.count };
    case 'move': {
      const from = refRect(op.fromRef);
      const h = from.r2 - from.r1;
      const w = from.c2 - from.c1;
      return {
        op: 'move',
        from: {
          sheet: op.toRef.sheet,
          r1: op.toRef.r,
          c1: op.toRef.c,
          r2: op.toRef.r + h,
          c2: op.toRef.c + w,
        },
        to: { sheet: from.sheet, r: from.r1, c: from.c1 },
      };
    }
    case 'renameSheet':
      return { op: 'renameSheet', sheet: op.name, name: op.sheet };
    case 'addSheet':
      return { op: 'removeSheet', sheet: op.name };
    default:
      return null;
  }
}

/** Список прямых трансформаций для пачки нормализованных операций. */
export function batchForwardTransforms(normOps) {
  const out = [];
  for (const op of normOps) {
    const t = opToForwardTransform(op);
    if (t) out.push(t);
  }
  return out;
}

/** Список обратных трансформаций в обратном порядке (для undo). */
export function batchInverseTransforms(normOps) {
  const out = [];
  for (let i = normOps.length - 1; i >= 0; i--) {
    const t = opToInverseTransform(normOps[i]);
    if (t) out.push(t);
  }
  return out;
}

function transformSheetField(sheet, transform) {
  if (transform.op === 'renameSheet' && sheet === transform.sheet) {
    return transform.name;
  }
  if (transform.op === 'removeSheet' && sheet === transform.sheet) {
    throw new BookError('CONFLICT', `лист ${sheet} был удалён`);
  }
  return sheet;
}

function transformAxisPoint(axis, sheet, at, transform) {
  const nextSheet = transformSheetField(sheet, transform);
  if (transform.op === 'move') return { sheet: nextSheet, at };
  const isIns = transform.op === (axis === 'row' ? 'insertRows' : 'insertCols');
  const isDel = transform.op === (axis === 'row' ? 'deleteRows' : 'deleteCols');
  if ((!isIns && !isDel) || transform.sheet !== nextSheet) {
    return { sheet: nextSheet, at };
  }
  const max = axis === 'row' ? MAX_ROW : MAX_COL;
  if (isIns) {
    if (at < transform.at) return { sheet: nextSheet, at };
    const next = at + transform.count;
    if (next > max) throw new BookError('CONFLICT', 'вставляемое место вышло за край листа');
    return { sheet: nextSheet, at: next };
  }
  const end = transform.at + transform.count - 1;
  if (at < transform.at) return { sheet: nextSheet, at };
  if (at <= end) throw new BookError('CONFLICT', 'вставляемое место было удалено');
  return { sheet: nextSheet, at: at - transform.count };
}

function transformAxisRange(axis, sheet, at, count, transform) {
  const nextSheet = transformSheetField(sheet, transform);
  if (transform.op === 'move') return { sheet: nextSheet, at, count };
  const isIns = transform.op === (axis === 'row' ? 'insertRows' : 'insertCols');
  const isDel = transform.op === (axis === 'row' ? 'deleteRows' : 'deleteCols');
  if ((!isIns && !isDel) || transform.sheet !== nextSheet) {
    return { sheet: nextSheet, at, count };
  }
  const max = axis === 'row' ? MAX_ROW : MAX_COL;
  const a = at;
  const b = at + count - 1;

  if (isIns) {
    if (transform.at <= a) {
      const na = a + transform.count;
      if (na > max) throw new BookError('CONFLICT', 'удаляемый диапазон вышел за край листа');
      const nb = Math.min(b + transform.count, max);
      return { sheet: nextSheet, at: na, count: nb - na + 1 };
    }
    if (transform.at <= b) {
      const nb = Math.min(b + transform.count, max);
      return { sheet: nextSheet, at: a, count: nb - a + 1 };
    }
    return { sheet: nextSheet, at, count };
  }

  const end = transform.at + transform.count - 1;
  if (transform.at <= a && b <= end) {
    throw new BookError('CONFLICT', 'удаляемый диапазон уже удалён');
  }
  let na;
  if (a < transform.at) na = a;
  else if (a <= end) na = transform.at;
  else na = a - transform.count;

  let nb;
  if (b < transform.at) nb = b;
  else if (b <= end) nb = transform.at - 1;
  else nb = b - transform.count;

  return { sheet: nextSheet, at: na, count: nb - na + 1 };
}

/**
 * Проводит одну нормализованную операцию через одну трансформацию T (раздел 6).
 * Бросает BookError('CONFLICT'), если адрес, строка/столбец или лист стали #REF!.
 */
export function transformOpStep(op, transform) {
  switch (op.op) {
    case 'set': {
      const oldSheet = op.atRef.sheet;
      const atRes = rewriteRef(op.atRef, oldSheet, oldSheet, transform);
      if (atRes.ref === null) {
        throw new BookError('CONFLICT', 'целевая ячейка set стала #REF!');
      }
      const newSheet = atRes.ref.sheet;
      let nextAst = op.ast;
      let nextInput = op.input;
      if (op.ast) {
        const astRes = rewriteAst(op.ast, oldSheet, newSheet, transform);
        if (astRes.changed) {
          nextAst = astRes.ast;
          nextInput = formatFormula(nextAst);
        }
      }
      return { op: 'set', atRef: atRes.ref, input: nextInput, ast: nextAst };
    }

    case 'insertRows': {
      const res = transformAxisPoint('row', op.sheet, op.at, transform);
      return { op: 'insertRows', sheet: res.sheet, at: res.at, count: op.count };
    }

    case 'deleteRows': {
      const res = transformAxisRange('row', op.sheet, op.at, op.count, transform);
      return { op: 'deleteRows', sheet: res.sheet, at: res.at, count: res.count };
    }

    case 'insertCols': {
      const res = transformAxisPoint('col', op.sheet, op.at, transform);
      return { op: 'insertCols', sheet: res.sheet, at: res.at, count: op.count };
    }

    case 'deleteCols': {
      const res = transformAxisRange('col', op.sheet, op.at, op.count, transform);
      return { op: 'deleteCols', sheet: res.sheet, at: res.at, count: res.count };
    }

    case 'copy':
    case 'move': {
      const fRes = rewriteRef(op.fromRef, op.fromRef.sheet, op.fromRef.sheet, transform);
      if (fRes.ref === null) {
        throw new BookError('CONFLICT', `источник ${op.op} стал #REF!`);
      }
      const tRes = rewriteRef(op.toRef, op.toRef.sheet, op.toRef.sheet, transform);
      if (tRes.ref === null) {
        throw new BookError('CONFLICT', `назначение ${op.op} стало #REF!`);
      }
      return { op: op.op, fromRef: fRes.ref, toRef: tRes.ref };
    }

    case 'renameSheet':
      return { op: 'renameSheet', sheet: transformSheetField(op.sheet, transform), name: op.name };

    case 'removeSheet':
      return { op: 'removeSheet', sheet: transformSheetField(op.sheet, transform) };

    case 'defineName': {
      const rRes = rewriteRef(op.ref, op.ref.sheet, op.ref.sheet, transform);
      if (rRes.ref === null) {
        throw new BookError('CONFLICT', 'ссылка defineName стала #REF!');
      }
      return { op: 'defineName', name: op.name, ref: rRes.ref };
    }

    case 'addSheet':
    case 'removeName':
      return op;

    default:
      throw new Error(`неизвестная операция: ${op.op}`);
  }
}

/**
 * Проводит массив нормализованных операций через журнал ревизий с (base + 1) до rev.
 */
export function rebaseOps(normOps, revLog, base) {
  let current = normOps;
  for (let revIdx = base; revIdx < revLog.length; revIdx++) {
    const transforms = revLog[revIdx];
    if (transforms.length === 0) continue;
    for (const transform of transforms) {
      current = current.map((op) => transformOpStep(op, transform));
    }
  }
  return current;
}
