import { AppError } from './errors.js';

const fail = (message) => { throw new AppError('VALIDATION', message); };

function text(value, name) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 64) fail(`${name}: ожидается строка`);
  return value;
}

function int(value, min, max, name) {
  if (!Number.isInteger(value) || value < min || value > max) fail(`${name}: ожидается целое от ${min} до ${max}`);
  return value;
}

function date(value, name) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
    fail(`${name}: ожидается дата YYYY-MM-DD`);
  }
  return value;
}

function list(value, name) {
  if (!Array.isArray(value) || value.length === 0) fail(`${name}: ожидается непустой список`);
  return value;
}

export function parseCommand(type, body) {
  if (!body || typeof body !== 'object') fail('ожидается объект');
  switch (type) {
    case 'receive':
      return {
        warehouse: text(body.warehouse, 'warehouse'),
        lines: list(body.lines, 'lines').map((l) => ({
          sku: text(l.sku, 'sku'),
          lot: text(l.lot, 'lot'),
          qty: int(l.qty, 1, 1_000_000, 'qty'),
          unitCost: int(l.unitCost, 0, 1_000_000_000, 'unitCost'),
          expires: date(l.expires, 'expires'),
        })),
      };
    case 'reserve':
      return {
        orderId: text(body.orderId, 'orderId'),
        ttl: int(body.ttl ?? 900, 1, 604_800, 'ttl'),
        warehouse: body.warehouse === undefined ? null : text(body.warehouse, 'warehouse'),
        lines: list(body.lines, 'lines').map((l) => ({ sku: text(l.sku, 'sku'), qty: int(l.qty, 1, 1_000_000, 'qty') })),
      };
    case 'ship':
    case 'cancel':
      return { orderId: text(body.orderId, 'orderId') };
    default:
      throw new AppError('NOT_FOUND', `неизвестная команда ${type}`);
  }
}
