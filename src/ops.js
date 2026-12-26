// Валидация, нормализация и каноническое представление операций (раздел 4).
import {
  colName,
  formatRef,
  isValidName,
  isValidSheetName,
  MAX_COL,
  MAX_ROW,
  parseColName,
  parseQualifiedRef,
} from './address.js';
import { BookError } from './errors.js';
import { formatFormula, parse } from './parser.js';
import { parseLiteralInput } from './values.js';

export const STRUCTURAL_OPS = new Set([
  'insertRows',
  'deleteRows',
  'insertCols',
  'deleteCols',
  'move',
  'addSheet',
  'renameSheet',
  'removeSheet',
]);

const ALLOWED_KEYS = {
  set: new Set(['op', 'at', 'input']),
  insertRows: new Set(['op', 'sheet', 'at', 'count']),
  deleteRows: new Set(['op', 'sheet', 'at', 'count']),
  insertCols: new Set(['op', 'sheet', 'at', 'count']),
  deleteCols: new Set(['op', 'sheet', 'at', 'count']),
  copy: new Set(['op', 'from', 'to']),
  move: new Set(['op', 'from', 'to']),
  addSheet: new Set(['op', 'name', 'index']),
  renameSheet: new Set(['op', 'sheet', 'name']),
  removeSheet: new Set(['op', 'sheet']),
  defineName: new Set(['op', 'name', 'ref']),
  removeName: new Set(['op', 'name']),
};

function checkKeys(obj, allowed) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new BookError('VALIDATION', `лишнее поле операции: ${key}`);
    }
  }
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parsePositiveInt(v, label) {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
    throw new BookError('VALIDATION', `неверное значение ${label}`);
  }
  return v;
}

/**
 * Проверяет операцию на корректность полей и возвращает внутреннюю нормализованную форму.
 * Не проверяет состояние книги (существование листа, лимит заполненных ячеек и т.п.).
 */
