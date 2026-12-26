// Единый переписчик ссылок (разделы 4 и 6): служит формулам, именам и трансформации правок.
import { formatRef, MAX_COL, MAX_ROW, normalizeRangeCorners, parseQualifiedRef } from './address.js';

function shiftIndexInsert(idx, at, count, max) {
  if (idx < at) return idx;
  const next = idx + count;
  return next > max ? null : next;
}

function shiftRangeInsert(a, b, at, count, max) {
  if (at <= a) {
    const na = a + count;
    if (na > max) return null;
    const nb = Math.min(b + count, max);
    return { a: na, b: nb, clipped: b + count > max };
  }
  if (at <= b) {
    const nb = Math.min(b + count, max);
    return { a, b: nb, clipped: b + count > max };
  }
  return { a, b, clipped: false };
}

function shiftIndexDelete(idx, at, count) {
  const end = at + count - 1;
  if (idx < at) return idx;
  if (idx <= end) return null;
  return idx - count;
}

function shiftRangeDelete(a, b, at, count) {
  const end = at + count - 1;
  if (at <= a && b <= end) return null;
  let na;
  if (a < at) na = a;
  else if (a <= end) na = at;
  else na = a - count;

  let nb;
  if (b < at) nb = b;
  else if (b <= end) nb = at - 1;
  else nb = b - count;

  const shrunk = (nb - na) !== (b - a);
  return { a: na, b: nb, shrunk };
}

/**
 * Перестраивает одну ссылку (cell или range) по правилам раздела 4.
 *
 * Возвращает:
 * - ref: новая ссылка или null (означает #REF!)
 * - changed: изменилась ли ссылка
 * - destructive: потеряна ли обратимость при простом обратном сдвиге (для undo)
 * - sizeChanged: изменился ли размер диапазона
 * - becameRefErr: превратилась ли ссылка в #REF!
 */
