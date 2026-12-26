// Рекурсивный спуск с n-арными цепочками одного приоритета.
import { BookError } from './errors.js';
import { tokenize } from './lexer.js';
import { formatSheetName, isIdentifier } from './address.js';
import { formatNumber } from './numbers.js';

export const MAX_FORMULA_CHARS = 8192;
export const MAX_DEPTH = 64;

export const ARITY = {
  SUM: [1, Infinity],
  MIN: [1, Infinity],
  MAX: [1, Infinity],
  AVERAGE: [1, Infinity],
  COUNT: [1, Infinity],
  CONCAT: [1, Infinity],
  AND: [1, Infinity],
  OR: [1, Infinity],
  IF: [2, 3],
  IFERROR: [2, 2],
  NOT: [1, 1],
  ROUND: [1, 2],
  ABS: [1, 1],
  LEN: [1, 1],
  SUMIF: [2, 3],
  MATCH: [2, 2],
  INDEX: [2, 3],
};

export function normalizeRange(sheet, a, b) {
  let colFrom;
  let colTo;
  if (a.col < b.col) {
    colFrom = { col: a.col, colAbs: a.colAbs };
    colTo = { col: b.col, colAbs: b.colAbs };
  } else if (a.col > b.col) {
    colFrom = { col: b.col, colAbs: b.colAbs };
    colTo = { col: a.col, colAbs: a.colAbs };
  } else if (a.row <= b.row) {
    colFrom = { col: a.col, colAbs: a.colAbs };
    colTo = { col: b.col, colAbs: b.colAbs };
  } else {
    colFrom = { col: b.col, colAbs: b.colAbs };
    colTo = { col: a.col, colAbs: a.colAbs };
  }
  let rowFrom;
  let rowTo;
  if (a.row < b.row) {
    rowFrom = { row: a.row, rowAbs: a.rowAbs };
    rowTo = { row: b.row, rowAbs: b.rowAbs };
  } else if (a.row > b.row) {
    rowFrom = { row: b.row, rowAbs: b.rowAbs };
    rowTo = { row: a.row, rowAbs: a.rowAbs };
  } else if (a.col <= b.col) {
    rowFrom = { row: a.row, rowAbs: a.rowAbs };
    rowTo = { row: b.row, rowAbs: b.rowAbs };
  } else {
    rowFrom = { row: b.row, rowAbs: b.rowAbs };
    rowTo = { row: a.row, rowAbs: a.rowAbs };
  }
  return {
    type: 'range',
    sheet,
    from: {
      row: rowFrom.row, col: colFrom.col, rowAbs: rowFrom.rowAbs, colAbs: colFrom.colAbs,
    },
    to: {
      row: rowTo.row, col: colTo.col, rowAbs: rowTo.rowAbs, colAbs: colTo.colAbs,
    },
  };
}

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
  }

  get token() {
    return this.tokens[this.pos] ?? { type: 'end', value: '' };
  }

  isSymbol(value) {
    return this.token.type === 'symbol' && this.token.value === value;
  }

  eat(value) {
    if (!this.isSymbol(value)) throw new BookError('BAD_FORMULA', `ожидалось «${value}»`);
    this.pos++;
  }

  chain(ops, next, depth) {
    const args = [next.call(this, depth)];
    const symbols = [];
    while (this.token.type === 'symbol' && ops.includes(this.token.value)) {
      symbols.push(this.token.value);
      this.pos++;
      args.push(next.call(this, depth));
    }
    if (symbols.length === 0) return args[0];
    return { type: 'chain', ops: symbols, args };
  }

  comparison(depth) {
    return this.chain(['=', '<>', '<', '<=', '>', '>='], this.concat, depth);
  }

  concat(depth) {
    return this.chain(['&'], this.sum, depth);
  }

  sum(depth) {
    return this.chain(['+', '-'], this.product, depth);
  }

  product(depth) {
    return this.chain(['*', '/'], this.unary, depth);
  }

  unary(depth) {
    if (this.isSymbol('-') || this.isSymbol('+')) {
      if (depth + 1 > MAX_DEPTH) throw new BookError('BAD_FORMULA', 'слишком глубокая формула');
      const op = this.token.value;
      this.pos++;
      return { type: 'unary', op, arg: this.unary(depth + 1) };
    }
    return this.primary(depth);
  }

  cellToken() {
    if (this.token.type !== 'cell') throw new BookError('BAD_FORMULA', 'ожидался адрес');
    const t = this.token;
    this.pos++;
    return {
      row: t.row, col: t.col, colAbs: t.colAbs, rowAbs: t.rowAbs,
    };
  }

  reference(sheet) {
    const from = this.cellToken();
    if (!this.isSymbol(':')) {
      return {
        type: 'ref', sheet, row: from.row, col: from.col, colAbs: from.colAbs, rowAbs: from.rowAbs,
      };
    }
    this.pos++;
    const to = this.cellToken();
    return normalizeRange(sheet, from, to);
  }

  call(name, depth) {
    if (depth + 1 > MAX_DEPTH) throw new BookError('BAD_FORMULA', 'слишком глубокая формула');
    this.eat('(');
    const args = [];
    if (!this.isSymbol(')')) {
      args.push(this.comparison(depth + 1));
      while (this.isSymbol(',')) {
        this.pos++;
        args.push(this.comparison(depth + 1));
      }
    }
    this.eat(')');
    const range = ARITY[name];
    if (range && (args.length < range[0] || args.length > range[1])) {
      throw new BookError('BAD_FORMULA', `неверное число аргументов ${name}`);
    }
    return { type: 'call', name, args };
  }

  primary(depth) {
    const t = this.token;
    if (t.type === 'number') {
      this.pos++;
      return { type: 'literal', value: t.value };
    }
    if (t.type === 'string') {
      this.pos++;
      return { type: 'literal', value: t.value };
    }
    if (t.type === 'error') {
      this.pos++;
      return { type: 'error', code: t.value };
    }
    if (t.type === 'sheet') {
      this.pos++;
      return this.reference(t.value);
    }
    if (t.type === 'cell') {
      return this.reference(null);
    }
    if (t.type === 'word') {
      this.pos++;
      if (this.isSymbol('(')) return this.call(t.value.toUpperCase(), depth);
      const up = t.value.toUpperCase();
      if (up === 'TRUE') return { type: 'literal', value: true };
      if (up === 'FALSE') return { type: 'literal', value: false };
      if (!isIdentifier(t.value)) throw new BookError('BAD_FORMULA', 'неверное имя');
      return { type: 'name', name: t.value };
    }
    if (this.isSymbol('(')) {
      if (depth + 1 > MAX_DEPTH) throw new BookError('BAD_FORMULA', 'слишком глубокая формула');
      this.pos++;
      const inner = this.comparison(depth + 1);
      this.eat(')');
      return { type: 'group', inner };
    }
    throw new BookError('BAD_FORMULA', t.type === 'end' ? 'формула оборвана' : `неожиданное «${t.value}»`);
  }
}

