import {
  MAX_COL, MAX_ROW, cellName, colName, colNumber, compareCells, formatNameRef,
  formatOpAddress, formatSheetName, isRangeName, parseCell, parseOpAddress, validSheetName,
} from './address.js';
import { BookError, CellError, Fail, isError } from './errors.js';
import { evaluateFormula } from './evaluator.js';
import {
  LIMIT_UNITS, SCALE, checkLimit, formatNumber, inLimit, parseDecimal,
} from './numbers.js';
import { formatFormula, parse } from './parser.js';
import { Sheet } from './sheet.js';
import {
  rectsOverlap, transformAddrMove, transformAddrStructural, transformAstCopy,
  transformAstMove, transformAstRemove, transformAstRename, transformAstStructural,
} from './shift.js';
import { readJsonFile, writeJsonFile } from './storage.js';
import {
  compareCodePoints, compareValues, parseInput, publicValue, sameValue, toText, typeOf,
} from './values.js';

class Cell {
  constructor(input, ast, value, cycle = false) {
    this.input = input;
    this.ast = ast;
    this.value = value;
    this.formula = ast !== null;
    this.cycle = cycle;
  }
}

const ERROR_CODES = new Set(['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A', '#CYCLE!']);
const STALE_STRUCTURAL = new Set([
  'insertRows', 'deleteRows', 'insertCols', 'deleteCols', 'move', 'addSheet', 'renameSheet', 'removeSheet',
]);
const ALLOWED_FIELDS = {
  set: ['op', 'at', 'input'],
  insertRows: ['op', 'sheet', 'at', 'count'],
  deleteRows: ['op', 'sheet', 'at', 'count'],
  insertCols: ['op', 'sheet', 'at', 'count'],
  deleteCols: ['op', 'sheet', 'at', 'count'],
  copy: ['op', 'from', 'to'],
  move: ['op', 'from', 'to'],
  addSheet: ['op', 'name', 'index'],
  renameSheet: ['op', 'sheet', 'name'],
  removeSheet: ['op', 'sheet'],
  defineName: ['op', 'name', 'ref'],
  removeName: ['op', 'name'],
};

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function hasExactFields(op, allowed, required) {
  for (const k of Object.keys(op)) {
    if (!allowed.includes(k)) throw new BookError('VALIDATION', `лишнее поле ${k}`);
  }
  for (const k of required) {
    if (!(k in op)) throw new BookError('VALIDATION', `нет поля ${k}`);
  }
}

function validateSheetField(name) {
  if (typeof name !== 'string' || !validSheetName(name)) {
    throw new BookError('VALIDATION', 'негодное имя листа');
  }
  return name;
}

function validateCount(count) {
  if (count === undefined) return 1;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) {
    throw new BookError('VALIDATION', 'негодное количество');
  }
  return count;
}

function prepareOp(op) {
  if (!isPlainObject(op)) throw new BookError('VALIDATION', 'операция должна быть объектом');
  if (typeof op.op !== 'string' || !ALLOWED_FIELDS[op.op]) {
    throw new BookError('VALIDATION', 'неизвестная операция');
  }
  const kind = op.op;
  const allowed = ALLOWED_FIELDS[kind];
  switch (kind) {
    case 'set': {
      hasExactFields(op, allowed, ['op', 'at', 'input']);
      if (typeof op.input !== 'string') throw new BookError('VALIDATION', 'input должен быть строкой');
      const a = parseOpAddress(op.at);
      if (a.isRange) throw new BookError('VALIDATION', 'set принимает одну ячейку');
      let ast = null;
      let inputRaw = op.input;
      if (op.input.startsWith('=')) {
        ast = parse(op.input);
        inputRaw = formatFormula(ast);
      } else if (op.input !== '') {
        parseInput(op.input);
      }
      return {
        kind, sheet: a.sheet, row: a.from.row, col: a.from.col,
        inputRaw, ast, isFormula: ast !== null,
      };
    }
    case 'insertRows':
    case 'deleteRows': {
      hasExactFields(op, allowed, ['op', 'sheet', 'at']);
      const sheet = validateSheetField(op.sheet);
      if (typeof op.at !== 'number' || !Number.isInteger(op.at) || op.at < 1 || op.at > MAX_ROW) {
        throw new BookError('VALIDATION', 'негодный номер строки');
      }
      const count = validateCount(op.count);
      return { kind, sheet, at: op.at, count };
    }
    case 'insertCols':
    case 'deleteCols': {
      hasExactFields(op, allowed, ['op', 'sheet', 'at']);
      const sheet = validateSheetField(op.sheet);
      if (typeof op.at !== 'string' || !/^[A-Za-z]{1,2}$/.test(op.at)) {
        throw new BookError('VALIDATION', 'негодное имя столбца');
      }
      const atCol = colNumber(op.at);
      if (!(atCol >= 1 && atCol <= MAX_COL)) throw new BookError('VALIDATION', 'столбец за краем');
      const count = validateCount(op.count);
      return { kind, sheet, atCol, count };
    }
    case 'copy':
    case 'move': {
      hasExactFields(op, allowed, ['op', 'from', 'to']);
      const fromAddr = parseOpAddress(op.from);
      const toAddr = parseOpAddress(op.to);
      if (toAddr.isRange) throw new BookError('VALIDATION', 'to должно быть ячейкой');
      return {
        kind,
        fromAddr,
        toCell: { sheet: toAddr.sheet, row: toAddr.from.row, col: toAddr.from.col },
      };
    }
    case 'addSheet': {
      hasExactFields(op, allowed, ['op', 'name']);
      const name = validateSheetField(op.name);
      let index;
      if ('index' in op) {
        if (typeof op.index !== 'number' || !Number.isInteger(op.index) || op.index < 0) {
          throw new BookError('VALIDATION', 'негодный индекс листа');
        }
        index = op.index;
      }
      return { kind, name, index };
    }
    case 'renameSheet': {
      hasExactFields(op, allowed, ['op', 'sheet', 'name']);
      return { kind, sheet: validateSheetField(op.sheet), name: validateSheetField(op.name) };
    }
    case 'removeSheet': {
      hasExactFields(op, allowed, ['op', 'sheet']);
      return { kind, sheet: validateSheetField(op.sheet) };
    }
    case 'defineName': {
      hasExactFields(op, allowed, ['op', 'name', 'ref']);
      if (typeof op.name !== 'string' || !isRangeName(op.name)) {
        throw new BookError('VALIDATION', 'негодное имя диапазона');
      }
      const refAddr = parseOpAddress(op.ref);
      return { kind, name: op.name, refAddr };
    }
    case 'removeName': {
      hasExactFields(op, allowed, ['op', 'name']);
      if (typeof op.name !== 'string' || !isRangeName(op.name)) {
        throw new BookError('VALIDATION', 'негодное имя диапазона');
      }
      return { kind, name: op.name };
    }
    default:
      throw new BookError('VALIDATION', 'неизвестная операция');
  }
}

function clonePlain(v) {
  if (Array.isArray(v)) return v.map(clonePlain);
  if (isPlainObject(v)) {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = clonePlain(x);
    return o;
  }
  return v;
}

function cloneAddr(a) {
  return { ...a, from: { ...a.from }, to: { ...a.to } };
}

function clonePrepared(p) {
  const q = { ...p };
  if (p.fromAddr) q.fromAddr = cloneAddr(p.fromAddr);
  if (p.toCell) q.toCell = { ...p.toCell };
  if (p.refAddr) q.refAddr = cloneAddr(p.refAddr);
  return q;
}

function makeMoveInfo(fromAddr, toCell) {
  const r1 = fromAddr.from.row;
  const r2 = fromAddr.to.row;
  const c1 = fromAddr.from.col;
  const c2 = fromAddr.to.col;
  const dr = toCell.row - r1;
  const dc = toCell.col - c1;
  return {
    srcSheet: fromAddr.sheet,
    dstSheet: toCell.sheet,
    r1, r2, c1, c2,
    dr, dc,
    destR1: toCell.row,
    destC1: toCell.col,
    destR2: toCell.row + (r2 - r1),
    destC2: toCell.col + (c2 - c1),
  };
}

function actionInternal(action) {
  const op = action.op;
  if (op === 'insertRows' || op === 'deleteRows') {
    return { type: op, sheet: action.sheet, at: action.at, count: action.count ?? 1 };
  }
  if (op === 'insertCols' || op === 'deleteCols') {
    const at = typeof action.at === 'number' ? action.at : colNumber(action.at);
    return { type: op, sheet: action.sheet, at, count: action.count ?? 1 };
  }
  if (op === 'move') {
    const fromAddr = parseOpAddress(action.from);
    const toAddr = parseOpAddress(action.to);
    const toCell = { sheet: toAddr.sheet, row: toAddr.from.row, col: toAddr.from.col };
    return { type: 'move', move: makeMoveInfo(fromAddr, toCell), fromAddr, toCell };
  }
  if (op === 'copy') {
    const fromAddr = parseOpAddress(action.from);
    const toAddr = parseOpAddress(action.to);
    const toCell = { sheet: toAddr.sheet, row: toAddr.from.row, col: toAddr.from.col };
    return { type: 'copy', fromAddr, toCell, move: makeMoveInfo(fromAddr, toCell) };
  }
  if (op === 'set') {
    const a = parseOpAddress(action.at);
    return { type: 'set', sheet: a.sheet, row: a.from.row, col: a.from.col, at: action.at };
  }
  return { type: op, sheet: action.sheet, name: action.name, index: action.index, raw: action };
}

function transformAddrByAction(addr, action) {
  const ai = actionInternal(action);
  switch (ai.type) {
    case 'insertRows':
    case 'deleteRows':
    case 'insertCols':
    case 'deleteCols': {
      const r = transformAddrStructural(addr, ai);
      if (!r) throw new BookError('CONFLICT', 'адрес пропал');
      return r;
    }
    case 'renameSheet':
      if (addr.sheet === ai.raw.sheet) return { ...addr, sheet: ai.raw.name };
      return addr;
    case 'removeSheet':
      if (addr.sheet === ai.raw.sheet) throw new BookError('CONFLICT', 'лист удалён');
      return addr;
    case 'move': {
      const r = transformAddrMove(addr, ai.move);
      if (!r) throw new BookError('CONFLICT', 'адрес стёрт переносом');
      return r;
    }
    default:
      return addr;
  }
}

