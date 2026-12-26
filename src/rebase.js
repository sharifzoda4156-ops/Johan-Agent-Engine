// Операция, составленная по старой ревизии: проводим её через правки адресов,
// сделанные после, по тем же правилам, что и ссылки в формулах.
import { MAX_COL, MAX_ROW } from './coords.js';
import { BookError } from './errors.js';
import { rewrite, shiftSpan, transformRef } from './refs.js';

const conflict = () => new BookError('CONFLICT', 'место правки удалено или затёрто после указанной ревизии');

function follow(ref, change) {
  const to = transformRef(ref.sheet, ref.a, ref.b, change);
  if (!to) throw conflict();
  return { sheet: to.sheet, a: to.a, b: to.b };
}

function followSheet(name, change) {
  if (change[0] === 'rm' && change[1] === name) throw conflict();
  return change[0] === 'ren' && change[1] === name ? change[2] : name;
}

/** Строки или столбцы insert… и delete…: вставляемое место или удаляемый отрезок. */
function followLines(op, change) {
  const [kind, axis, sheet, at, count] = change;
  if ((kind !== 'ins' && kind !== 'del') || sheet !== op.sheet || axis !== (op.op.endsWith('Rows') ? 'r' : 'c')) {
    return { ...op, sheet: followSheet(op.sheet, change) };
  }
  const max = axis === 'r' ? MAX_ROW : MAX_COL;
  const removes = op.op.startsWith('delete');
  const span = shiftSpan(op.at, removes ? Math.min(op.at + op.count - 1, max) : op.at, kind, at, count, max);
  if (!span) throw conflict();
  return { ...op, at: span[0], count: removes ? span[1] - span[0] + 1 : op.count };
}

function step(op, change) {
  switch (op.op) {
    case 'set': {
      const at = follow(op.at, change);
      // Формула переписывается так, как если бы уже стояла в своей ячейке.
      const input = op.input.tree
        ? { tree: rewrite(op.input.tree, op.at.sheet, at.sheet, change).tree }
        : op.input;
      return { ...op, at, input };
    }
    case 'copy':
    case 'move': return { ...op, from: follow(op.from, change), to: follow(op.to, change) };
    case 'defineName': return { ...op, ref: follow(op.ref, change) };
    case 'insertRows':
    case 'deleteRows':
    case 'insertCols':
    case 'deleteCols': return followLines(op, change);
    case 'renameSheet':
    case 'removeSheet': return { ...op, sheet: followSheet(op.sheet, change) };
    default: return op;
  }
}

export const rebase = (op, changes) => changes.reduce(step, op);
