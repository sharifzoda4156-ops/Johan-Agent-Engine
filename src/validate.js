import { AppError } from './errors.js';

const fail = (message) => {
  throw new AppError('VALIDATION', message);
};

export const COMMANDS = ['receive', 'reserve', 'ship', 'cancel', 'return', 'adjust', 'transfer'];

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

/** Необязательное поле: отсутствие и null — одно и то же. */
function optional(obj, key) {
  return has(obj, key) && obj[key] !== null ? obj[key] : undefined;
}

function onlyFields(obj, allowed, where) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) fail(`${where}: лишнее поле ${key}`);
  }
}

function text(value, name, max = 64) {
  if (typeof value !== 'string') fail(`${name}: ожидается строка`);
  if (!value.isWellFormed()) fail(`${name}: одиночный суррогат`);
  // Длина — в символах Unicode (кодовых точках), а не в UTF-16 единицах.
  let length = 0;
  for (const ch of value) {
    if (ch.codePointAt(0) <= 0x1f) fail(`${name}: управляющий символ`);
    length += 1;
  }
  if (length === 0 || length > max) fail(`${name}: длина от 1 до ${max}`);
  return value;
}

function int(value, min, max, name) {
  if (!Number.isInteger(value) || value < min || value > max) {
    fail(`${name}: ожидается целое от ${min} до ${max}`);
  }
  return value;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function date(value, name) {
  if (value === undefined) return null;
  if (typeof value !== 'string') fail(`${name}: ожидается дата YYYY-MM-DD`);
  const m = DATE_RE.exec(value);
  if (!m) fail(`${name}: ожидается дата YYYY-MM-DD`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) {
    fail(`${name}: такой даты нет`);
  }
  if (y < 1970) fail(`${name}: дата раньше 1970-01-01`);
  return value;
}

function list(value, name) {
  if (!Array.isArray(value) || value.length === 0) fail(`${name}: ожидается непустой список`);
  return value;
}

function obj(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${name}: ожидается объект`);
  return value;
}

/** Повторы одного sku складываются, порядок — по первому появлению. */
function mergeLines(lines) {
  const order = [];
  const map = new Map();
  for (const { sku, qty } of lines) {
    if (map.has(sku)) map.set(sku, map.get(sku) + qty);
    else {
      map.set(sku, qty);
      order.push(sku);
    }
  }
  return order.map((sku) => ({ sku, qty: map.get(sku) }));
}

export function parseCommand(type, body) {
  if (!COMMANDS.includes(type)) throw new AppError('NOT_FOUND', `неизвестная команда ${type}`);
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail('ожидается объект');
  switch (type) {
  case 'receive': {
    onlyFields(body, ['warehouse', 'freight', 'lines'], 'receive');
    const freight = optional(body, 'freight') ?? 0;
    int(freight, 0, 1_000_000_000_000, 'freight');
    return {
      warehouse: text(body.warehouse, 'warehouse'),
      freight,
      lines: list(body.lines, 'lines').map((raw, i) => {
        const l = obj(raw, `lines[${i}]`);
        onlyFields(l, ['sku', 'lot', 'qty', 'unitCost', 'expires'], `lines[${i}]`);
        return {
          sku: text(l.sku, 'sku'),
          lot: text(l.lot, 'lot'),
          qty: int(l.qty, 1, 1_000_000, 'qty'),
          unitCost: int(l.unitCost, 0, 1_000_000_000, 'unitCost'),
          expires: date(optional(l, 'expires'), 'expires'),
        };
      }),
    };
  }
  case 'reserve': {
    onlyFields(body, ['orderId', 'ttl', 'warehouse', 'lines'], 'reserve');
    const ttl = optional(body, 'ttl') ?? 900;
    int(ttl, 1, 604_800, 'ttl');
    const warehouse = optional(body, 'warehouse');
    return {
      orderId: text(body.orderId, 'orderId'),
      ttl,
      warehouse: warehouse === undefined ? null : text(warehouse, 'warehouse'),
      lines: mergeLines(list(body.lines, 'lines').map((raw, i) => {
        const l = obj(raw, `lines[${i}]`);
        onlyFields(l, ['sku', 'qty'], `lines[${i}]`);
        return { sku: text(l.sku, 'sku'), qty: int(l.qty, 1, 1_000_000, 'qty') };
      })),
    };
  }
  case 'ship': {
    onlyFields(body, ['orderId', 'lines'], 'ship');
    const raw = optional(body, 'lines');
    const lines = raw === undefined
      ? null
      : mergeLines(list(raw, 'lines').map((row, i) => {
        const l = obj(row, `lines[${i}]`);
        onlyFields(l, ['sku', 'qty'], `lines[${i}]`);
        return { sku: text(l.sku, 'sku'), qty: int(l.qty, 1, 1_000_000, 'qty') };
      }));
    return { orderId: text(body.orderId, 'orderId'), lines };
  }
  case 'cancel': {
    onlyFields(body, ['orderId'], 'cancel');
    return { orderId: text(body.orderId, 'orderId') };
  }
  case 'return': {
    onlyFields(body, ['orderId', 'lines'], 'return');
    return {
      orderId: text(body.orderId, 'orderId'),
      lines: mergeLines(list(body.lines, 'lines').map((raw, i) => {
        const l = obj(raw, `lines[${i}]`);
        onlyFields(l, ['sku', 'qty'], `lines[${i}]`);
        return { sku: text(l.sku, 'sku'), qty: int(l.qty, 1, 1_000_000, 'qty') };
      })),
    };
  }
  case 'adjust': {
    onlyFields(body, ['warehouse', 'sku', 'lot', 'delta', 'reason'], 'adjust');
    const delta = int(body.delta, -1_000_000, 1_000_000, 'delta');
    if (delta === 0) fail('delta: не может быть нулём');
    return {
      warehouse: text(body.warehouse, 'warehouse'),
      sku: text(body.sku, 'sku'),
      lot: text(body.lot, 'lot'),
      delta,
      reason: text(body.reason, 'reason', 200),
    };
  }
  case 'transfer': {
    onlyFields(body, ['from', 'to', 'sku', 'qty'], 'transfer');
    const from = text(body.from, 'from');
    const to = text(body.to, 'to');
    if (from === to) fail('from и to не могут совпадать');
    return { from, to, sku: text(body.sku, 'sku'), qty: int(body.qty, 1, 1_000_000, 'qty') };
  }
  default:
    throw new AppError('NOT_FOUND', `неизвестная команда ${type}`);
  }
}

/** Проверка ключа идемпотентности. */
export function parseKey(key) {
  if (key === undefined || key === null) return null;
  if (typeof key !== 'string') fail('ключ: ожидается строка');
  return text(key, 'ключ', 200);
}

/** asOf отчётов: целое >= 0 или null (текущее время команды). */
export function parseAsOf(value) {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < 0) fail('asOf: ожидается целое >= 0');
  return value;
}

export function parseEventsQuery({ after, limit } = {}) {
  const a = after === undefined || after === null ? 0 : after;
  if (!Number.isInteger(a) || a < 0) fail('after: ожидается целое >= 0');
  const l = limit === undefined || limit === null ? 100 : limit;
  if (!Number.isInteger(l) || l < 1 || l > 1000) fail('limit: ожидается целое от 1 до 1000');
  return { after: a, limit: l };
}