function transformPrepared(p0, action, order) {
  const p = clonePrepared(p0);
  const ai = actionInternal(action);
  const op = action.op;
  if (op === 'noop') return p;
  if (p.kind === 'addSheet') {
    if (p.index !== undefined) {
      if (order) {
        if (p.index > order.length) p.index = order.length;
        if (op === 'addSheet') {
          let ins = action.index;
          if (typeof ins !== 'number' || ins > order.length) ins = order.length;
          if (p.index >= ins) p.index += 1;
        } else if (op === 'removeSheet') {
          const idx = order.indexOf(action.sheet);
          if (idx !== -1 && idx < p.index) p.index -= 1;
        }
      } else if (op === 'addSheet' && action.index !== undefined) {
        if (p.index >= action.index) p.index += 1;
      }
    }
    return p;
  }
  if (p.kind === 'renameSheet' || p.kind === 'removeSheet') {
    if (op === 'renameSheet') {
      if (p.sheet === action.sheet) p.sheet = action.name;
    } else if (op === 'removeSheet') {
      if (p.sheet === action.sheet) throw new BookError('CONFLICT', 'лист удалён');
    }
    return p;
  }
  if (p.kind === 'defineName') {
    p.refAddr = transformAddrByAction(p.refAddr, action);
    return p;
  }
  if (p.kind === 'copy' || p.kind === 'move') {
    p.fromAddr = transformAddrByAction(p.fromAddr, action);
    const cellAddr = {
      sheet: p.toCell.sheet,
      from: { row: p.toCell.row, col: p.toCell.col },
      to: { row: p.toCell.row, col: p.toCell.col },
      isRange: false,
    };
    const nc = transformAddrByAction(cellAddr, action);
    p.toCell = { sheet: nc.sheet, row: nc.from.row, col: nc.from.col };
    return p;
  }
  if (p.kind === 'insertRows' || p.kind === 'deleteRows' || p.kind === 'insertCols' || p.kind === 'deleteCols') {
    if (op === 'renameSheet') {
      if (p.sheet === action.sheet) p.sheet = action.name;
    } else if (op === 'removeSheet') {
      if (p.sheet === action.sheet) throw new BookError('CONFLICT', 'лист удалён');
    } else if (op === 'insertRows' || op === 'deleteRows' || op === 'insertCols' || op === 'deleteCols') {
      const rows = p.kind === 'insertRows' || p.kind === 'deleteRows';
      const actRows = op === 'insertRows' || op === 'deleteRows';
      if (rows !== actRows || p.sheet !== action.sheet) return p;
      const at = actRows ? action.at : colNumber(action.at);
      const count = action.count ?? 1;
      const max = rows ? MAX_ROW : MAX_COL;
      const isInsertPending = p.kind === 'insertRows' || p.kind === 'insertCols';
      const position = rows ? p.at : p.atCol;
      if (isInsertPending) {
        if (op.startsWith('insert')) {
          if (position >= at) {
            if (rows) p.at = position + count;
            else p.atCol = position + count;
            if (position + count > max) throw new BookError('CONFLICT', 'место вставки за краем');
          }
        } else {
          const end = at + count - 1;
          if (position >= at && position <= end) throw new BookError('CONFLICT', 'место вставки удалено');
          if (position > end) {
            if (rows) p.at = position - count;
            else p.atCol = position - count;
          }
        }
      } else {
        let r1 = position;
        let r2 = position + p.count - 1;
        if (op.startsWith('insert')) {
          if (at <= r1) { r1 += count; r2 += count; }
          else if (at <= r2) { r2 += count; }
          if (r1 > max) throw new BookError('CONFLICT', 'удаляемые строки ушли за край');
          if (r2 > max) r2 = max;
        } else {
          const end = at + count - 1;
          if (at <= r1 && r2 <= end) throw new BookError('CONFLICT', 'удаляемые строки удалены');
          let a = r1;
          let b = r2;
          if (a >= at && a <= end) a = at;
          else if (a > end) a -= count;
          if (b >= at && b <= end) b = at - 1;
          else if (b > end) b -= count;
          if (a > b) throw new BookError('CONFLICT', 'удаляемые строки удалены');
          r1 = a; r2 = b;
        }
        if (rows) { p.at = r1; p.count = r2 - r1 + 1; }
        else { p.atCol = r1; p.count = r2 - r1 + 1; }
      }
    }
    return p;
  }
  if (p.kind === 'set') {
    const oldSheet = p.sheet;
    const addr = {
      sheet: p.sheet,
      from: { row: p.row, col: p.col },
      to: { row: p.row, col: p.col },
      isRange: false,
    };
    if (op === 'insertRows' || op === 'deleteRows' || op === 'insertCols' || op === 'deleteCols') {
      const r = transformAddrStructural(addr, ai);
      if (!r) throw new BookError('CONFLICT', 'ячейка пропала');
      p.sheet = r.sheet; p.row = r.from.row; p.col = r.from.col;
      if (p.ast) p.ast = transformAstStructural(p.ast, oldSheet, ai).ast;
    } else if (op === 'renameSheet') {
      if (p.sheet === action.sheet) p.sheet = action.name;
      if (p.ast) p.ast = transformAstRename(p.ast, action.sheet, action.name);
    } else if (op === 'removeSheet') {
      if (p.sheet === action.sheet) throw new BookError('CONFLICT', 'лист удалён');
      if (p.ast) p.ast = transformAstRemove(p.ast, action.sheet).ast;
    } else if (op === 'move') {
      const move = ai.move;
      const inA = p.sheet === move.srcSheet
        && p.row >= move.r1 && p.row <= move.r2 && p.col >= move.c1 && p.col <= move.c2;
      const r = transformAddrMove(addr, move);
      if (!r) throw new BookError('CONFLICT', 'ячейка стёрта переносом');
      if (p.ast) p.ast = transformAstMove(p.ast, oldSheet, inA, move).ast;
      p.sheet = r.sheet; p.row = r.from.row; p.col = r.from.col;
    }
    if (p.ast) p.inputRaw = formatFormula(p.ast);
    return p;
  }
  return p;
}

function inverseActions(ops) {
  const out = [];
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i];
    switch (op.op) {
      case 'insertRows':
      case 'deleteRows':
      case 'insertCols':
      case 'deleteCols':
        out.push({
          op: op.op === 'insertRows' ? 'deleteRows'
            : op.op === 'deleteRows' ? 'insertRows'
              : op.op === 'insertCols' ? 'deleteCols' : 'insertCols',
          sheet: op.sheet,
          at: op.at,
          count: op.count,
        });
        break;
      case 'move': {
        const fromAddr = parseOpAddress(op.from);
        const toAddr = parseOpAddress(op.to);
        const h = fromAddr.to.row - fromAddr.from.row;
        const w = fromAddr.to.col - fromAddr.from.col;
        const destFrom = {
          sheet: toAddr.sheet,
          from: { row: toAddr.from.row, col: toAddr.from.col },
          to: { row: toAddr.from.row + h, col: toAddr.from.col + w },
          isRange: h > 0 || w > 0,
        };
        out.push({
          op: 'move',
          from: formatOpAddress(destFrom.sheet, destFrom.from, destFrom.to, destFrom.isRange),
          to: formatOpAddress(fromAddr.sheet, fromAddr.from),
        });
        break;
      }
      case 'renameSheet':
        out.push({ op: 'renameSheet', sheet: op.name, name: op.sheet });
        break;
      case 'addSheet':
        out.push({ op: 'removeSheet', sheet: op.name });
        break;
      case 'set':
        out.push({ op: 'set', at: op.at });
        break;
      case 'copy':
        out.push({ op: 'copy', from: op.from, to: op.to });
        break;
      default:
        out.push({ op: 'noop' });
    }
  }
  return out;
}

function encodeTextInput(text) {
  if (text === '' || text[0] === '=' || text[0] === "'") return `'${text}`;
  try {
    const parsed = parseInput(text);
    if (typeof parsed === 'string' && parsed === text) return text;
  } catch {
    // число вне предела всё равно останется текстом
  }
  return `'${text}`;
}

