// Поправка формул при вставке и удалении строк и при переименовании листа.

const REF = /(?:([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)!)?([A-Z]{1,3})([0-9]+)/g;

/** Сдвигает номера строк от at на delta в ссылках на лист target. */
export function shiftRows(formula, sheet, target, at, delta) {
  return formula.replace(REF, (whole, refSheet, col, row) => {
    if ((refSheet ?? sheet) !== target) return whole;
    const n = Number(row);
    if (n < at) return whole;
    if (delta < 0 && n < at - delta) return '#REF!';
    return `${refSheet ? `${refSheet}!` : ''}${col}${n + delta}`;
  });
}

export function renameInFormula(formula, from, to) {
  return formula.replaceAll(`${from}!`, `${to}!`);
}