export function rewriteRef(ref, ownerSheetBefore, ownerSheetAfter, transform) {
  const effSheet = ref.explicitSheet ? ref.sheet : ownerSheetBefore;

  switch (transform.op) {
    case 'insertRows': {
      if (effSheet !== transform.sheet) {
        return { ref, changed: false, destructive: false, sizeChanged: false, becameRefErr: false };
      }
      if (ref.kind === 'cell') {
        const nr = shiftIndexInsert(ref.r, transform.at, transform.count, MAX_ROW);
        if (nr === null) return { ref: null, changed: true, destructive: true, sizeChanged: false, becameRefErr: true };
        if (nr === ref.r) return { ref, changed: false, destructive: false, sizeChanged: false, becameRefErr: false };
        return { ref: { ...ref, r: nr }, changed: true, destructive: false, sizeChanged: false, becameRefErr: false };
      }
      const res = shiftRangeInsert(ref.r1, ref.r2, transform.at, transform.count, MAX_ROW);
      if (res === null) return { ref: null, changed: true, destructive: true, sizeChanged: true, becameRefErr: true };
      const changed = res.a !== ref.r1 || res.b !== ref.r2;
      const sizeChanged = (res.b - res.a) !== (ref.r2 - ref.r1);
      return {
        ref: changed ? { ...ref, r1: res.a, r2: res.b } : ref,
        changed,
        destructive: res.clipped,
        sizeChanged,
        becameRefErr: false,
      };
    }

    case 'deleteRows': {
      if (effSheet !== transform.sheet) {
        return { ref, changed: false, destructive: false, sizeChanged: false, becameRefErr: false };
      }
      if (ref.kind === 'cell') {
        const nr = shiftIndexDelete(ref.r, transform.at, transform.count);
        if (nr === null) return { ref: null, changed: true, destructive: true, sizeChanged: false, becameRefErr: true };
        if (nr === ref.r) return { ref, changed: false, destructive: false, sizeChanged: false, becameRefErr: false };
        return { ref: { ...ref, r: nr }, changed: true, destructive: false, sizeChanged: false, becameRefErr: false };
      }
      const res = shiftRangeDelete(ref.r1, ref.r2, transform.at, transform.count);
      if (res === null) return { ref: null, changed: true, destructive: true, sizeChanged: true, becameRefErr: true };
      const changed = res.a !== ref.r1 || res.b !== ref.r2;
      return {
        ref: changed ? { ...ref, r1: res.a, r2: res.b } : ref,
        changed,
        destructive: res.shrunk,
        sizeChanged: res.shrunk,
        becameRefErr: false,
      };
    }

    case 'insertCols': {
      if (effSheet !== transform.sheet) {
        return { ref, changed: false, destructive: false, sizeChanged: false, becameRefErr: false };
      }
      if (ref.kind === 'cell') {
        const nc = shiftIndexInsert(ref.c, transform.at, transform.count, MAX_COL);
        if (nc === null) return { ref: null, changed: true, destructive: true, sizeChanged: false, becameRefErr: true };
        if (nc === ref.c) return { ref, changed: false, destructive: false, sizeChanged: false, becameRefErr: false };
        return { ref: { ...ref, c: nc }, changed: true, destructive: false, sizeChanged: false, becameRefErr: false };
      }
      const res = shiftRangeInsert(ref.c1, ref.c2, transform.at, transform.count, MAX_COL);
      if (res === null) return { ref: null, changed: true, destructive: true, sizeChanged: true, becameRefErr: true };
      const changed = res.a !== ref.c1 || res.b !== ref.c2;
      const sizeChanged = (res.b - res.a) !== (ref.c2 - ref.c1);
      return {
        ref: changed ? { ...ref, c1: res.a, c2: res.b } : ref,
        changed,
        destructive: res.clipped,
        sizeChanged,
        becameRefErr: false,
      };
    }

    case 'deleteCols': {
      if (effSheet !== transform.sheet) {
        return { ref, changed: false, destructive: false, sizeChanged: false, becameRefErr: false };
      }
      if (ref.kind === 'cell') {
        const nc = shiftIndexDelete(ref.c, transform.at, transform.count);
        if (nc === null) return { ref: null, changed: true, destructive: true, sizeChanged: false, becameRefErr: true };
        if (nc === ref.c) return { ref, changed: false, destructive: false, sizeChanged: false, becameRefErr: false };
        return { ref: { ...ref, c: nc }, changed: true, destructive: false, sizeChanged: false, becameRefErr: false };
      }
      const res = shiftRangeDelete(ref.c1, ref.c2, transform.at, transform.count);
      if (res === null) return { ref: null, changed: true, destructive: true, sizeChanged: true, becameRefErr: true };
      const changed = res.a !== ref.c1 || res.b !== ref.c2;
      return {
        ref: changed ? { ...ref, c1: res.a, c2: res.b } : ref,
        changed,
        destructive: res.shrunk,
        sizeChanged: res.shrunk,
        becameRefErr: false,
      };
    }

    case 'move': {
      const { from, to } = transform;
      const dr = to.r - from.r1;
      const dc = to.c - from.c1;
      const toR2 = to.r + (from.r2 - from.r1);
      const toC2 = to.c + (from.c2 - from.c1);

      let newSheet = effSheet;
      let next = ref;

      if (ref.kind === 'cell') {
        const inFrom = effSheet === from.sheet && ref.r >= from.r1 && ref.r <= from.r2 && ref.c >= from.c1 && ref.c <= from.c2;
        if (inFrom) {
          newSheet = to.sheet;
          next = { ...ref, r: ref.r + dr, c: ref.c + dc };
        } else {
          const inTo = effSheet === to.sheet && ref.r >= to.r && ref.r <= toR2 && ref.c >= to.c && ref.c <= toC2;
          if (inTo) {
            return { ref: null, changed: true, destructive: true, sizeChanged: false, becameRefErr: true };
          }
        }
      } else {
        const inFrom = effSheet === from.sheet
          && ref.r1 >= from.r1 && ref.r2 <= from.r2
          && ref.c1 >= from.c1 && ref.c2 <= from.c2;
        if (inFrom) {
          newSheet = to.sheet;
          next = { ...ref, r1: ref.r1 + dr, c1: ref.c1 + dc, r2: ref.r2 + dr, c2: ref.c2 + dc };
        } else {
          const inTo = effSheet === to.sheet
            && ref.r1 >= to.r && ref.r2 <= toR2
            && ref.c1 >= to.c && ref.c2 <= toC2;
          if (inTo) {
            return { ref: null, changed: true, destructive: true, sizeChanged: true, becameRefErr: true };
          }
        }
      }

      let newExplicit = ref.explicitSheet;
      let newSheetField = ref.sheet;
      if (ref.explicitSheet) {
        newExplicit = true;
        newSheetField = newSheet;
      } else if (newSheet !== ownerSheetAfter) {
        newExplicit = true;
        newSheetField = newSheet;
      } else {
        newExplicit = false;
        newSheetField = null;
      }

      const finalRef = (next === ref && newExplicit === ref.explicitSheet && newSheetField === ref.sheet)
        ? ref
        : { ...next, explicitSheet: newExplicit, sheet: newSheetField };
      const changed = finalRef !== ref;
      const destructive = newExplicit !== ref.explicitSheet;
      return { ref: finalRef, changed, destructive, sizeChanged: false, becameRefErr: false };
    }

    case 'copy': {
      const { dr, dc } = transform;
      if (ref.kind === 'cell') {
        const nr = ref.rAbs ? ref.r : ref.r + dr;
        const nc = ref.cAbs ? ref.c : ref.c + dc;
        if (nr < 1 || nr > MAX_ROW || nc < 1 || nc > MAX_COL) {
          return { ref: null, changed: true, destructive: true, sizeChanged: false, becameRefErr: true };
        }
        if (nr === ref.r && nc === ref.c) {
          return { ref, changed: false, destructive: false, sizeChanged: false, becameRefErr: false };
        }
        return { ref: { ...ref, r: nr, c: nc }, changed: true, destructive: false, sizeChanged: false, becameRefErr: false };
      }
      const nr1 = ref.r1Abs ? ref.r1 : ref.r1 + dr;
      const nc1 = ref.c1Abs ? ref.c1 : ref.c1 + dc;
      const nr2 = ref.r2Abs ? ref.r2 : ref.r2 + dr;
      const nc2 = ref.c2Abs ? ref.c2 : ref.c2 + dc;
      if (nr1 < 1 || nr1 > MAX_ROW || nr2 < 1 || nr2 > MAX_ROW || nc1 < 1 || nc1 > MAX_COL || nc2 < 1 || nc2 > MAX_COL) {
        return { ref: null, changed: true, destructive: true, sizeChanged: true, becameRefErr: true };
      }
      const norm = normalizeRangeCorners(
        { r: nr1, c: nc1, rAbs: ref.r1Abs, cAbs: ref.c1Abs },
        { r: nr2, c: nc2, rAbs: ref.r2Abs, cAbs: ref.c2Abs },
      );
      const changed = norm.r1 !== ref.r1 || norm.c1 !== ref.c1 || norm.r2 !== ref.r2 || norm.c2 !== ref.c2
        || norm.r1Abs !== ref.r1Abs || norm.c1Abs !== ref.c1Abs || norm.r2Abs !== ref.r2Abs || norm.c2Abs !== ref.c2Abs;
      return {
        ref: changed ? { ...ref, ...norm } : ref,
        changed,
        destructive: false,
        sizeChanged: false,
        becameRefErr: false,
      };
    }

    case 'renameSheet': {
      if (ref.explicitSheet && ref.sheet === transform.sheet) {
        return {
          ref: { ...ref, sheet: transform.name },
          changed: true,
          destructive: false,
          sizeChanged: false,
          becameRefErr: false,
        };
      }
      return { ref, changed: false, destructive: false, sizeChanged: false, becameRefErr: false };
    }

    case 'removeSheet': {
      if (effSheet === transform.sheet) {
        return { ref: null, changed: true, destructive: true, sizeChanged: ref.kind === 'range', becameRefErr: true };
      }
      return { ref, changed: false, destructive: false, sizeChanged: false, becameRefErr: false };
    }

    default:
      return { ref, changed: false, destructive: false, sizeChanged: false, becameRefErr: false };
  }
}