export function parse(formula) {
  if (typeof formula !== 'string' || !formula.startsWith('=')) {
    throw new BookError('BAD_FORMULA', 'формула должна начинаться с =');
  }
  if ([...formula].length > MAX_FORMULA_CHARS) {
    throw new BookError('BAD_FORMULA', 'формула слишком длинная');
  }
  const tokens = tokenize(formula.slice(1));
  if (!tokens.length) throw new BookError('BAD_FORMULA', 'пустая формула');
  const parser = new Parser(tokens);
  const tree = parser.comparison(0);
  if (parser.token.type !== 'end') throw new BookError('BAD_FORMULA', 'лишнее в конце формулы');
  return tree;
}

function colNameOf(col) {
  let s = '';
  let n = col;
  while (n > 0) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function formatCell(cell) {
  return `${cell.colAbs ? '$' : ''}${colNameOf(cell.col)}${cell.rowAbs ? '$' : ''}${cell.row}`;
}

export function formatNode(node) {
  switch (node.type) {
    case 'literal':
      if (typeof node.value === 'bigint') return formatNumber(node.value);
      if (typeof node.value === 'string') return `"${node.value.replaceAll('"', '""')}"`;
      return node.value ? 'TRUE' : 'FALSE';
    case 'error':
      return '#REF!';
    case 'ref': {
      const head = node.sheet === null ? '' : `${formatSheetName(node.sheet)}!`;
      return `${head}${formatCell(node)}`;
    }
    case 'range': {
      const head = node.sheet === null ? '' : `${formatSheetName(node.sheet)}!`;
      return `${head}${formatCell(node.from)}:${formatCell(node.to)}`;
    }
    case 'name':
      return node.name;
    case 'group':
      return `(${formatNode(node.inner)})`;
    case 'unary':
      return `${node.op}${formatNode(node.arg)}`;
    case 'chain': {
      let out = formatNode(node.args[0]);
      for (let i = 0; i < node.ops.length; i++) out += `${node.ops[i]}${formatNode(node.args[i + 1])}`;
      return out;
    }
    case 'call':
      return `${node.name}(${node.args.map(formatNode).join(',')})`;
    default:
      throw new Error(`неизвестный узел ${node.type}`);
  }
}

export function formatFormula(ast) {
  return `=${formatNode(ast)}`;
}
