// Чтение/запись файлов книги: версия 2 (канонический JSON, атомарная запись) и перенос версии 1.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  cellName,
  formatRef,
  isValidName,
  isValidSheetName,
  parseCellPart,
  parseQualifiedRef,
} from './address.js';
import { compareCodePoints, formatDecimal, parseDecimalString, parseJsonNumber } from './decimal.js';
import { BookError } from './errors.js';
import { formatFormula, parse } from './parser.js';
import { boolVal, encodeTextInput, errVal, numVal, textVal, VALID_ERRORS } from './values.js';

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Канонический JSON: ключи по кодовым точкам Unicode на всех уровнях,
 * без пробелов, не-ASCII как есть.
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort(compareCodePoints);
  const parts = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    parts.push(`${JSON.stringify(k)}:${canonicalJson(value[k])}`);
  }
  return `{${parts.join(',')}}`;
}

/** Атомарная запись файла: временный файл в том же каталоге + fsync + rename. */
export function writeAtomic(file, content) {
  const dir = path.dirname(path.resolve(file));
  const base = path.basename(file);
  const token = crypto.randomBytes(6).toString('hex');
  const tmp = path.join(dir, `.${base}.${process.pid}.${token}.tmp`);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', 0o666);
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, file);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

export function writeFileV2(file, payload) {
  const content = `${canonicalJson(payload)}\n`;
  writeAtomic(file, content);
}

function validateHistory(history, rev) {
  if (!isPlainObject(history)) throw new BookError('BAD_FILE', 'неверная история');
  const { log, undo, redo } = history;
  if (!Array.isArray(log) || log.length !== rev) {
    throw new BookError('BAD_FILE', 'неверный журнал ревизий в history');
  }
  for (const entry of log) {
    if (!Array.isArray(entry)) throw new BookError('BAD_FILE', 'неверная запись журнала ревизий');
    for (const t of entry) {
      if (!isPlainObject(t) || typeof t.op !== 'string') {
        throw new BookError('BAD_FILE', 'неверная трансформация в history');
      }
    }
  }
  if (!Array.isArray(undo) || !Array.isArray(redo)) {
    throw new BookError('BAD_FILE', 'неверные стеки отмены/повтора в history');
  }
  for (const commit of [...undo, ...redo]) {
    if (!isPlainObject(commit) || !Array.isArray(commit.forwardOps) || !Array.isArray(commit.deltas)) {
      throw new BookError('BAD_FILE', 'неверная запись отмены/повтора в history');
    }
  }
  return { log, undo, redo };
}

function parseV2(data) {
  if (data.version !== undefined) {
    throw new BookError('BAD_FILE', 'смешаны поля v и version');
  }
  if (typeof data.rev !== 'number' || !Number.isInteger(data.rev) || data.rev < 0) {
    throw new BookError('BAD_FILE', 'неверное поле rev');
  }
  if (!Array.isArray(data.sheets) || data.sheets.length === 0) {
    throw new BookError('BAD_FILE', 'sheets должен быть непустым массивом');
  }
  if (!isPlainObject(data.names)) {
    throw new BookError('BAD_FILE', 'names должен быть объектом');
  }

  const seenSheets = new Set();
  const sheets = [];

  for (const sh of data.sheets) {
    if (!isPlainObject(sh) || !isValidSheetName(sh.name) || !isPlainObject(sh.cells)) {
      throw new BookError('BAD_FILE', 'неверная структура листа');
    }
    if (seenSheets.has(sh.name)) {
      throw new BookError('BAD_FILE', `повторяющееся имя листа: ${sh.name}`);
    }
    seenSheets.add(sh.name);

    const parsedCells = [];
    for (const [addr, cellObj] of Object.entries(sh.cells)) {
      const { r, c } = parseCellPart(addr, { allowDollar: false, errorCode: 'BAD_FILE' });
      if (addr !== cellName({ row: r, col: c })) {
        throw new BookError('BAD_FILE', `неканонический адрес ячейки: ${addr}`);
      }
      if (!isPlainObject(cellObj)) {
        throw new BookError('BAD_FILE', `неверная запись ячейки ${addr}`);
      }
      const { input, type, value } = cellObj;
      if (typeof input !== 'string' || input.length === 0) {
        throw new BookError('BAD_FILE', `неверный input ячейки ${addr}`);
      }
      let ast = null;
      if (input[0] === '=') {
        try {
          ast = parse(input);
        } catch {
          throw new BookError('BAD_FILE', `неверная формула в ячейке ${addr}`);
        }
      }

      let val;
      if (type === 'number') {
        if (typeof value !== 'string') throw new BookError('BAD_FILE', `неверное числовое значение ${addr}`);
        const dec = parseDecimalString(value, { allowSign: true });
        if (!dec.ok) throw new BookError('BAD_FILE', `число вне предела в ${addr}`);
        val = numVal(dec.value);
      } else if (type === 'text') {
        if (typeof value !== 'string') throw new BookError('BAD_FILE', `неверное текстовое значение ${addr}`);
        val = textVal(value);
      } else if (type === 'bool') {
        if (typeof value !== 'boolean') throw new BookError('BAD_FILE', `неверное логическое значение ${addr}`);
        val = boolVal(value);
      } else if (type === 'error') {
        if (typeof value !== 'string' || !VALID_ERRORS.has(value)) {
          throw new BookError('BAD_FILE', `неверный код ошибки в ${addr}`);
        }
        val = errVal(value);
      } else {
        throw new BookError('BAD_FILE', `неверный тип ячейки ${addr}: ${type}`);
      }

      parsedCells.push({ r, c, input, ast, val });
    }
    sheets.push({ name: sh.name, cells: parsedCells });
  }

  const names = new Map();
  for (const [name, ref] of Object.entries(data.names)) {
    if (!isValidName(name) || typeof ref !== 'string') {
      throw new BookError('BAD_FILE', `неверное имя: ${name}`);
    }
    if (ref === '#REF!') {
      names.set(name, '#REF!');
    } else {
      const parsed = parseQualifiedRef(ref, { allowRange: true, allowDollar: true, errorCode: 'BAD_FILE' });
      names.set(name, formatRef(parsed, { forceDollar: true }));
    }
  }

  const history = validateHistory(data.history, data.rev);
  return { version: 2, rev: data.rev, sheets, names, history };
}

