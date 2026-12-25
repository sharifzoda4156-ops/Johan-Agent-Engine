// Файл книги: версия 2 (канонический JSON, атомарная запись) и чтение версии 1
// (docs/format.md). Не JSON, другая версия, число вне предела, значение не того
// вида — BAD_FILE.
import fs from 'node:fs';
import path from 'node:path';
import { cellName, colName, colNumber, MAX_COL, MAX_ROW, parseCell } from './address.js';
import { BookError } from './errors.js';
import { numberToScaled, scaledToString, toScaled, DEC_RE, inLimit } from './decimal.js';
import { parse, print } from './parser.js';
import { Book, toDisplayInput } from './book.js';
import { E, ERR, typeOf, valueOut, parseInput, Fail } from './values.js';
import { cellKey } from './engine.js';
import { rectText } from './ops.js';

const bad = (why) => { throw new BookError('BAD_FILE', why); };

// ---------------------------------------------------------------- канонический JSON

/** Ключи по кодовым точкам Unicode на всех уровнях, без пробелов, не-ASCII как есть. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort(byCodePoint);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function byCodePoint(a, b) {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0) - y[i].codePointAt(0);
    if (d) return d;
  }
  return x.length - y.length;
}

// ---------------------------------------------------------------- атомарная запись

/** Пишет файл целиком через временный рядом + rename; при сбое прежний файл цел, лишних не остаётся. */
export function writeAtomic(file, text) {
  const abs = path.resolve(file);
  const dir = path.dirname(abs);
  const tmp = path.join(dir, `.${path.basename(abs)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);
  let fd;
  try {
    fd = fs.openSync(tmp, 'w');
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, abs);
  } catch (e) {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
}

// ---------------------------------------------------------------- запись версии 2

/** Значение ячейки для файла: { input, type, value }. */
function cellOut(cell, value) {
  const input = cell.ast !== undefined ? cell.text : toDisplayInput(cell.val);
  return { input, type: typeOf(value), value: valueOut(value) };
}

/** Состояние книги -> объект файла v2 (ключи потом отсортирует canonicalJson). */
export function fileObject(book) {
  const sheets = book.state.sheets.map((sh, i) => {
    const cells = {};
    const addrs = [...sh.cells.keys()].sort((a, b) => compareAddr(a, b));
    for (const addr of addrs) {
      const cell = sh.cells.get(addr);
      cells[addr] = cellOut(cell, book.valueOf(i, addr, cell));
    }
    return { name: sh.name, cells };
  });
  const names = {};
  for (const { name, ref } of book.names()) names[name] = ref;
  return {
    history: {
      journal: book.journal.map((j) => ({ rev: j.rev, actions: j.actions })),
      redo: book.redoStack.map((e) => entryOut(e)),
      undo: book.undoStack.map((e) => entryOut(e)),
    },
    names,
    rev: book.rev,
    sheets,
    v: 2,
  };
}

const entryOut = (e) => ({ ops: e.ops, before: stateOut(e.before), after: stateOut(e.after) });

/** Состояние (Map-ы) -> JSON-вид для истории. */
function stateOut(s) {
  return {
    names: Object.fromEntries([...s.names].map(([k, v]) => [k, v === null ? null : { sheet: v.sheet, r1: v.r1, r2: v.r2, c1: v.c1, c2: v.c2 }])),
    sheets: s.sheets.map((sh) => ({
      name: sh.name,
      cells: Object.fromEntries([...sh.cells].map(([addr, c]) => [addr, c.ast !== undefined ? { input: c.text } : { type: typeOf(c.val), value: valueOut(c.val) }])),
    })),
  };
}

function stateIn(o) {
  if (o === null || typeof o !== 'object' || !Array.isArray(o.sheets) || o.names === null || typeof o.names !== 'object') bad('история не того вида');
  const names = new Map();
  for (const [k, v] of Object.entries(o.names)) {
    names.set(k, v === null ? null : { sheet: String(v.sheet), r1: v.r1, r2: v.r2, c1: v.c1, c2: v.c2 });
  }
  const sheets = o.sheets.map((sh) => {
    const cells = new Map();
    for (const [addr, c] of Object.entries(sh.cells ?? {})) {
      if (c.input !== undefined && typeof c.input === 'string') cells.set(addr, formulaOrText(c.input));
      else cells.set(addr, { val: valueFromOut(c.value, c.type) });
    }
    return { name: sh.name, cells };
  });
  return { sheets, names };
}

function formulaOrText(input) {
  if (input[0] === '=') {
    try {
      const ast = parse(input);
      return { ast, text: print(ast) };
    } catch { /* fallback below */ }
  }
  const out = parseInput(input);
  return { val: out.value };
}

function valueFromOut(v, type) {
  if (type === 'number') {
    const n = typeof v === 'string' ? toScaled(v) : null;
    if (n === null) bad('число в истории не того вида');
    return n;
  }
  if (type === 'text') return typeof v === 'string' ? v : bad('текст в истории не того вида');
  if (type === 'bool') return typeof v === 'boolean' ? v : bad('логическое в истории не того вида');
  if (type === 'error') return typeof v === 'string' ? (ERR[v] ?? new E(v)) : bad('ошибка в истории не того вида');
  if (type === 'empty') return '';
  // без типа (старые файлы истории): строка — текст
  if (typeof v === 'boolean') return v;
  return v === null ? '' : String(v);
}

const compareAddr = (a, b) => {
  const x = parseCell(a);
  const y = parseCell(b);
  return x.row - y.row || x.col - y.col;
};

/** Записать книгу в файл v2 (канонический JSON + \n). */
export function writeBookFile(file, book) {
  writeAtomic(file, `${canonicalJson(fileObject(book))}\n`);
}

// ---------------------------------------------------------------- чтение

function readJsonFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    bad(`файл не читается: ${e.code ?? e.message}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    bad('не JSON');
  }
}

