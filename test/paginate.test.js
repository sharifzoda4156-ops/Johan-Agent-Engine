import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  paginate,
  parseLimit,
  encodeCursor,
  decodeCursor,
  InvalidCursorError,
  InvalidLimitError,
} from '../src/paginate.js';

const items = Array.from({ length: 5 }, (_, n) => ({
  id: `id-${n}`,
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString(),
}));

test('first page is newest first', () => {
  const { items: page, nextCursor } = paginate([...items], { limit: 2 });
  assert.deepEqual(page.map((i) => i.id), ['id-4', 'id-3']);
  assert.ok(nextCursor);
});

test('cursor continues the feed', () => {
  const first = paginate([...items], { limit: 2 });
  const second = paginate([...items], { limit: 2, cursor: first.nextCursor });
  assert.deepEqual(second.items.map((i) => i.id), ['id-2', 'id-1']);
});

test('paging through items with equal createdAt visits every item once', () => {
  const createdAt = '2026-01-01T00:00:00.000Z';
  const batch = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, createdAt }));
  const seen = [];
  let cursor;
  do {
    const res = paginate(batch, { limit: 2, cursor });
    seen.push(...res.items.map((i) => i.id));
    cursor = res.nextCursor;
  } while (cursor);
  assert.deepEqual(seen, ['e', 'd', 'c', 'b', 'a']);
});

test('nextCursor is null when no items remain after the page', () => {
  const four = items.slice(0, 4);
  const first = paginate(four, { limit: 2 });
  assert.ok(first.nextCursor);
  const second = paginate(four, { limit: 2, cursor: first.nextCursor });
  assert.deepEqual(second.items.map((i) => i.id), ['id-1', 'id-0']);
  assert.equal(second.nextCursor, null);
});

test('limit must be an integer from 1 to 100', () => {
  assert.equal(parseLimit(undefined), 20);
  assert.equal(parseLimit('10'), 10);
  assert.equal(parseLimit('100'), 100);
  for (const bad of ['500', 'abc', '0', '1.5', '-1', '10abc', '']) {
    assert.throws(() => parseLimit(bad), InvalidLimitError);
  }
  assert.throws(() => paginate(items, { limit: 0 }), InvalidLimitError);
  assert.throws(() => paginate(items, { limit: 101 }), InvalidLimitError);
  assert.throws(() => paginate(items, { limit: 1.5 }), InvalidLimitError);
  assert.equal(paginate(items).items.length, 5);
});

test('broken or forged cursor throws InvalidCursorError', () => {
  const { nextCursor } = paginate(items, { limit: 2 });
  const truncated = nextCursor.slice(0, nextCursor.length - 3);
  const forged = Buffer.from(JSON.stringify({ a: 1 })).toString('base64url');
  for (const bad of [truncated, '!!!', `${forged}=`, `${nextCursor} `, forged]) {
    assert.throws(() => paginate(items, { limit: 2, cursor: bad }), InvalidCursorError);
    assert.throws(() => decodeCursor(bad), InvalidCursorError);
  }
  const nonStrings = Buffer.from(JSON.stringify({ c: 1, i: 'id' })).toString('base64url');
  assert.throws(() => decodeCursor(nonStrings), InvalidCursorError);
});

test('structurally valid but unsigned or tampered cursor is rejected', () => {
  const { nextCursor } = paginate(items, { limit: 2 });
  const payload = Buffer.from(JSON.stringify({ c: 'x', i: 'y' })).toString('base64url');
  const tamperedSig = nextCursor.slice(0, -1) + (nextCursor.endsWith('A') ? 'B' : 'A');
  for (const bad of [payload, `${payload}.${'A'.repeat(43)}`, tamperedSig]) {
    assert.throws(() => decodeCursor(bad), InvalidCursorError);
    assert.throws(() => paginate(items, { limit: 2, cursor: bad }), InvalidCursorError);
  }
  const unknownItem = encodeCursor({ createdAt: '1999-01-01T00:00:00.000Z', id: 'x' });
  assert.throws(() => paginate(items, { limit: 2, cursor: unknownItem }), InvalidCursorError);
});

test('paginate does not mutate the input array', () => {
  const source = items.map((item) => ({ ...item }));
  const snapshot = [...source];
  paginate(source, { limit: 2 });
  assert.deepEqual(source, snapshot);
  assert.notEqual(paginate(source, { limit: 2 }).items, source);
  assert.equal(encodeCursor(source[0]), encodeCursor({ createdAt: source[0].createdAt, id: source[0].id }));
});