function parseV1(data) {
  if (data.v !== undefined) {
    throw new BookError('BAD_FILE', 'смешаны поля version и v');
  }
  if (!Array.isArray(data.sheets) || data.sheets.length === 0) {
    throw new BookError('BAD_FILE', 'sheets должен быть непустым массивом');
  }
  if (data.names !== undefined && !isPlainObject(data.names)) {
    throw new BookError('BAD_FILE', 'names должен быть объектом');
  }

  const seenSheets = new Set();
  const sheets = [];

  for (const sh of data.sheets) {
    if (!isPlainObject(sh) || !isValidSheetName(sh.name) || !isPlainObject(sh.cells)) {
      throw new BookError('BAD_FILE', 'неверная структура листа v1');
    }
    if (seenSheets.has(sh.name)) {
      throw new BookError('BAD_FILE', `повторяющееся имя листа: ${sh.name}`);
    }
    seenSheets.add(sh.name);

    const parsedCells = [];
    for (const [addr, raw] of Object.entries(sh.cells)) {
      const { r, c } = parseCellPart(addr, { allowDollar: false, errorCode: 'BAD_FILE' });
      let input;
      let ast = null;
      let val;

      if (typeof raw === 'number') {
        const dec = parseJsonNumber(raw);
        if (!dec.ok) throw new BookError('BAD_FILE', `число вне предела в ${addr}`);
        input = formatDecimal(dec.value);
        val = numVal(dec.value);
      } else if (typeof raw === 'boolean') {
        input = raw ? 'TRUE' : 'FALSE';
        val = boolVal(raw);
      } else if (typeof raw === 'string') {
        if (raw[0] === '=') {
          try {
            ast = parse(raw);
            input = formatFormula(ast);
            val = null; // будет вычислено после загрузки
          } catch (e) {
            if (e instanceof BookError && e.code === 'BAD_FORMULA') {
              // Формула, которую новый разбор не принимает, становится текстом
              input = `'${raw}`;
              val = textVal(raw);
            } else {
              throw e;
            }
          }
        } else {
          input = encodeTextInput(raw);
          val = textVal(raw);
        }
      } else {
        throw new BookError('BAD_FILE', `неверное значение ячейки ${addr}`);
      }

      parsedCells.push({ r, c, input, ast, val });
    }
    sheets.push({ name: sh.name, cells: parsedCells });
  }

  const names = new Map();
  for (const [name, ref] of Object.entries(data.names ?? {})) {
    if (!isValidName(name) || typeof ref !== 'string') {
      throw new BookError('BAD_FILE', `неверное имя: ${name}`);
    }
    const parsed = parseQualifiedRef(ref, { allowRange: true, allowDollar: true, errorCode: 'BAD_FILE' });
    if (!seenSheets.has(parsed.sheet)) {
      names.set(name, '#REF!');
    } else {
      names.set(name, formatRef(parsed, { forceDollar: true }));
    }
  }

  return {
    version: 1,
    rev: 0,
    sheets,
    names,
    history: { log: [], undo: [], redo: [] },
  };
}

export function readBookFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new BookError('BAD_FILE', `не удалось прочитать файл: ${file}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new BookError('BAD_FILE', 'файл не является корректным JSON');
  }
  if (!isPlainObject(data)) {
    throw new BookError('BAD_FILE', 'корень файла должен быть объектом');
  }
  if (data.v === 2) return parseV2(data);
  if (data.version === 1) return parseV1(data);
  throw new BookError('BAD_FILE', 'неизвестная версия файла');
}