/** Открыть книгу из файла (v2 или v1). */
export function openBookState(file, options = {}) {
  const data = readJsonFile(file);
  if (data === null || typeof data !== 'object' || Array.isArray(data)) bad('файл не объект');
  if (data.v === 2) return bookFromV2(data, options);
  if (data.version === 1) return bookFromV1(data, options);
  bad('неизвестная версия файла');
}

// ---------------------------------------------------------------- версия 2

function bookFromV2(data, options) {
  const { sheets: sheetsIn, names: namesIn, rev, history } = data;
  if (!Array.isArray(sheetsIn) || sheetsIn.length === 0) bad('sheets не того вида');
  if (namesIn === null || typeof namesIn !== 'object' || Array.isArray(namesIn)) bad('names не того вида');
  if (!Number.isInteger(rev) || rev < 0) bad('rev не того вида');
  const sheetNames = new Set();
  const sheets = sheetsIn.map((sh) => {
    if (sh === null || typeof sh !== 'object' || typeof sh.name !== 'string') bad('лист не того вида');
    if (sheetNames.has(sh.name)) bad('повтор листа');
    sheetNames.add(sh.name);
    if (sh.cells === null || typeof sh.cells !== 'object' || Array.isArray(sh.cells)) bad('cells не того вида');
    const cells = new Map();
    for (const [addr, c] of Object.entries(sh.cells)) {
      const { row, col } = parseCell(addr, 'BAD_FILE');
      if (cellName({ row, col }) !== addr) bad(`адрес не канонический: ${addr}`);
      cells.set(addr, cellFromFile(c));
    }
    return { name: sh.name, cells };
  });
  const names = new Map();
  for (const [name, ref] of Object.entries(namesIn)) {
    if (ref === '#REF!') { names.set(name, null); continue; }
    if (typeof ref !== 'string') bad('ref имени не того вида');
    names.set(name, rectFromRefText(ref));
  }
  const state = { sheets, names };
  const book = new Book(options);
  book.state = state;
  book.rev = rev;
  book.engine.resetGraph();
  // значения берутся из файла: ничего не вычисляется
  for (let i = 0; i < sheets.length; i++) {
    for (const [addr, cell] of sheetsIn[i].cells ? Object.entries(sheetsIn[i].cells) : []) {
      if (cell.type === undefined || cell.value === undefined) continue;
      const v = valueOfStored(cell);
      if (v !== undefined) book.engine.values.set(cellKey(i, addr), v);
      void state;
    }
  }
  // история
  const h = history && typeof history === 'object' ? history : {};
  book.undoStack = (Array.isArray(h.undo) ? h.undo : []).map((e) => ({ ops: e.ops, before: stateIn(e.before), after: stateIn(e.after) }));
  book.redoStack = (Array.isArray(h.redo) ? h.redo : []).map((e) => ({ ops: e.ops, before: stateIn(e.before), after: stateIn(e.after) }));
  book.journal = Array.isArray(h.journal) ? h.journal.map((j) => ({ rev: j.rev, actions: j.actions })) : [];
  return book;
}