function expandNumberString(num) {
  const s = String(num);
  if (!/[eE]/.test(s)) return s;
  let sign = '';
  let body = s;
  if (body[0] === '-') { sign = '-'; body = body.slice(1); }
  else if (body[0] === '+') body = body.slice(1);
  const [mant, expText] = body.toLowerCase().split('e');
  const exp = Number(expText);
  const [intPart, fracPart = ''] = mant.split('.');
  const digits = intPart + fracPart;
  const point = intPart.length + exp;
  if (point <= 0) return `${sign}0.${'0'.repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${'0'.repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

function parseCellRefWithDollar(text) {
  const m = /^\$?([A-Za-z]{1,3})\$?([1-9][0-9]*)$/.exec(text);
  if (!m) throw new BookError('BAD_FILE', 'неверный адрес');
  const col = colNumber(m[1]);
  const row = Number(m[2]);
  if (!(row >= 1 && row <= MAX_ROW) || !(col >= 1 && col <= MAX_COL)) {
    throw new BookError('BAD_FILE', 'адрес за краем');
  }
  return { row, col };
}

function parseNameRefString(s) {
  if (typeof s !== 'string') throw new BookError('BAD_FILE', 'неверная ссылка имени');
  if (s === '#REF!') return { refError: true };
  let sheet;
  let rest;
  if (s[0] === "'") {
    let i = 1;
    let name = '';
    let closed = false;
    while (i < s.length) {
      if (s[i] === "'") {
        if (s[i + 1] === "'") { name += "'"; i += 2; continue; }
        closed = true; i++; break;
      }
      name += s[i]; i++;
    }
    if (!closed || s[i] !== '!') throw new BookError('BAD_FILE', 'неверная ссылка имени');
    sheet = name;
    rest = s.slice(i + 1);
  } else {
    const i = s.indexOf('!');
    if (i < 1) throw new BookError('BAD_FILE', 'неверная ссылка имени');
    sheet = s.slice(0, i);
    rest = s.slice(i + 1);
  }
  if (!validSheetName(sheet)) throw new BookError('BAD_FILE', 'неверное имя листа');
  const parts = rest.split(':');
  if (parts.length > 2) throw new BookError('BAD_FILE', 'неверный диапазон');
  const a = parseCellRefWithDollar(parts[0]);
  if (parts.length === 1) return { sheet, from: a, to: a, isRange: false };
  const b = parseCellRefWithDollar(parts[1]);
  return {
    sheet,
    from: { row: Math.min(a.row, b.row), col: Math.min(a.col, b.col) },
    to: { row: Math.max(a.row, b.row), col: Math.max(a.col, b.col) },
    isRange: true,
  };
}

function parseV1NameRef(s) {
  if (typeof s !== 'string') throw new BookError('BAD_FILE', 'неверная ссылка имени');
  if (s === '#REF!') return { refError: true };
  const i = s.lastIndexOf('!');
  if (i < 1) throw new BookError('BAD_FILE', 'неверная ссылка имени');
  let sheet = s.slice(0, i);
  if (sheet.length >= 2 && sheet[0] === "'" && sheet[sheet.length - 1] === "'") {
    sheet = sheet.slice(1, -1).replaceAll("''", "'");
  }
  if (!validSheetName(sheet)) throw new BookError('BAD_FILE', 'неверное имя листа');
  const rest = s.slice(i + 1);
  const parts = rest.split(':');
  if (parts.length > 2 || parts.some((part) => !part)) {
    throw new BookError('BAD_FILE', 'неверный диапазон');
  }
  const a = parseCellRefWithDollar(parts[0]);
  if (parts.length === 1) return { sheet, from: a, to: a, isRange: false };
  const b = parseCellRefWithDollar(parts[1]);
  return {
    sheet,
    from: { row: Math.min(a.row, b.row), col: Math.min(a.col, b.col) },
    to: { row: Math.max(a.row, b.row), col: Math.max(a.col, b.col) },
    isRange: true,
  };
}

function sameDef(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  if (!!a.refError !== !!b.refError) return false;
  if (a.refError) return true;
  return a.sheet === b.sheet && a.isRange === b.isRange
    && a.from.row === b.from.row && a.from.col === b.from.col
    && a.to.row === b.to.row && a.to.col === b.to.col;
}

function analyzeAst(book, ast, formulaSheet) {
  const cells = [];
  const ranges = [];
  const usedNames = new Set();
  const referencedSheets = new Set();
  const explicitSheets = new Set();
  const walk = (node) => {
    switch (node.type) {
      case 'ref': {
        if (node.sheet !== null) {
          referencedSheets.add(node.sheet);
          explicitSheets.add(node.sheet);
        }
        cells.push({ sheet: node.sheet ?? formulaSheet, row: node.row, col: node.col });
        break;
      }
      case 'range': {
        if (node.sheet !== null) {
          referencedSheets.add(node.sheet);
          explicitSheets.add(node.sheet);
        }
        ranges.push({
          sheet: node.sheet ?? formulaSheet,
          r1: node.from.row, c1: node.from.col, r2: node.to.row, c2: node.to.col,
        });
        break;
      }
      case 'name': {
        usedNames.add(node.name);
        const def = book.nameMap.get(node.name);
        if (def && !def.refError) {
          referencedSheets.add(def.sheet);
          if (def.isRange) {
            ranges.push({
              sheet: def.sheet, r1: def.from.row, c1: def.from.col, r2: def.to.row, c2: def.to.col,
            });
          } else {
            cells.push({ sheet: def.sheet, row: def.from.row, col: def.from.col });
          }
        }
        break;
      }
      case 'group': walk(node.inner); break;
      case 'unary': walk(node.arg); break;
      case 'chain': for (const a of node.args) walk(a); break;
      case 'call': for (const a of node.args) walk(a); break;
      default: break;
    }
  };
  walk(ast);
  return {
    cells, ranges, usedNames, referencedSheets, explicitSheets,
  };
}

function astUsesExplicitSheet(ast, sheetName) {
  let found = false;
  const walk = (node) => {
    if (found) return;
    switch (node.type) {
      case 'ref':
      case 'range':
        if (node.sheet === sheetName) found = true;
        break;
      case 'group': walk(node.inner); break;
      case 'unary': walk(node.arg); break;
      case 'chain': for (const a of node.args) { walk(a); if (found) break; } break;
      case 'call': for (const a of node.args) { walk(a); if (found) break; } break;
      default: break;
    }
  };
  walk(ast);
  return found;
}

function makeCanonicalOp(p) {
  switch (p.kind) {
    case 'set':
      return {
        op: 'set',
        at: formatOpAddress(p.sheet, { row: p.row, col: p.col }),
        input: p.isFormula ? formatFormula(p.ast) : p.inputRaw,
      };
    case 'insertRows':
    case 'deleteRows':
      return { op: p.kind, sheet: p.sheet, at: p.at, count: p.count };
    case 'insertCols':
    case 'deleteCols':
      return { op: p.kind, sheet: p.sheet, at: colName(p.atCol), count: p.count };
    case 'copy':
    case 'move':
      return {
        op: p.kind,
        from: formatOpAddress(p.fromAddr.sheet, p.fromAddr.from, p.fromAddr.to, p.fromAddr.isRange),
        to: formatOpAddress(p.toCell.sheet, { row: p.toCell.row, col: p.toCell.col }),
      };
    case 'addSheet': {
      const out = { op: 'addSheet', name: p.name };
      if (p.outIndex !== undefined) out.index = p.outIndex;
      return out;
    }
    case 'renameSheet':
      return { op: 'renameSheet', sheet: p.sheet, name: p.name };
    case 'removeSheet':
      return { op: 'removeSheet', sheet: p.sheet };
    case 'defineName':
      return {
        op: 'defineName',
        name: p.name,
        ref: formatOpAddress(p.refAddr.sheet, p.refAddr.from, p.refAddr.to, p.refAddr.isRange),
      };
    case 'removeName':
      return { op: 'removeName', name: p.name };
    default:
      throw new BookError('VALIDATION', 'неизвестная операция');
  }
}

function transformRectByAction(rect, action) {
  const op = action.op;
  if (op === 'renameSheet') {
    return rect.sheet === action.sheet ? { ...rect, sheet: action.name } : rect;
  }
  if (op === 'removeSheet') {
    return rect.sheet === action.sheet ? null : rect;
  }
  if (op === 'insertRows' || op === 'deleteRows' || op === 'insertCols' || op === 'deleteCols') {
    const ai = actionInternal(action);
    const addr = {
      sheet: rect.sheet,
      from: { row: rect.r1, col: rect.c1 },
      to: { row: rect.r2, col: rect.c2 },
      isRange: true,
    };
    const r = transformAddrStructural(addr, ai);
    if (!r) return null;
    return {
      sheet: r.sheet, r1: r.from.row, c1: r.from.col, r2: r.to.row, c2: r.to.col,
    };
  }
  if (op === 'move') {
    const ai = actionInternal(action);
    const addr = {
      sheet: rect.sheet,
      from: { row: rect.r1, col: rect.c1 },
      to: { row: rect.r2, col: rect.c2 },
      isRange: true,
    };
    const r = transformAddrMove(addr, ai.move);
    if (!r) return null;
    return {
      sheet: r.sheet, r1: r.from.row, c1: r.from.col, r2: r.to.row, c2: r.to.col,
    };
  }
  return rect;
}

export class Book {
  constructor({ onEvaluate } = {}) {
    this.onEvaluate = typeof onEvaluate === 'function' ? onEvaluate : null;
    const first = new Sheet('Sheet1');
    this.sheetsArr = [first];
    this.sheetMap = new Map([['Sheet1', first]]);
    this.nameMap = new Map();
    this.rev = 0;
    this.undoStack = [];
    this.redoStack = [];
    this.history = [{ actions: [], order: ['Sheet1'] }];
    this.preserveHistory = false;
    this.historyPresent = false;
    this.loadedHistoryRaw = undefined;
  }

  static #orderAfter(order, action) {
    if (!order) return;
    if (action.op === 'addSheet') {
      let idx = action.index;
      if (typeof idx !== 'number' || idx > order.length) idx = order.length;
      order.splice(idx, 0, action.name);
    } else if (action.op === 'removeSheet') {
      const idx = order.indexOf(action.sheet);
      if (idx !== -1) order.splice(idx, 1);
    } else if (action.op === 'renameSheet') {
      const idx = order.indexOf(action.sheet);
      if (idx !== -1) order[idx] = action.name;
    }
  }

  sheets() {
    return this.sheetsArr.map((s) => s.name);
  }

  names() {
    return [...this.nameMap.entries()]
      .sort((a, b) => compareCodePoints(a[0], b[0]))
      .map(([name, def]) => ({
        name,
        ref: def.refError ? '#REF!' : formatNameRef(def.sheet, def.from, def.to, def.isRange),
      }));
  }

  get(at) {
    const { sheet, row, col } = this.#parseReadAddress(at);
    const cell = sheet.cells.get(cellName({ row, col }));
    if (!cell) return { input: '', type: 'empty', value: null };
    return {
      input: cell.input,
      type: typeOf(cell.value),
      value: publicValue(cell.value),
    };
  }

  display(at) {
    const { sheet, row, col } = this.#parseReadAddress(at);
    const cell = sheet.cells.get(cellName({ row, col }));
    if (!cell) return '';
    const v = cell.value;
    if (typeOf(v) === 'bool') return v ? 'TRUE' : 'FALSE';
    return toText(v);
  }

  cells(sheetName) {
    const sheet = this.#needSheet(sheetName);
    const keys = [...sheet.cells.keys()].sort(compareCells);
    const out = [];
    for (const addr of keys) {
      const cell = sheet.cells.get(addr);
      if (cell.value === null && cell.input === '') continue;
      out.push({
        at: addr,
        input: cell.input,
        type: typeOf(cell.value),
        value: publicValue(cell.value),
        text: toText(cell.value),
      });
    }
    return out;
  }

  #parseReadAddress(at) {
    const a = parseOpAddress(at);
    if (a.isRange) throw new BookError('VALIDATION', 'нужна одна ячейка');
    const sheet = this.#needSheet(a.sheet);
    return { sheet, row: a.from.row, col: a.from.col };
  }

  #needSheet(name) {
    let sheet = this.sheetMap.get(name);
    if (!sheet && name.length >= 2 && name[0] === "'" && name[name.length - 1] === "'") {
      sheet = this.sheetMap.get(name.slice(1, -1).replaceAll("''", "'"));
    }
    if (!sheet) throw new BookError('NO_SHEET', `нет листа ${name}`);
    return sheet;
  }

  apply(opOrOps, options) {
    const rawOps = Array.isArray(opOrOps) ? opOrOps : [opOrOps];
    if (rawOps.length === 0) throw new BookError('VALIDATION', 'пустая пачка');
    let base = this.rev;
    if (options !== undefined) {
      if (!isPlainObject(options)) throw new BookError('BAD_BASE', 'негодный base');
      if ('base' in options) {
        const b = options.base;
        if (typeof b !== 'number' || !Number.isInteger(b) || b < 0 || b > this.rev) {
          throw new BookError('BAD_BASE', 'негодный base');
        }
        base = b;
      }
    }
    let prepared = rawOps.map(prepareOp);
    if (base < this.rev) {
      if (prepared.length > 1 && prepared.some((p) => STALE_STRUCTURAL.has(p.kind))) {
        throw new BookError('STALE_BASE', 'устаревшая пачка со структурными операциями');
      }
      for (let r = base + 1; r <= this.rev; r++) {
        const entry = this.history[r];
        const prevOrder = this.history[r - 1]?.order;
        let order = Array.isArray(prevOrder) ? [...prevOrder] : null;
        const actions = entry?.actions ?? [];
        for (const action of actions) {
          prepared = prepared.map((p) => transformPrepared(p, action, order));
          if (order) Book.#orderAfter(order, action);
        }
        if (Array.isArray(entry?.order)) order = [...entry.order];
      }
    }
    const before = this.#snapshot();
    const ctx = this.#newCtx();
    const applied = [];
    try {
      for (const p of prepared) {
        applied.push(this.#applyPrepared(p, ctx));
      }
      this.#recalculate(ctx);
    } catch (e) {
      this.#restore(before);
      throw e;
    }
    this.rev += 1;
    const after = this.#snapshot();
    const stored = applied.map(clonePlain);
    const record = { rev: this.rev, before, after };
    this.undoStack.push(record);
    this.redoStack = [];
    this.preserveHistory = false;
    this.history[this.rev] = { actions: stored, order: this.sheetsArr.map((s) => s.name) };
    return { rev: this.rev, ops: applied.map(clonePlain) };
  }

  #recordOps(record) {
    if (record.ops) return record.ops;
    const entry = this.history[record.rev];
    return entry && Array.isArray(entry.actions) ? entry.actions : [];
  }

  undo() {
    if (!this.undoStack.length) throw new BookError('NOTHING_TO_UNDO', 'нечего отменять');
    const record = this.undoStack.pop();
    const actions = inverseActions(this.#recordOps(record));
    this.#restoreWithRecalc(record.before, actions);
    this.rev += 1;
    this.preserveHistory = false;
    this.history[this.rev] = { actions, order: this.sheetsArr.map((s) => s.name) };
    this.redoStack.push(record);
    return { rev: this.rev };
  }

  redo() {
    if (!this.redoStack.length) throw new BookError('NOTHING_TO_REDO', 'нечего повторять');
    const record = this.redoStack.pop();
    const actions = this.#recordOps(record).map((op) => clonePlain(op));
    this.#restoreWithRecalc(record.after, actions);
    this.rev += 1;
    this.preserveHistory = false;
    this.history[this.rev] = { actions, order: this.sheetsArr.map((s) => s.name) };
    this.undoStack.push(record);
    return { rev: this.rev };
  }

  #newCtx() {
    const baselines = new Map();
    for (const s of this.sheetsArr) {
      for (const cell of s.cells.values()) baselines.set(cell, cell.value);
    }
    return {
      baselines,
      baselineNames: new Map(this.nameMap),
      dirtyCells: new Set(),
      removed: [],
      touchedRects: [],
      changedNames: new Set(),
      addedSheets: new Set(),
      oldCycleCells: null,
    };
  }

  #applyPrepared(p, ctx) {
    switch (p.kind) {
      case 'set': return this.#opSet(p, ctx);
      case 'insertRows': return this.#opInsertDelete(p, ctx, 'insertRows');
      case 'deleteRows': return this.#opInsertDelete(p, ctx, 'deleteRows');
      case 'insertCols': return this.#opInsertDelete(p, ctx, 'insertCols');
      case 'deleteCols': return this.#opInsertDelete(p, ctx, 'deleteCols');
      case 'copy': return this.#opCopy(p, ctx);
      case 'move': return this.#opMove(p, ctx);
      case 'addSheet': return this.#opAddSheet(p, ctx);
      case 'renameSheet': return this.#opRenameSheet(p, ctx);
      case 'removeSheet': return this.#opRemoveSheet(p, ctx);
      case 'defineName': return this.#opDefineName(p, ctx);
      case 'removeName': return this.#opRemoveName(p, ctx);
      default:
        throw new BookError('VALIDATION', 'неизвестная операция');
    }
  }

  #opSet(p, ctx) {
    const sheet = this.#needSheet(p.sheet);
    p.sheet = sheet.name;
    const addr = cellName({ row: p.row, col: p.col });
    const old = sheet.cells.get(addr);
    if (!p.isFormula && p.inputRaw === '') {
      if (old) {
        ctx.removed.push({ sheet: p.sheet, row: p.row, col: p.col, oldValue: old.value });
        sheet.delete(addr);
      }
      return makeCanonicalOp(p);
    }
    if (p.isFormula) {
      const canonical = formatFormula(p.ast);
      const sameFormula = old && old.formula && old.input === canonical;
      const cell = new Cell(canonical, p.ast, old && old.formula ? old.value : 0n, false);
      const baseline = old
        ? (ctx.baselines.has(old) ? ctx.baselines.get(old) : old.value)
        : null;
      ctx.baselines.set(cell, baseline);
      sheet.set(addr, cell);
      if (!sameFormula || (old && ctx.dirtyCells.has(old))) ctx.dirtyCells.add(cell);
    } else {
      const value = parseInput(p.inputRaw);
      const cell = new Cell(p.inputRaw, null, value, false);
      const baseline = old
        ? (ctx.baselines.has(old) ? ctx.baselines.get(old) : old.value)
        : null;
      ctx.baselines.set(cell, baseline);
      sheet.set(addr, cell);
    }
    return makeCanonicalOp(p);
  }

  #opInsertDelete(p, ctx, kind) {
    const sheetObj = this.#needSheet(p.sheet);
    const rows = kind === 'insertRows' || kind === 'deleteRows';
    const insert = kind === 'insertRows' || kind === 'insertCols';
    const at = rows ? p.at : p.atCol;
    const count = p.count;
    const max = rows ? MAX_ROW : MAX_COL;
    const action = { type: kind, sheet: p.sheet, at, count };
    if (insert) {
      for (const addr of sheetObj.cells.keys()) {
        const { row, col } = parseCell(addr);
        const coord = rows ? row : col;
        if (coord >= at && coord + count > max) {
          throw new BookError('LIMIT', 'ячейки уходят за край листа');
        }
      }
    }
    for (const sh of this.sheetsArr) {
      const entries = [...sh.cells.entries()];
      for (const [addr, cell] of entries) {
        if (!cell.formula) continue;
        const r = transformAstStructural(cell.ast, sh.name, action);
        if (r.ast !== cell.ast || r.dirty) {
          const input = formatFormula(r.ast);
          const nc = new Cell(input, r.ast, cell.value, cell.cycle);
          const baseline = ctx.baselines.has(cell) ? ctx.baselines.get(cell) : cell.value;
          ctx.baselines.set(nc, baseline);
          sh.set(addr, nc);
          if (r.dirty || ctx.dirtyCells.has(cell)) ctx.dirtyCells.add(nc);
        }
      }
    }
    for (const [name, def] of [...this.nameMap.entries()]) {
      if (def.refError) continue;
      const addr = {
        sheet: def.sheet, from: def.from, to: def.to, isRange: def.isRange,
      };
      const r = transformAddrStructural(addr, action);
      const newDef = !r ? { refError: true } : {
        sheet: r.sheet, from: r.from, to: r.to, isRange: r.isRange,
      };
      if (!sameDef(def, newDef)) {
        this.nameMap.set(name, newDef);
        if (newDef.refError || def.refError
          || (def.isRange && (def.to.row - def.from.row !== newDef.to.row - newDef.from.row
            || def.to.col - def.from.col !== newDef.to.col - newDef.from.col))) {
          ctx.changedNames.add(name);
        }
      }
    }
    const newMap = new Map();
    const end = at + count - 1;
    for (const [addr, cell] of sheetObj.cells) {
      const { row, col } = parseCell(addr);
      let nr = row;
      let nc = col;
      if (rows) {
        if (insert) {
          if (row >= at) nr = row + count;
        } else {
          if (row >= at && row <= end) continue;
          if (row > end) nr = row - count;
        }
      } else if (insert) {
        if (col >= at) nc = col + count;
      } else {
        if (col >= at && col <= end) continue;
        if (col > end) nc = col - count;
      }
      newMap.set(cellName({ row: nr, col: nc }), cell);
    }
    sheetObj.cells = newMap;
    sheetObj.version++;
    sheetObj.sorted = null;
    ctx.touchedRects = ctx.touchedRects
      .map((r) => transformRectByAction(r, makeCanonicalOp(p)))
      .filter(Boolean);
    return makeCanonicalOp(p);
  }

  #opCopy(p, ctx) {
    const srcSheet = this.#needSheet(p.fromAddr.sheet);
    const dstSheet = this.#needSheet(p.toCell.sheet);
    const r1 = p.fromAddr.from.row;
    const r2 = p.fromAddr.to.row;
    const c1 = p.fromAddr.from.col;
    const c2 = p.fromAddr.to.col;
    const h = r2 - r1 + 1;
    const w = c2 - c1 + 1;
    const destR1 = p.toCell.row;
    const destC1 = p.toCell.col;
    const destR2 = destR1 + h - 1;
    const destC2 = destC1 + w - 1;
    if (destR2 > MAX_ROW || destC2 > MAX_COL) throw new BookError('LIMIT', 'прямоугольник copy за краем');
    const dRow = destR1 - r1;
    const dCol = destC1 - c1;
    const sourceEntries = srcSheet.queryRect(r1, c1, r2, c2);
    const sourceMap = new Map();
    for (const e of sourceEntries) {
      sourceMap.set(`${e.row - r1},${e.col - c1}`, e.cell);
    }
    const destEntries = dstSheet.queryRect(destR1, destC1, destR2, destC2);
    for (const e of destEntries) {
      const rel = `${e.row - destR1},${e.col - destC1}`;
      if (!sourceMap.has(rel)) {
        ctx.removed.push({
          sheet: p.toCell.sheet, row: e.row, col: e.col, oldValue: e.cell.value,
        });
        dstSheet.delete(e.addr);
      }
    }
    for (const e of sourceEntries) {
      const tr = destR1 + (e.row - r1);
      const tc = destC1 + (e.col - c1);
      const taddr = cellName({ row: tr, col: tc });
      const srcCell = e.cell;
      let newCell;
      if (srcCell.formula) {
        const ast = transformAstCopy(srcCell.ast, dRow, dCol);
        newCell = new Cell(formatFormula(ast), ast, 0n, false);
      } else {
        newCell = new Cell(srcCell.input, null, srcCell.value, false);
      }
      const old = dstSheet.cells.get(taddr);
      const baseline = old
        ? (ctx.baselines.has(old) ? ctx.baselines.get(old) : old.value)
        : null;
      ctx.baselines.set(newCell, baseline);
      dstSheet.set(taddr, newCell);
      if (newCell.formula) ctx.dirtyCells.add(newCell);
    }
    const action = makeCanonicalOp(p);
    ctx.touchedRects = ctx.touchedRects.map((r) => transformRectByAction(r, action)).filter(Boolean);
    ctx.touchedRects.push({
      sheet: p.toCell.sheet, r1: destR1, c1: destC1, r2: destR2, c2: destC2,
    });
    return action;
  }

  #opMove(p, ctx) {
    const srcSheet = this.#needSheet(p.fromAddr.sheet);
    const dstSheet = this.#needSheet(p.toCell.sheet);
    const move = makeMoveInfo(p.fromAddr, p.toCell);
    if (move.destR2 > MAX_ROW || move.destC2 > MAX_COL) {
      throw new BookError('LIMIT', 'прямоугольник move за краем');
    }
    for (const sh of this.sheetsArr) {
      const entries = [...sh.cells.entries()];
      for (const [addr, cell] of entries) {
        if (!cell.formula) continue;
        const { row, col } = parseCell(addr);
        const moved = sh.name === move.srcSheet
          && row >= move.r1 && row <= move.r2 && col >= move.c1 && col <= move.c2;
        const r = transformAstMove(cell.ast, sh.name, moved, move);
        if (r.ast !== cell.ast || r.dirty || moved) {
          const input = formatFormula(r.ast);
          const baseline = ctx.baselines.has(cell) ? ctx.baselines.get(cell) : cell.value;
          const nc = new Cell(input, r.ast, cell.value, moved ? false : cell.cycle);
          ctx.baselines.set(nc, baseline);
          sh.set(addr, nc);
          if (r.dirty || moved || ctx.dirtyCells.has(cell)) ctx.dirtyCells.add(nc);
        }
      }
    }
    for (const [name, def] of [...this.nameMap.entries()]) {
      if (def.refError) continue;
      const addr = {
        sheet: def.sheet, from: def.from, to: def.to, isRange: def.isRange,
      };
      const r = transformAddrMove(addr, move);
      const newDef = r ? {
        sheet: r.sheet, from: r.from, to: r.to, isRange: r.isRange,
      } : { refError: true };
      if (!sameDef(def, newDef)) {
        this.nameMap.set(name, newDef);
        if (newDef.refError || def.refError) ctx.changedNames.add(name);
      }
    }
    // формулы уже преобразованы; теперь переносим ячейки (уже новые Cell)
    const sourceEntries = srcSheet.queryRect(move.r1, move.c1, move.r2, move.c2).map((e) => ({ ...e }));
    const destEntries = dstSheet.queryRect(move.destR1, move.destC1, move.destR2, move.destC2).map((e) => ({ ...e }));
    for (const e of sourceEntries) srcSheet.delete(e.addr);
    for (const e of destEntries) dstSheet.delete(e.addr);
    for (const e of sourceEntries) {
      const tr = move.destR1 + (e.row - move.r1);
      const tc = move.destC1 + (e.col - move.c1);
      dstSheet.set(cellName({ row: tr, col: tc }), e.cell);
    }
    const action = makeCanonicalOp(p);
    ctx.touchedRects = ctx.touchedRects.map((r) => transformRectByAction(r, action)).filter(Boolean);
    ctx.touchedRects.push({
      sheet: move.srcSheet, r1: move.r1, c1: move.c1, r2: move.r2, c2: move.c2,
    });
    ctx.touchedRects.push({
      sheet: move.dstSheet, r1: move.destR1, c1: move.destC1, r2: move.destR2, c2: move.destC2,
    });
    return action;
  }

  #opAddSheet(p, ctx) {
    if (this.sheetMap.has(p.name)) throw new BookError('SHEET_EXISTS', 'лист уже есть');
    let index = p.index;
    if (index === undefined || index > this.sheetsArr.length) index = this.sheetsArr.length;
    const sh = new Sheet(p.name);
    this.sheetsArr.splice(index, 0, sh);
    this.sheetMap.set(p.name, sh);
    p.outIndex = index;
    ctx.addedSheets.add(p.name);
    return makeCanonicalOp(p);
  }

  #opRenameSheet(p, ctx) {
    const sh = this.#needSheet(p.sheet);
    if (this.sheetMap.has(p.name)) throw new BookError('SHEET_EXISTS', 'лист уже есть');
    const old = sh.name;
    sh.name = p.name;
    this.sheetMap.delete(old);
    this.sheetMap.set(p.name, sh);
    for (const s of this.sheetsArr) {
      for (const [addr, cell] of [...s.cells.entries()]) {
        if (!cell.formula) continue;
        const appeared = astUsesExplicitSheet(cell.ast, p.name);
        const ast = transformAstRename(cell.ast, old, p.name);
        if (ast !== cell.ast) {
          const nc = new Cell(formatFormula(ast), ast, cell.value, cell.cycle);
          const baseline = ctx.baselines.has(cell) ? ctx.baselines.get(cell) : cell.value;
          ctx.baselines.set(nc, baseline);
          s.set(addr, nc);
          if (appeared || ctx.dirtyCells.has(cell)) ctx.dirtyCells.add(nc);
        } else if (appeared) {
          ctx.dirtyCells.add(cell);
        }
      }
    }
    for (const [name, def] of [...this.nameMap.entries()]) {
      if (def.refError || def.sheet !== old) continue;
      const newDef = { ...def, sheet: p.name };
      if (!sameDef(def, newDef)) this.nameMap.set(name, newDef);
    }
    ctx.touchedRects = ctx.touchedRects.map((r) => transformRectByAction(r, makeCanonicalOp(p))).filter(Boolean);
    return makeCanonicalOp(p);
  }

  #opRemoveSheet(p, ctx) {
    const sh = this.#needSheet(p.sheet);
    if (this.sheetsArr.length === 1) throw new BookError('LAST_SHEET', 'последний лист');
    for (const s of this.sheetsArr) {
      if (s === sh) continue;
      for (const [addr, cell] of [...s.cells.entries()]) {
        if (!cell.formula) continue;
        const r = transformAstRemove(cell.ast, p.sheet);
        if (r.ast !== cell.ast || r.dirty) {
          const nc = new Cell(formatFormula(r.ast), r.ast, cell.value, cell.cycle);
          const baseline = ctx.baselines.has(cell) ? ctx.baselines.get(cell) : cell.value;
          ctx.baselines.set(nc, baseline);
          s.set(addr, nc);
          if (r.dirty || ctx.dirtyCells.has(cell)) ctx.dirtyCells.add(nc);
        }
      }
    }
    for (const [name, def] of [...this.nameMap.entries()]) {
      if (def.refError || def.sheet !== p.sheet) continue;
      const newDef = { refError: true };
      if (!sameDef(def, newDef)) {
        this.nameMap.set(name, newDef);
        ctx.changedNames.add(name);
      }
    }
    this.sheetsArr = this.sheetsArr.filter((s) => s !== sh);
    this.sheetMap.delete(p.sheet);
    ctx.touchedRects = ctx.touchedRects.filter((r) => r.sheet !== p.sheet);
    return makeCanonicalOp(p);
  }

  #opDefineName(p, ctx) {
    this.#needSheet(p.refAddr.sheet);
    const def = {
      sheet: p.refAddr.sheet,
      from: p.refAddr.from,
      to: p.refAddr.to,
      isRange: p.refAddr.isRange,
    };
    const old = this.nameMap.get(p.name);
    if (!sameDef(old, def)) {
      this.nameMap.set(p.name, def);
      ctx.changedNames.add(p.name);
    }
    return makeCanonicalOp(p);
  }

  #opRemoveName(p, ctx) {
    if (!this.nameMap.has(p.name)) throw new BookError('NO_NAME', 'нет имени');
    this.nameMap.delete(p.name);
    ctx.changedNames.add(p.name);
    return makeCanonicalOp(p);
  }

  #markDependentsOfAddress(maps, sheetName, row, col, dirty) {
    const key = `${sheetName}!${row},${col}`;
    const direct = maps.directByKey.get(key);
    if (direct) {
      for (const idx of direct) if (!maps.isCycle[idx]) dirty[idx] = 1;
    }
    const ranges = maps.rangeBySheet.get(sheetName);
    if (ranges) {
      for (const r of ranges) {
        if (row >= r.r1 && row <= r.r2 && col >= r.c1 && col <= r.c2) {
          if (!maps.isCycle[r.idx]) dirty[r.idx] = 1;
        }
      }
    }
  }

  #recalculate(ctx) {
    const nodes = [];
    const cellToNode = new Map();
    for (const sh of this.sheetsArr) {
      for (const [addr, cell] of sh.cells) {
        if (!cell.formula) continue;
        const idx = nodes.length;
        const { row, col } = parseCell(addr);
        const node = {
          index: idx, sheetName: sh.name, sheet: sh, addr, row, col, cell,
          analysis: analyzeAst(this, cell.ast, sh.name),
        };
        nodes.push(node);
        cellToNode.set(cell, idx);
      }
    }
    const n = nodes.length;
    const adjSets = new Array(n);
    for (let i = 0; i < n; i++) adjSets[i] = new Set();
    const directByKey = new Map();
    const rangeBySheet = new Map();
    const addDirect = (key, idx) => {
      let s = directByKey.get(key);
      if (!s) { s = new Set(); directByKey.set(key, s); }
      s.add(idx);
    };
    for (const node of nodes) {
      const idx = node.index;
      for (const d of node.analysis.cells) {
        addDirect(`${d.sheet}!${d.row},${d.col}`, idx);
        const sh = this.sheetMap.get(d.sheet);
        if (!sh) continue;
        const target = sh.cells.get(cellName({ row: d.row, col: d.col }));
        if (target && target.formula && cellToNode.has(target)) {
          adjSets[idx].add(cellToNode.get(target));
        }
      }
      for (const r of node.analysis.ranges) {
        let list = rangeBySheet.get(r.sheet);
        if (!list) { list = []; rangeBySheet.set(r.sheet, list); }
        list.push({ idx, r1: r.r1, c1: r.c1, r2: r.r2, c2: r.c2 });
        const sh = this.sheetMap.get(r.sheet);
        if (!sh) continue;
        for (const e of sh.queryRect(r.r1, r.c1, r.r2, r.c2)) {
          if (e.cell.formula && cellToNode.has(e.cell)) adjSets[idx].add(cellToNode.get(e.cell));
        }
      }
    }
    const adj = adjSets.map((s) => [...s]);
    const radj = Array.from({ length: n }, () => []);
    for (let i = 0; i < n; i++) for (const j of adj[i]) radj[j].push(i);
    const isCycle = new Uint8Array(n);
    const idxs = new Int32Array(n).fill(-1);
    const low = new Int32Array(n);
    const on = new Uint8Array(n);
    const st = [];
    let timer = 0;
    for (let root = 0; root < n; root++) {
      if (idxs[root] !== -1) continue;
      const call = [[root, 0]];
      idxs[root] = low[root] = timer++;
      st.push(root);
      on[root] = 1;
      while (call.length) {
        const frame = call[call.length - 1];
        const v = frame[0];
        if (frame[1] < adj[v].length) {
          const to = adj[v][frame[1]++];
          if (idxs[to] === -1) {
            idxs[to] = low[to] = timer++;
            st.push(to);
            on[to] = 1;
            call.push([to, 0]);
          } else if (on[to]) {
            if (idxs[to] < low[v]) low[v] = idxs[to];
          }
        } else {
          call.pop();
          if (call.length) {
            const parent = call[call.length - 1][0];
            if (low[v] < low[parent]) low[parent] = low[v];
          }
          if (low[v] === idxs[v]) {
            const members = [];
            while (true) {
              const w = st.pop();
              on[w] = 0;
              members.push(w);
              if (w === v) break;
            }
            const selfLoop = members.length === 1 && adj[v].includes(v);
            if (members.length > 1 || selfLoop) for (const m of members) isCycle[m] = 1;
          }
        }
      }
    }
    const dirty = new Uint8Array(n);
    const maps = { directByKey, rangeBySheet, isCycle };
    for (const cell of ctx.dirtyCells) {
      const idx = cellToNode.get(cell);
      if (idx !== undefined) dirty[idx] = 1;
    }
    let changedNames = ctx.changedNames;
    if (ctx.baselineNames) {
      changedNames = new Set();
      for (const nm of ctx.changedNames) {
        if (!sameDef(ctx.baselineNames.get(nm), this.nameMap.get(nm))) changedNames.add(nm);
      }
    }
    if (changedNames.size) {
      for (const node of nodes) {
        for (const nm of node.analysis.usedNames) {
          if (changedNames.has(nm)) { dirty[node.index] = 1; break; }
        }
      }
    }
    if (ctx.addedSheets.size) {
      for (const node of nodes) {
        for (const shName of node.analysis.explicitSheets) {
          if (ctx.addedSheets.has(shName)) { dirty[node.index] = 1; break; }
        }
      }
    }
    for (const sh of this.sheetsArr) {
      for (const e of sh.queryRect(1, 1, MAX_ROW, MAX_COL)) {
        if (e.cell.formula) continue;
        const base = ctx.baselines.has(e.cell) ? ctx.baselines.get(e.cell) : null;
        if (!sameValue(base, e.cell.value)) {
          this.#markDependentsOfAddress(maps, sh.name, e.row, e.col, dirty);
        }
      }
    }
    for (const rem of ctx.removed) {
      if (rem.oldValue !== null) this.#markDependentsOfAddress(maps, rem.sheet, rem.row, rem.col, dirty);
    }
    if (ctx.touchedRects.length) {
      for (const node of nodes) {
        let hit = false;
        for (const rect of ctx.touchedRects) {
          for (const d of node.analysis.cells) {
            if (d.sheet === rect.sheet && d.row >= rect.r1 && d.row <= rect.r2
              && d.col >= rect.c1 && d.col <= rect.c2) { hit = true; break; }
          }
          if (!hit) {
            for (const r of node.analysis.ranges) {
              if (rectsOverlap(rect, r)) { hit = true; break; }
            }
          }
          if (hit) break;
        }
        if (hit) dirty[node.index] = 1;
      }
    }
    for (const node of nodes) {
      const idx = node.index;
      const cell = node.cell;
      const wasCycle = ctx.oldCycleCells
        ? (ctx.oldCycleCells.has(cell) ? ctx.oldCycleCells.get(cell) : cell.cycle)
        : cell.cycle;
      if (isCycle[idx]) {
        if (!wasCycle || !isError(cell.value) || cell.value.code !== '#CYCLE!') {
          const baseline = ctx.baselines.has(cell) ? ctx.baselines.get(cell) : null;
          const nc = new Cell(cell.input, cell.ast, new CellError('#CYCLE!'), true);
          ctx.baselines.set(nc, baseline);
          node.sheet.set(node.addr, nc);
          node.cell = nc;
          cellToNode.delete(cell);
          cellToNode.set(nc, idx);
          if (!sameValue(baseline, nc.value)) {
            for (const dep of radj[idx]) if (!isCycle[dep]) dirty[dep] = 1;
          }
        }
      } else {
        if (wasCycle) dirty[idx] = 1;
        if (cell.cycle && !wasCycle) dirty[idx] = 1;
      }
    }
    const depCount = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      if (isCycle[i]) continue;
      let c = 0;
      for (const j of adj[i]) if (!isCycle[j]) c++;
      depCount[i] = c;
    }
    const queue = [];
    for (let i = 0; i < n; i++) if (!isCycle[i] && depCount[i] === 0) queue.push(i);
    const topo = [];
    let head = 0;
    while (head < queue.length) {
      const v = queue[head++];
      topo.push(v);
      for (const dep of radj[v]) {
        if (isCycle[dep]) continue;
        depCount[dep]--;
        if (depCount[dep] === 0) queue.push(dep);
      }
    }
    for (const idx of topo) {
      if (!dirty[idx]) continue;
      const node = nodes[idx];
      const oldCell = node.cell;
      const baseline = ctx.baselines.has(oldCell) ? ctx.baselines.get(oldCell) : null;
      if (this.onEvaluate) this.onEvaluate(node.sheetName, node.addr);
      const value = evaluateFormula(this, oldCell.ast, node.sheetName);
      const nc = new Cell(oldCell.input, oldCell.ast, value, false);
      ctx.baselines.set(nc, baseline);
      node.sheet.set(node.addr, nc);
      node.cell = nc;
      cellToNode.delete(oldCell);
      cellToNode.set(nc, idx);
      if (!sameValue(baseline, value)) {
        for (const dep of radj[idx]) if (!isCycle[dep]) dirty[dep] = 1;
      }
    }
  }

  #snapshot() {
    return {
      sheets: this.sheetsArr.map((s) => s.clone()),
      names: new Map(this.nameMap),
    };
  }

  #snapInfo(snap) {
    if (snap.contentOnly) return snap;
    const cellsBySheet = new Map();
    for (const sh of snap.sheets) {
      const m = new Map();
      for (const [addr, cell] of sh.cells) m.set(addr, cell.input);
      cellsBySheet.set(sh.name, m);
    }
    return {
      order: snap.sheets.map((s) => s.name),
      cellsBySheet,
      names: snap.names,
    };
  }

  #restore(snap) {
    this.sheetsArr = snap.sheets.map((s) => s.clone());
    this.sheetMap = new Map(this.sheetsArr.map((s) => [s.name, s]));
    this.nameMap = new Map(snap.names);
  }

  #restoreWithRecalc(snap, actions) {
    const preCells = new Map();
    const preNames = new Map(this.nameMap);
    const preSheetNames = new Set(this.sheetsArr.map((s) => s.name));
    const pred = new Map();
    for (const sh of this.sheetsArr) {
      for (const e of sh.queryRect(1, 1, MAX_ROW, MAX_COL)) {
        const key = `${sh.name}!${e.addr}`;
        preCells.set(key, { sheet: sh.name, row: e.row, col: e.col, value: e.cell.value });
        pred.set(key, {
          sheet: sh.name, row: e.row, col: e.col, cell: e.cell,
          ast: e.cell.formula ? e.cell.ast : null, dirty: false, moved: false,
        });
      }
    }
    const ctx = {
      baselines: new Map(),
      baselineNames: new Map(preNames),
      dirtyCells: new Set(),
      removed: [],
      touchedRects: [],
      changedNames: new Set(),
      addedSheets: new Set(),
      oldCycleCells: new Map(),
    };
    for (const action of actions) this.#simulateAction(pred, action, ctx);
    if (snap.contentOnly) {
      const targetSheets = [];
      for (const name of snap.order) {
        const inputs = snap.cellsBySheet.get(name) ?? new Map();
        const cells = new Map();
        for (const [addr, input] of inputs) {
          if (input.startsWith('=')) {
            const ast = parse(input);
            const key = `${name}!${addr}`;
            const ex = pred.get(key);
            const matched = ex && ex.ast !== null && formatFormula(ex.ast) === formatFormula(ast);
            const keepPre = matched && !(ex.dirty || ex.moved);
            const value = keepPre ? ex.cell.value : null;
            const cycle = keepPre ? ex.cell.cycle : false;
            cells.set(addr, new Cell(input, ast, value, cycle));
          } else {
            const value = input === '' ? null : parseInput(input);
            cells.set(addr, new Cell(input, null, value, false));
          }
        }
        targetSheets.push(new Sheet(name, cells));
      }
      this.sheetsArr = targetSheets;
      this.sheetMap = new Map(targetSheets.map((s) => [s.name, s]));
      this.nameMap = new Map(snap.names);
    } else {
      this.#restore(snap);
    }
    const structuralActions = actions.some((a) => [
      'insertRows', 'deleteRows', 'insertCols', 'deleteCols', 'move',
      'renameSheet', 'removeSheet', 'addSheet',
    ].includes(a.op));
    const allNames = new Set([...preNames.keys(), ...this.nameMap.keys()]);
    for (const name of allNames) {
      const a = preNames.get(name);
      const b = this.nameMap.get(name);
      if (sameDef(a, b)) continue;
      if (!a || !b || !!a.refError !== !!b.refError || a.isRange !== b.isRange
        || (a.isRange && b.isRange
          && (a.to.row - a.from.row !== b.to.row - b.from.row
            || a.to.col - a.from.col !== b.to.col - b.from.col))) {
        ctx.changedNames.add(name);
      } else if (!structuralActions) {
        ctx.changedNames.add(name);
      }
    }
    for (const sh of this.sheetsArr) {
      if (!preSheetNames.has(sh.name)) ctx.addedSheets.add(sh.name);
    }
    const postKeys = new Set();
    for (const sh of this.sheetsArr) {
      for (const e of sh.queryRect(1, 1, MAX_ROW, MAX_COL)) {
        const key = `${sh.name}!${e.addr}`;
        postKeys.add(key);
        const ex = pred.get(key);
        const cell = e.cell;
        const pre = preCells.get(key);
        let baseline;
        if (ex) baseline = ex.cell.value;
        else baseline = pre ? pre.value : null;
        ctx.baselines.set(cell, baseline);
        if (cell.formula) {
          const matched = ex && ex.ast !== null
            && formatFormula(ex.ast) === formatFormula(cell.ast);
          const oldCycle = (ex && ex.ast !== null) ? ex.cell.cycle : false;
          ctx.oldCycleCells.set(cell, oldCycle);
          if (!matched || (ex && (ex.dirty || ex.moved))) ctx.dirtyCells.add(cell);
        }
      }
    }
    for (const [key, pre] of preCells) {
      if (!postKeys.has(key) && pre.value !== null) {
        ctx.removed.push({ sheet: pre.sheet, row: pre.row, col: pre.col, oldValue: pre.value });
      }
    }
    this.#recalculate(ctx);
  }

  #simulateAction(pred, action, ctx) {
    const op = action.op;
    if (op === 'noop' || op === 'defineName' || op === 'removeName') return;
    if (op === 'copy') {
      const ai = actionInternal(action);
      const move = ai.move;
      for (const [key, e] of [...pred.entries()]) {
        if (e.sheet === move.dstSheet
          && e.row >= move.destR1 && e.row <= move.destR2
          && e.col >= move.destC1 && e.col <= move.destC2) {
          pred.delete(key);
        }
      }
      ctx.touchedRects.push({
        sheet: move.dstSheet, r1: move.destR1, c1: move.destC1, r2: move.destR2, c2: move.destC2,
      });
      return;
    }
    if (op === 'set') return;
    if (op === 'renameSheet') {
      const next = new Map();
      for (const e of pred.values()) {
        let sheet = e.sheet;
        if (sheet === action.sheet) sheet = action.name;
        if (e.ast) e.ast = transformAstRename(e.ast, action.sheet, action.name);
        e.sheet = sheet;
        next.set(`${sheet}!${cellName({ row: e.row, col: e.col })}`, e);
      }
      pred.clear();
      for (const [k, v] of next) pred.set(k, v);
      ctx.touchedRects = ctx.touchedRects
        .map((r) => transformRectByAction(r, action)).filter(Boolean);
      return;
    }
    if (op === 'removeSheet') {
      for (const [key, e] of [...pred.entries()]) {
        if (e.sheet === action.sheet) pred.delete(key);
        else if (e.ast) {
          const r = transformAstRemove(e.ast, action.sheet);
          if (r.ast !== e.ast || r.dirty) {
            e.ast = r.ast;
            if (r.dirty) e.dirty = true;
          }
        }
      }
      ctx.touchedRects = ctx.touchedRects
        .map((r) => transformRectByAction(r, action)).filter(Boolean);
      return;
    }
    if (op === 'insertRows' || op === 'deleteRows' || op === 'insertCols' || op === 'deleteCols') {
      const ai = actionInternal(action);
      const rows = op === 'insertRows' || op === 'deleteRows';
      const insert = op === 'insertRows' || op === 'insertCols';
      const end = ai.at + ai.count - 1;
      const next = new Map();
      for (const e of pred.values()) {
        if (e.ast) {
          const r = transformAstStructural(e.ast, e.sheet, ai);
          if (r.ast !== e.ast || r.dirty) {
            e.ast = r.ast;
            if (r.dirty) e.dirty = true;
          }
        }
        if (e.sheet === ai.sheet) {
          if (rows) {
            if (insert) {
              if (e.row >= ai.at) e.row += ai.count;
              if (e.row > MAX_ROW) continue;
            } else {
              if (e.row >= ai.at && e.row <= end) continue;
              if (e.row > end) e.row -= ai.count;
            }
          } else if (insert) {
            if (e.col >= ai.at) e.col += ai.count;
            if (e.col > MAX_COL) continue;
          } else {
            if (e.col >= ai.at && e.col <= end) continue;
            if (e.col > end) e.col -= ai.count;
          }
        }
        next.set(`${e.sheet}!${cellName({ row: e.row, col: e.col })}`, e);
      }
      pred.clear();
      for (const [k, v] of next) pred.set(k, v);
      ctx.touchedRects = ctx.touchedRects
        .map((r) => transformRectByAction(r, action)).filter(Boolean);
      return;
    }
    if (op === 'move') {
      const ai = actionInternal(action);
      const move = ai.move;
      const next = new Map();
      for (const e of pred.values()) {
        const inA = e.sheet === move.srcSheet
          && e.row >= move.r1 && e.row <= move.r2 && e.col >= move.c1 && e.col <= move.c2;
        if (e.ast) {
          const r = transformAstMove(e.ast, e.sheet, inA, move);
          if (r.ast !== e.ast || r.dirty || inA) {
            e.ast = r.ast;
            if (r.dirty) e.dirty = true;
            if (inA) e.moved = true;
          }
        }
        if (inA) {
          e.sheet = move.dstSheet;
          e.row += move.dr;
          e.col += move.dc;
        } else if (e.sheet === move.dstSheet
          && e.row >= move.destR1 && e.row <= move.destR2
          && e.col >= move.destC1 && e.col <= move.destC2) {
          continue;
        }
        next.set(`${e.sheet}!${cellName({ row: e.row, col: e.col })}`, e);
      }
      pred.clear();
      for (const [k, v] of next) pred.set(k, v);
      ctx.touchedRects = ctx.touchedRects
        .map((r) => transformRectByAction(r, action)).filter(Boolean);
      ctx.touchedRects.push({
        sheet: move.srcSheet, r1: move.r1, c1: move.c1, r2: move.r2, c2: move.c2,
      });
      ctx.touchedRects.push({
        sheet: move.dstSheet, r1: move.destR1, c1: move.destC1, r2: move.destR2, c2: move.destC2,
      });
    }
  }

  save(file) {
    writeJsonFile(file, this.#toFileData());
  }

  #cellToData(cell) {
    return { input: cell.input, type: typeOf(cell.value), value: publicValue(cell.value) };
  }

  #sheetToData(sh) {
    const cells = Object.create(null);
    const keys = [...sh.cells.keys()].sort(compareCells);
    for (const addr of keys) {
      const cell = sh.cells.get(addr);
      cells[addr] = this.#cellToData(cell);
    }
    return { name: sh.name, cells };
  }

  #namesToData(map) {
    const out = Object.create(null);
    const keys = [...map.keys()].sort(compareCodePoints);
    for (const name of keys) {
      const def = map.get(name);
      out[name] = def.refError ? '#REF!' : formatNameRef(def.sheet, def.from, def.to, def.isRange);
    }
    return out;
  }

  #stateBaseCost(info, baseCells) {
    let total = 0;
    for (const name of info.order) {
      const stateCells = info.cellsBySheet.get(name) ?? new Map();
      const baseMap = baseCells.get(name) ?? new Map();
      let changes = 0;
      for (const [addr, input] of stateCells) {
        if (baseMap.get(addr) !== input) changes++;
      }
      for (const addr of baseMap.keys()) {
        if (!stateCells.has(addr)) changes++;
      }
      total += Math.min(stateCells.size, changes);
    }
    return total;
  }

  #stateToData(info, baseCells, baseTag) {
    const sheets = [];
    for (const name of info.order) {
      const stateCells = info.cellsBySheet.get(name) ?? new Map();
      const baseMap = baseCells.get(name) ?? new Map();
      let changes = 0;
      for (const [addr, input] of stateCells) {
        if (baseMap.get(addr) !== input) changes++;
      }
      for (const addr of baseMap.keys()) {
        if (!stateCells.has(addr)) changes++;
      }
      const out = Object.create(null);
      if (stateCells.size <= changes) {
        for (const [addr, input] of stateCells) out[addr] = input;
        sheets.push({ name, full: true, cells: out });
      } else {
        for (const [addr, input] of stateCells) {
          if (baseMap.get(addr) !== input) out[addr] = input;
        }
        for (const addr of baseMap.keys()) {
          if (!stateCells.has(addr)) out[addr] = null;
        }
        sheets.push({ name, cells: out });
      }
    }
    return { base: baseTag, names: this.#namesToData(info.names), sheets };
  }

  #toFileData() {
    if (this.preserveHistory) {
      const data = {
        v: 2,
        rev: this.rev,
        sheets: this.sheetsArr.map((s) => this.#sheetToData(s)),
        names: this.#namesToData(this.nameMap),
      };
      if (this.historyPresent) data.history = this.loadedHistoryRaw;
      return data;
    }
    const currentBySheet = new Map();
    for (const sh of this.sheetsArr) {
      const m = new Map();
      for (const [addr, cell] of sh.cells) m.set(addr, cell.input);
      currentBySheet.set(sh.name, m);
    }
    const states = [];
    const stateInfos = [];
    const stateId = new Map();
    const currentInfo = { cellsBySheet: currentBySheet };
    const idOf = (snap) => {
      if (stateId.has(snap)) return stateId.get(snap);
      const info = this.#snapInfo(snap);
      let baseTag = 'current';
      let baseInfo = currentInfo;
      if (stateInfos.length) {
        const prev = stateInfos[stateInfos.length - 1];
        if (this.#stateBaseCost(info, prev.cellsBySheet)
          <= this.#stateBaseCost(info, currentBySheet)) {
          baseTag = stateInfos.length - 1;
          baseInfo = prev;
        }
      }
      const id = states.length;
      states.push(this.#stateToData(info, baseInfo.cellsBySheet, baseTag));
      stateInfos.push(info);
      stateId.set(snap, id);
      return id;
    };
    const stackRecord = (rec) => ({
      rev: rec.rev, before: idOf(rec.before), after: idOf(rec.after),
    });
    const undo = this.undoStack.map(stackRecord);
    const redo = this.redoStack.map(stackRecord);
    const log = this.history.map((h) => {
      const entry = { actions: h?.actions ?? [] };
      if (Array.isArray(h?.order)) entry.order = h.order.slice();
      return entry;
    });
    return {
      v: 2,
      rev: this.rev,
      sheets: this.sheetsArr.map((s) => this.#sheetToData(s)),
      names: this.#namesToData(this.nameMap),
      history: { log, states, undo, redo },
    };
  }

  #loadValue(type, value, where) {
    switch (type) {
      case 'number': {
        if (typeof value !== 'string') throw new BookError('BAD_FILE', `${where}: число не строкой`);
        const n = parseDecimal(value);
        if (n === null || !inLimit(n) || formatNumber(n) !== value) {
          throw new BookError('BAD_FILE', `${where}: неверное число`);
        }
        return n;
      }
      case 'text':
        if (typeof value !== 'string') throw new BookError('BAD_FILE', `${where}: текст не строкой`);
        return value;
      case 'bool':
        if (typeof value !== 'boolean') throw new BookError('BAD_FILE', `${where}: не логическое`);
        return value;
      case 'error':
        if (typeof value !== 'string' || !ERROR_CODES.has(value)) {
          throw new BookError('BAD_FILE', `${where}: неверная ошибка`);
        }
        return new CellError(value);
      case 'empty':
        if (value !== null) throw new BookError('BAD_FILE', `${where}: пусто не null`);
        return null;
      default:
        throw new BookError('BAD_FILE', `${where}: неверный тип`);
    }
  }

  #loadCells(cellsObj, where) {
    if (!isPlainObject(cellsObj)) throw new BookError('BAD_FILE', `${where}: cells не объект`);
    const cells = new Map();
    for (const [addr, raw] of Object.entries(cellsObj)) {
      let parsed;
      try {
        parsed = parseCell(addr);
        if (cellName(parsed) !== addr) throw new Error('not canonical');
      } catch {
        throw new BookError('BAD_FILE', `${where}: неверный адрес ${addr}`);
      }
      if (!isPlainObject(raw)) throw new BookError('BAD_FILE', `${where}: ячейка не объект`);
      const keys = Object.keys(raw).sort();
      if (keys.length !== 3 || keys[0] !== 'input' || keys[1] !== 'type' || keys[2] !== 'value') {
        throw new BookError('BAD_FILE', `${where}: поля ячейки`);
      }
      if (typeof raw.input !== 'string') throw new BookError('BAD_FILE', `${where}: input`);
      const value = this.#loadValue(raw.type, raw.value, `${where}!${addr}`);
      if (raw.input.startsWith('=')) {
        if (raw.type === 'empty') throw new BookError('BAD_FILE', `${where}: формула пуста`);
        const ast = parse(raw.input);
        const canonical = formatFormula(ast);
        if (canonical !== raw.input) {
          throw new BookError('BAD_FILE', `${where}: формула не в каноническом виде`);
        }
        const cycle = isError(value) && value.code === '#CYCLE!';
        cells.set(addr, new Cell(canonical, ast, value, cycle));
      } else {
        if (raw.type === 'empty' && raw.input !== '') {
          throw new BookError('BAD_FILE', `${where}: пустая ячейка с вводом`);
        }
        if (raw.type !== 'empty' && raw.input === '') {
          throw new BookError('BAD_FILE', `${where}: пустой ввод не пустой ячейки`);
        }
        cells.set(addr, new Cell(raw.input, null, value, false));
      }
    }
    return cells;
  }

  #loadSheetsData(sheetsData, where) {
    if (!Array.isArray(sheetsData)) throw new BookError('BAD_FILE', `${where}: sheets не массив`);
    const sheets = [];
    const seen = new Set();
    for (let i = 0; i < sheetsData.length; i++) {
      const s = sheetsData[i];
      if (!isPlainObject(s) || typeof s.name !== 'string' || !validSheetName(s.name)) {
        throw new BookError('BAD_FILE', `${where}: лист`);
      }
      const keys = Object.keys(s).sort();
      if (keys.length !== 2 || keys[0] !== 'cells' || keys[1] !== 'name') {
        throw new BookError('BAD_FILE', `${where}: поля листа`);
      }
      if (seen.has(s.name)) throw new BookError('BAD_FILE', `${where}: повтор листа`);
      seen.add(s.name);
      let cells;
      try {
        cells = this.#loadCells(s.cells, `${where}:${s.name}`);
      } catch (e) {
        if (e instanceof BookError && e.code === 'BAD_FORMULA') {
          throw new BookError('BAD_FILE', 'неразбираемая формула');
        }
        throw e;
      }
      sheets.push(new Sheet(s.name, cells));
    }
    if (!sheets.length) throw new BookError('BAD_FILE', `${where}: нет листов`);
    return sheets;
  }

  #loadNamesData(namesData, where, sheetSet) {
    if (!isPlainObject(namesData)) throw new BookError('BAD_FILE', `${where}: names не объект`);
    const out = new Map();
    for (const [name, ref] of Object.entries(namesData)) {
      if (!isRangeName(name)) throw new BookError('BAD_FILE', `${where}: имя ${name}`);
      if (typeof ref !== 'string') throw new BookError('BAD_FILE', `${where}: ссылка имени`);
      let def;
      try {
        def = parseNameRefString(ref);
      } catch {
        throw new BookError('BAD_FILE', `${where}: неверная ссылка имени`);
      }
      if (!def.refError) {
        if (!sheetSet.has(def.sheet)) throw new BookError('BAD_FILE', `${where}: лист имени ${name} отсутствует`);
        const canonical = formatNameRef(def.sheet, def.from, def.to, def.isRange);
        if (canonical !== ref) throw new BookError('BAD_FILE', `${where}: неканоническая ссылка имени ${name}`);
      }
      out.set(name, def);
    }
    return out;
  }

  #applyLoadedState(sheets, names) {
    this.sheetsArr = sheets;
    this.sheetMap = new Map(sheets.map((s) => [s.name, s]));
    this.nameMap = names;
  }

  #checkStateInput(input, where) {
    if (input.startsWith('=')) {
      let ast;
      try {
        ast = parse(input);
      } catch {
        throw new BookError('BAD_FILE', `${where}: неразбираемая формула`);
      }
      if (formatFormula(ast) !== input) {
        throw new BookError('BAD_FILE', `${where}: неканоническая формула`);
      }
      return;
    }
    if (input === '') return;
    try {
      parseInput(input);
    } catch {
      throw new BookError('BAD_FILE', `${where}: ввод`);
    }
  }

  #loadStateRaw(sd, i) {
    const where = `состояние ${i}`;
    if (!isPlainObject(sd)) throw new BookError('BAD_FILE', where);
    const keys = Object.keys(sd).sort();
    if (keys.length !== 3 || keys[0] !== 'base' || keys[1] !== 'names' || keys[2] !== 'sheets') {
      throw new BookError('BAD_FILE', `поля ${where}`);
    }
    const base = sd.base;
    if (base !== 'current' && !(Number.isInteger(base) && base >= 0 && base < i)) {
      throw new BookError('BAD_FILE', `${where}: base`);
    }
    if (!Array.isArray(sd.sheets) || !sd.sheets.length) {
      throw new BookError('BAD_FILE', `${where}: sheets`);
    }
    const seen = new Set();
    const order = [];
    const sheetsRaw = [];
    for (const s of sd.sheets) {
      if (!isPlainObject(s)) throw new BookError('BAD_FILE', `${where}: лист`);
      for (const k of Object.keys(s)) {
        if (!['name', 'cells', 'full'].includes(k)) {
          throw new BookError('BAD_FILE', `${where}: поля листа`);
        }
      }
      if (typeof s.name !== 'string' || !validSheetName(s.name) || seen.has(s.name)) {
        throw new BookError('BAD_FILE', `${where}: имя листа`);
      }
      if (!isPlainObject(s.cells)) throw new BookError('BAD_FILE', `${where}: cells`);
      if (s.full !== undefined && s.full !== true) {
        throw new BookError('BAD_FILE', `${where}: full`);
      }
      seen.add(s.name);
      const cells = [];
      for (const [addr, val] of Object.entries(s.cells)) {
        let parsedAddr;
        try {
          parsedAddr = parseCell(addr);
          if (cellName(parsedAddr) !== addr) throw new Error('not canonical');
        } catch {
          throw new BookError('BAD_FILE', `${where}: адрес ${addr}`);
        }
        if (val === null) {
          if (s.full === true) throw new BookError('BAD_FILE', `${where}: удаление в полном листе`);
          cells.push([addr, null]);
          continue;
        }
        if (typeof val !== 'string') throw new BookError('BAD_FILE', `${where}: ввод`);
        this.#checkStateInput(val, `${where}!${addr}`);
        cells.push([addr, val]);
      }
      order.push(s.name);
      sheetsRaw.push({ name: s.name, full: s.full === true, cells });
    }
    const names = this.#loadNamesData(sd.names, where, seen);
    return { base, order, sheetsRaw, names };
  }

  #loadV2(data) {
    const topKeys = Object.keys(data).sort();
    const allowed = ['history', 'names', 'rev', 'sheets', 'v'];
    for (const k of topKeys) {
      if (!allowed.includes(k)) throw new BookError('BAD_FILE', 'лишнее поле файла');
    }
    if (typeof data.v !== 'number' || data.v !== 2) throw new BookError('BAD_FILE', 'версия не 2');
    if (typeof data.rev !== 'number' || !Number.isInteger(data.rev) || data.rev < 0) {
      throw new BookError('BAD_FILE', 'неверная ревизия');
    }
    const sheets = this.#loadSheetsData(data.sheets, 'файл');
    const sheetSet = new Set(sheets.map((s) => s.name));
    const names = this.#loadNamesData(data.names, 'файл', sheetSet);
    this.#applyLoadedState(sheets, names);
    this.rev = data.rev;
    this.undoStack = [];
    this.redoStack = [];
    this.history = Array.from({ length: this.rev + 1 }, () => ({ actions: [] }));
    const hasHistory = Object.prototype.hasOwnProperty.call(data, 'history');
    const hist = data.history;
    if (hist !== undefined) {
      if (!isPlainObject(hist)) throw new BookError('BAD_FILE', 'history не объект');
      for (const k of Object.keys(hist)) {
        if (!['log', 'states', 'undo', 'redo'].includes(k)) {
          throw new BookError('BAD_FILE', 'лишнее поле history');
        }
      }
      const currentBySheet = new Map();
      for (const sh of sheets) {
        const m = new Map();
        for (const [addr, cell] of sh.cells) m.set(addr, cell.input);
        currentBySheet.set(sh.name, m);
      }
      let statesSnaps = [];
      if (hist.states !== undefined) {
        if (!Array.isArray(hist.states)) throw new BookError('BAD_FILE', 'states не массив');
        const raws = hist.states.map((sd, i) => this.#loadStateRaw(sd, i));
        for (let i = 0; i < raws.length; i++) {
          const raw = raws[i];
          const baseCells = raw.base === 'current'
            ? currentBySheet
            : statesSnaps[raw.base].cellsBySheet;
          const cellsBySheet = new Map();
          for (const s of raw.sheetsRaw) {
            const baseMap = baseCells.get(s.name) ?? new Map();
            const m = s.full ? new Map() : new Map(baseMap);
            for (const [addr, input] of s.cells) {
              if (input === null) m.delete(addr);
              else m.set(addr, input);
            }
            cellsBySheet.set(s.name, m);
          }
          statesSnaps.push({
            contentOnly: true, order: raw.order, cellsBySheet, names: raw.names,
          });
        }
      }
      if (hist.log !== undefined) {
        if (!Array.isArray(hist.log)) throw new BookError('BAD_FILE', 'log не массив');
        for (let i = 0; i < hist.log.length && i <= this.rev; i++) {
          const entry = hist.log[i];
          if (!isPlainObject(entry) || !Array.isArray(entry.actions)) {
            throw new BookError('BAD_FILE', 'запись log');
          }
          const rec = { actions: entry.actions };
          if (entry.order !== undefined) {
            if (!Array.isArray(entry.order) || entry.order.some((x) => typeof x !== 'string')) {
              throw new BookError('BAD_FILE', 'порядок листов в log');
            }
            rec.order = entry.order.slice();
          }
          this.history[i] = rec;
        }
      }
      const loadStack = (arr) => {
        if (arr === undefined) return [];
        if (!Array.isArray(arr)) throw new BookError('BAD_FILE', 'стек не массив');
        return arr.map((rec) => {
          if (!isPlainObject(rec) || !Number.isInteger(rec.rev) || rec.rev < 1
            || rec.rev > this.rev
            || !this.history[rec.rev] || !Array.isArray(this.history[rec.rev].actions)
            || !Number.isInteger(rec.before) || !Number.isInteger(rec.after)
            || rec.before < 0 || rec.after < 0
            || rec.before >= statesSnaps.length || rec.after >= statesSnaps.length) {
            throw new BookError('BAD_FILE', 'запись отмены');
          }
          return { rev: rec.rev, before: statesSnaps[rec.before], after: statesSnaps[rec.after] };
        });
      };
      this.undoStack = loadStack(hist.undo);
      this.redoStack = loadStack(hist.redo);
    }
    if (this.rev > 0) {
      if (!hasHistory || !isPlainObject(hist)
        || !Array.isArray(hist.log) || hist.log.length < this.rev + 1) {
        throw new BookError('BAD_FILE', 'неполная история книги');
      }
      for (let r = 1; r <= this.rev; r++) {
        const entry = this.history[r];
        if (!entry || !Array.isArray(entry.actions) || entry.actions.length === 0) {
          throw new BookError('BAD_FILE', 'неполная история ревизии');
        }
      }
    }
    this.preserveHistory = true;
    this.historyPresent = hasHistory;
    this.loadedHistoryRaw = hasHistory ? hist : undefined;
  }

  #loadV1(data) {
    const sheetsData = data.sheets;
    if (!Array.isArray(sheetsData)) throw new BookError('BAD_FILE', 'sheets не массив');
    if (data.names !== undefined && !isPlainObject(data.names)) {
      throw new BookError('BAD_FILE', 'names не объект');
    }
    const sheets = [];
    const seen = new Set();
    for (const sd of sheetsData) {
      if (!isPlainObject(sd) || typeof sd.name !== 'string' || !validSheetName(sd.name)) {
        throw new BookError('BAD_FILE', 'лист');
      }
      if (seen.has(sd.name)) throw new BookError('BAD_FILE', 'повтор листа');
      seen.add(sd.name);
      if (!isPlainObject(sd.cells)) throw new BookError('BAD_FILE', 'cells не объект');
      const cells = new Map();
      for (const [rawAddr, value] of Object.entries(sd.cells)) {
        let addr;
        try {
          addr = cellName(parseCell(rawAddr));
        } catch {
          throw new BookError('BAD_FILE', 'неверный адрес');
        }
        if (typeof value === 'number') {
          if (!Number.isFinite(value) || Math.abs(value) >= 1e18) {
            throw new BookError('BAD_FILE', 'число вне предела');
          }
          const n = parseDecimal(expandNumberString(value));
          if (n === null || !inLimit(n)) throw new BookError('BAD_FILE', 'число вне предела');
          const formatted = formatNumber(n);
          cells.set(addr, new Cell(formatted, null, n, false));
        } else if (typeof value === 'boolean') {
          cells.set(addr, new Cell(value ? 'TRUE' : 'FALSE', null, value, false));
        } else if (typeof value === 'string') {
          if (value.startsWith('=')) {
            let ast;
            try {
              ast = parse(value);
            } catch (e) {
              if (!(e instanceof BookError) || e.code !== 'BAD_FORMULA') throw e;
              cells.set(addr, new Cell(encodeTextInput(value), null, value, false));
              continue;
            }
            cells.set(addr, new Cell(formatFormula(ast), ast, null, false));
          } else {
            cells.set(addr, new Cell(encodeTextInput(value), null, value, false));
          }
        } else {
          throw new BookError('BAD_FILE', 'значение не того вида');
        }
      }
      sheets.push(new Sheet(sd.name, cells));
    }
    if (!sheets.length) throw new BookError('BAD_FILE', 'нет листов');
    const sheetSet = new Set(sheets.map((s) => s.name));
    let names = new Map();
    if (data.names) {
      for (const [name, ref] of Object.entries(data.names)) {
        if (!isRangeName(name)) throw new BookError('BAD_FILE', 'негодное имя диапазона');
        if (typeof ref !== 'string') throw new BookError('BAD_FILE', 'ссылка имени');
        let def;
        try {
          const a = parseV1NameRef(ref);
          if (a.refError) def = { refError: true };
          else if (!sheetSet.has(a.sheet)) def = { refError: true };
          else def = {
            sheet: a.sheet, from: a.from, to: a.to, isRange: a.isRange,
          };
        } catch {
          throw new BookError('BAD_FILE', 'неверная ссылка имени');
        }
        names.set(name, def);
      }
    }
    this.#applyLoadedState(sheets, names);
    this.rev = 0;
    this.undoStack = [];
    this.redoStack = [];
    this.preserveHistory = false;
    this.history = [{ actions: [], order: sheets.map((s) => s.name) }];
    const ctx = {
      baselines: new Map(),
      baselineNames: new Map(names),
      dirtyCells: new Set(),
      removed: [],
      touchedRects: [],
      changedNames: new Set(),
      addedSheets: new Set(),
      oldCycleCells: null,
    };
    for (const sh of this.sheetsArr) {
      for (const cell of sh.cells.values()) {
        ctx.baselines.set(cell, null);
        if (cell.formula) ctx.dirtyCells.add(cell);
      }
    }
    this.#recalculate(ctx);
  }

  #loadFromData(data) {
    if (data.version === 1) {
      this.#loadV1(data);
      return;
    }
    if (data.v === 2) {
      this.#loadV2(data);
      return;
    }
    throw new BookError('BAD_FILE', 'неизвестная версия файла');
  }

  static fromFile(file, options) {
    const raw = readJsonFile(file);
    const book = new Book(options);
    try {
      book.#loadFromData(raw);
    } catch (e) {
      if (e instanceof BookError && e.code === 'BAD_FORMULA') {
        throw new BookError('BAD_FILE', 'неразбираемая формула');
      }
      throw e;
    }
    return book;
  }
}

export function createBook(options) {
  return new Book(options);
}

export function openBook(file, options) {
  return Book.fromFile(file, options);
}
