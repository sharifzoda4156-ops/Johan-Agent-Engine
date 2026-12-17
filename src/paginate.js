// Курсорная пагинация ленты: новые сверху (createdAt desc, при равенстве id desc).

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export class InvalidCursorError extends Error {}
export class InvalidLimitError extends Error {}

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;

// Ключ подписи курсоров живёт в пределах процесса: курсоры, выданные ранее, остаются валидными,
// а структурно корректный курсор с произвольными c и i без нашей подписи отвергается.
const CURSOR_KEY = randomBytes(32);

function signPayload(payload) {
  return createHmac('sha256', CURSOR_KEY).update(payload).digest('base64url');
}

export function encodeCursor(item) {
  const payload = Buffer.from(JSON.stringify({ c: item.createdAt, i: item.id })).toString('base64url');
  return `${payload}.${signPayload(payload)}`;
}

export function decodeCursor(cursor) {
  if (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(cursor)) {
    throw new InvalidCursorError('Invalid cursor');
  }
  const [payload, signature] = cursor.split('.');
  const buf = Buffer.from(payload, 'base64url');
  if (buf.toString('base64url') !== payload) {
    throw new InvalidCursorError('Invalid cursor');
  }
  const sigBuf = Buffer.from(signature, 'base64url');
  if (sigBuf.toString('base64url') !== signature) {
    throw new InvalidCursorError('Invalid cursor');
  }
  const expected = Buffer.from(signPayload(payload), 'base64url');
  if (sigBuf.length !== expected.length || !timingSafeEqual(sigBuf, expected)) {
    throw new InvalidCursorError('Invalid cursor');
  }
  let parsed;
  try {
    parsed = JSON.parse(buf.toString('utf8'));
  } catch {
    throw new InvalidCursorError('Invalid cursor');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new InvalidCursorError('Invalid cursor');
  }
  const keys = Object.keys(parsed);
  if (keys.length !== 2 || !Object.hasOwn(parsed, 'c') || !Object.hasOwn(parsed, 'i')) {
    throw new InvalidCursorError('Invalid cursor');
  }
  if (typeof parsed.c !== 'string' || typeof parsed.i !== 'string') {
    throw new InvalidCursorError('Invalid cursor');
  }
  return { c: parsed.c, i: parsed.i };
}

function compare(a, b) {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

export function parseLimit(raw) {
  if (raw === undefined) return DEFAULT_LIMIT;
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 1 || raw > MAX_LIMIT) {
      throw new InvalidLimitError('Invalid limit');
    }
    return raw;
  }
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new InvalidLimitError('Invalid limit');
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) {
    throw new InvalidLimitError('Invalid limit');
  }
  return n;
}

export function paginate(items, { limit = DEFAULT_LIMIT, cursor } = {}) {
  const safeLimit = parseLimit(limit);
  let rows = [...items].sort(compare);
  if (cursor !== undefined) {
    const after = decodeCursor(cursor);
    if (!rows.some((item) => item.createdAt === after.c && item.id === after.i)) {
      throw new InvalidCursorError('Invalid cursor');
    }
    rows = rows.filter(
      (item) => item.createdAt < after.c || (item.createdAt === after.c && item.id < after.i),
    );
  }
  const page = rows.slice(0, safeLimit);
  const nextCursor = rows.length > page.length ? encodeCursor(page[page.length - 1]) : null;
  return { items: page, nextCursor };
}