function cellFromFile(c) {
  if (c === null || typeof c !== 'object' || Array.isArray(c)) bad('ячейка не того вида');
  const { input, type, value } = c;
  if (typeof input !== 'string') bad('input не строка');
  if (input[0] === '=') {
    if (type !== 'error' && type !== 'empty' && type !== undefined) {
      // формула может хранить любой тип значения
    }
    let ast;
    try { ast = parse(input); } catch { bad(`формула не разбирается: ${input}`); }
    return { ast, text: print(ast) };
  }
  if (type === 'number') {
    if (typeof value !== 'string' || !DEC_RE.test(value)) bad('число не того вида');
    const n = toScaled(value);
    const parsed = parseInput(input);
    if (parsed.type !== 'number' || parsed.value !== n) bad('значение не соответствует входу');
    return { val: n };
  }
  if (type === 'text') {
    if (typeof value !== 'string') bad('текст не того вида');
    const parsed = parseInput(input);
    if (parsed.type !== 'text' || parsed.value !== value) bad('значение не соответствует входу');
    return { val: value };
  }
  if (type === 'bool') {
    if (typeof value !== 'boolean') bad('логическое не того вида');
    const parsed = parseInput(input);
    if (parsed.type !== 'bool' || parsed.value !== value) bad('значение не соответствует входу');
    return { val: value };
  }
  if (type === 'empty') {
    if (value !== null || input !== '') bad('пустое значение не того вида');
    return { val: '' };
  }
  bad(`тип значения не того вида: ${String(type)}`);
}

/** Значение ячейки из файла v2 (для memo): number/text/bool/error/empty. */
function valueOfStored(c) {
  if (typeof c.input === 'string' && c.input[0] === '=') {
    if (c.type === 'error') {
      if (typeof c.value !== 'string' || !(c.value in ERR)) bad('ошибка не того вида');
      return ERR[c.value];
    }
    if (c.type === 'number') return toScaled(c.value);
    if (c.type === 'text') return c.value;
    if (c.type === 'bool') return c.value;
    if (c.type === 'empty') return null;
    bad('тип значения не того вида');
  }
  return undefined; // не формула: значение — само содержимое
}

function rectFromRefText(ref) {
  const i = ref.lastIndexOf('!');
  if (i < 1) bad(`ref не того вида: ${ref}`);
  let sheet = ref.slice(0, i);
  if (sheet[0] === "'" && sheet.at(-1) === "'") sheet = sheet.slice(1, -1).replaceAll("''", "'");
  const body = ref.slice(i + 1).split(':');
  const a = parseCell(body[0], 'BAD_FILE');
  const b = parseCell(body[1] ?? body[0], 'BAD_FILE');
  return { sheet, r1: Math.min(a.row, b.row), r2: Math.max(a.row, b.row), c1: Math.min(a.col, b.col), c2: Math.max(a.col, b.col) };
}

// ---------------------------------------------------------------- версия 1

function bookFromV1(data, options) {
  const { sheets: sheetsIn, names: namesIn = {} } = data;
  if (!Array.isArray(sheetsIn) || sheetsIn.length === 0) bad('sheets не того вида');
  if (namesIn === null || typeof namesIn !== 'object' || Array.isArray(namesIn)) bad('names не того вида');
  const names0 = new Set(sheetsIn.map((s) => (s && typeof s.name === 'string' ? s.name : null)));
  const sheets = sheetsIn.map((sh) => {
    if (sh === null || typeof sh !== 'object' || typeof sh.name !== 'string') bad('лист не того вида');
    if (sh.cells === null || typeof sh.cells !== 'object' || Array.isArray(sh.cells)) bad('cells не того вида');
    const cells = new Map();
    for (const [addr, v] of Object.entries(sh.cells)) {
      const { row, col } = parseCell(addr, 'BAD_FILE');
      const canonicalAddr = cellName({ row, col });
      cells.set(canonicalAddr, v1Cell(v));
    }
    return { name: sh.name, cells };
  });
  const names = new Map();
  for (const [name, ref] of Object.entries(namesIn)) {
    if (typeof ref !== 'string') bad('ref имени не того вида');
    const rect = rectFromRefText(ref);
    names.set(name, names0.has(rect.sheet) ? rect : null);
  }
  const book = new Book(options);
  book.state = { sheets, names };
  book.rev = 0;
  book.journal = [];
  book.undoStack = [];
  book.redoStack = [];
  // формула, которую новый разбор не принимает, становится текстом = исходной строке
  return book;
}

/** Значение ячейки версии 1: число JSON, строка (формула с `=`, иначе текст), логическое. */
function v1Cell(v) {
  if (typeof v === 'boolean') return { val: v };
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) bad('число не того вида');
    const n = numberToScaled(v);
    if (n === null) bad('число не того вида');
    if (!inLimit(n)) bad('число вне предела');
    return { val: n };
  }
  if (typeof v === 'string') {
    if (v[0] === '=') {
      try {
        const ast = parse(v);
        return { ast, text: print(ast) };
      } catch {
        return { val: v }; // формула не разбирается -> текст = исходная строка
      }
    }
    return { val: v };
  }
  bad('значение ячейки не того вида');
}

