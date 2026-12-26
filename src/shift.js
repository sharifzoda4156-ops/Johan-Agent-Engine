// Переходная обёртка на базе AST-переписчика (будет удалена на этапе 3).
import { formatFormula, parse } from './parser.js';
import { rewriteAst } from './rewrite.js';

export function shiftRows(formula, sheet, target, at, delta) {
  const ast = parse(formula);
  const transform = delta >= 0
    ? { op: 'insertRows', sheet: target, at, count: delta }
    : { op: 'deleteRows', sheet: target, at, count: -delta };
  const res = rewriteAst(ast, sheet, sheet, transform);
  return formatFormula(res.ast);
}

export function renameInFormula(formula, from, to) {
  const ast = parse(formula);
  const res = rewriteAst(ast, from, from, { op: 'renameSheet', sheet: from, name: to });
  return formatFormula(res.ast);
}