export function normalizeOp(raw) {
  if (!isPlainObject(raw)) {
    throw new BookError('VALIDATION', 'операция должна быть объектом');
  }
  const type = raw.op;
  const allowed = typeof type === 'string' ? ALLOWED_KEYS[type] : undefined;
  if (!allowed) {
    throw new BookError('VALIDATION', `неизвестная операция: ${type}`);
  }
  checkKeys(raw, allowed);

  switch (type) {
    case 'set': {
      if (typeof raw.at !== 'string' || typeof raw.input !== 'string') {
        throw new BookError('VALIDATION', 'set требует строковые поля at и input');
      }
      const atRef = parseQualifiedRef(raw.at, { allowRange: false, allowDollar: false });
      let input = raw.input;
      let ast = null;
      if (input.length > 0) {
        if (input[0] === '=') {
          ast = parse(input);
          input = formatFormula(ast);
        } else {
          parseLiteralInput(input);
        }
      }
      return { op: 'set', atRef, input, ast };
    }

    case 'insertRows':
    case 'deleteRows': {
      if (typeof raw.sheet !== 'string' || raw.sheet.length === 0) {
        throw new BookError('VALIDATION', `${type} требует поле sheet`);
      }
      const at = parsePositiveInt(raw.at, 'at');
      if (at > MAX_ROW) throw new BookError('VALIDATION', `строка за краем листа: ${at}`);
      const count = raw.count === undefined ? 1 : parsePositiveInt(raw.count, 'count');
      if (type === 'deleteRows' && at + count - 1 > MAX_ROW) {
        throw new BookError('VALIDATION', 'удаляемые строки выходят за край листа');
      }
      return { op: type, sheet: raw.sheet, at, count };
    }

    case 'insertCols':
    case 'deleteCols': {
      if (typeof raw.sheet !== 'string' || raw.sheet.length === 0) {
        throw new BookError('VALIDATION', `${type} требует поле sheet`);
      }
      const at = parseColName(raw.at, 'VALIDATION');
      const count = raw.count === undefined ? 1 : parsePositiveInt(raw.count, 'count');
      if (type === 'deleteCols' && at + count - 1 > MAX_COL) {
        throw new BookError('VALIDATION', 'удаляемые столбцы выходят за край листа');
      }
      return { op: type, sheet: raw.sheet, at, count };
    }

    case 'copy':
    case 'move': {
      if (typeof raw.from !== 'string' || typeof raw.to !== 'string') {
        throw new BookError('VALIDATION', `${type} требует строковые поля from и to`);
      }
      const fromRef = parseQualifiedRef(raw.from, { allowRange: true, allowDollar: false });
      const toRef = parseQualifiedRef(raw.to, { allowRange: false, allowDollar: false });
      return { op: type, fromRef, toRef };
    }

    case 'addSheet': {
      if (!isValidSheetName(raw.name)) {
        throw new BookError('VALIDATION', `неверное имя листа: ${raw.name}`);
      }
      let index;
      if (raw.index !== undefined) {
        if (typeof raw.index !== 'number' || !Number.isInteger(raw.index) || raw.index < 0) {
          throw new BookError('VALIDATION', `неверный index: ${raw.index}`);
        }
        index = raw.index;
      }
      return { op: 'addSheet', name: raw.name, index };
    }

    case 'renameSheet': {
      if (typeof raw.sheet !== 'string' || raw.sheet.length === 0) {
        throw new BookError('VALIDATION', 'renameSheet требует поле sheet');
      }
      if (!isValidSheetName(raw.name)) {
        throw new BookError('VALIDATION', `неверное имя листа: ${raw.name}`);
      }
      return { op: 'renameSheet', sheet: raw.sheet, name: raw.name };
    }

    case 'removeSheet': {
      if (typeof raw.sheet !== 'string' || raw.sheet.length === 0) {
        throw new BookError('VALIDATION', 'removeSheet требует поле sheet');
      }
      return { op: 'removeSheet', sheet: raw.sheet };
    }

    case 'defineName': {
      if (!isValidName(raw.name)) {
        throw new BookError('VALIDATION', `неверное имя диапазона: ${raw.name}`);
      }
      if (typeof raw.ref !== 'string') {
        throw new BookError('VALIDATION', 'defineName требует строковое поле ref');
      }
      const ref = parseQualifiedRef(raw.ref, { allowRange: true, allowDollar: false });
      return { op: 'defineName', name: raw.name, ref };
    }

    case 'removeName': {
      if (typeof raw.name !== 'string' || raw.name.length === 0) {
        throw new BookError('VALIDATION', 'removeName требует строковое поле name');
      }
      return { op: 'removeName', name: raw.name };
    }

    default:
      throw new BookError('VALIDATION', `неизвестная операция: ${type}`);
  }
}

/** Преобразует нормализованную операцию в публичный канонический объект для apply().ops. */
export function toPublicOp(op) {
  switch (op.op) {
    case 'set':
      return {
        op: 'set',
        at: formatRef(op.atRef, { forceNoDollar: true }),
        input: op.input,
      };
    case 'insertRows':
    case 'deleteRows':
      return { op: op.op, sheet: op.sheet, at: op.at, count: op.count };
    case 'insertCols':
    case 'deleteCols':
      return { op: op.op, sheet: op.sheet, at: colName(op.at), count: op.count };
    case 'copy':
    case 'move':
      return {
        op: op.op,
        from: formatRef(op.fromRef, { forceNoDollar: true }),
        to: formatRef(op.toRef, { forceNoDollar: true }),
      };
    case 'addSheet':
      return op.index === undefined
        ? { op: 'addSheet', name: op.name }
        : { op: 'addSheet', name: op.name, index: op.index };
    case 'renameSheet':
      return { op: 'renameSheet', sheet: op.sheet, name: op.name };
    case 'removeSheet':
      return { op: 'removeSheet', sheet: op.sheet };
    case 'defineName':
      return {
        op: 'defineName',
        name: op.name,
        ref: formatRef(op.ref, { forceNoDollar: true }),
      };
    case 'removeName':
      return { op: 'removeName', name: op.name };
    default:
      throw new Error(`неизвестная операция: ${op.op}`);
  }
}