/** Перестраивает все ссылки внутри AST формулы. */
export function rewriteAst(ast, ownerSheetBefore, ownerSheetAfter, transform) {
  let changed = false;
  let destructive = false;
  let sizeChanged = false;
  let becameRefErr = false;

  function walk(node) {
    switch (node.type) {
      case 'ref':
      case 'range': {
        const res = rewriteRef(node, ownerSheetBefore, ownerSheetAfter, transform);
        if (res.changed) changed = true;
        if (res.destructive) destructive = true;
        if (res.sizeChanged) sizeChanged = true;
        if (res.becameRefErr) becameRefErr = true;
        if (res.ref === null) return { type: 'error', code: '#REF!' };
        return res.ref;
      }
      case 'paren': {
        const expr = walk(node.expr);
        return expr === node.expr ? node : { type: 'paren', expr };
      }
      case 'unary': {
        const arg = walk(node.arg);
        return arg === node.arg ? node : { type: 'unary', op: node.op, arg };
      }
      case 'chain': {
        const first = walk(node.first);
        let any = first !== node.first;
        const rest = node.rest.map((item) => {
          const right = walk(item.right);
          if (right !== item.right) {
            any = true;
            return { op: item.op, right };
          }
          return item;
        });
        return any ? { type: 'chain', first, rest } : node;
      }
      case 'call': {
        let any = false;
        const args = node.args.map((arg) => {
          const next = walk(arg);
          if (next !== arg) any = true;
          return next;
        });
        return any ? { type: 'call', name: node.name, args } : node;
      }
      default:
        return node;
    }
  }

  const nextAst = walk(ast);
  return { ast: nextAst, changed, destructive, sizeChanged, becameRefErr };
}

/** Перестраивает сохранённую ссылку имени (`Лист!$A$1`, `Лист!$A$1:$B$2` или `#REF!`). */
export function rewriteNameRef(refStr, transform) {
  if (refStr === '#REF!') {
    return { refStr: '#REF!', changed: false, destructive: false, sizeChanged: false, becameRefErr: false };
  }
  const ref = parseQualifiedRef(refStr, { allowRange: true, allowDollar: true, errorCode: 'VALIDATION' });
  const res = rewriteRef(ref, ref.sheet, ref.sheet, transform);
  if (res.ref === null) {
    return { refStr: '#REF!', changed: true, destructive: true, sizeChanged: true, becameRefErr: true };
  }
  const nextStr = formatRef(res.ref, { forceDollar: true });
  return {
    refStr: nextStr,
    changed: nextStr !== refStr,
    destructive: res.destructive,
    sizeChanged: res.sizeChanged,
    becameRefErr: false,
  };
}
