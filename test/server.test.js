import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from '../src/server.js';

async function withServer(items, fn) {
  const server = createServer({ items });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const items = Array.from({ length: 5 }, (_, n) => ({
  id: `id-${n}`,
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString(),
}));

test('invalid limit returns 400 INVALID_LIMIT', async () => {
  await withServer(items, async (base) => {
    for (const raw of ['500', 'abc', '0', '1.5', '-1', '10abc', '']) {
      const res = await fetch(`${base}/items?limit=${raw}`);
      assert.equal(res.status, 400, `limit=${raw}`);
      const body = await res.json();
      assert.equal(body.error.code, 'INVALID_LIMIT', `limit=${raw}`);
    }
  });
});

test('invalid cursor returns 400 INVALID_CURSOR', async () => {
  await withServer(items, async (base) => {
    const ok = await (await fetch(`${base}/items?limit=2`)).json();
    const truncated = ok.nextCursor.slice(0, ok.nextCursor.length - 3);
    const forged = Buffer.from(JSON.stringify({ a: 1 })).toString('base64url');
    const structured = Buffer.from(JSON.stringify({ c: 'x', i: 'y' })).toString('base64url');
    for (const cursor of [truncated, '!!!', forged, structured, `${ok.nextCursor}=`]) {
      const res = await fetch(`${base}/items?limit=2&cursor=${encodeURIComponent(cursor)}`);
      assert.equal(res.status, 400, `cursor=${cursor}`);
      const body = await res.json();
      assert.equal(body.error.code, 'INVALID_CURSOR', `cursor=${cursor}`);
    }
  });
});

test('HTTP paging visits every item once and ends with null nextCursor', async () => {
  const createdAt = '2026-01-01T00:00:00.000Z';
  const batch = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, createdAt }));
  await withServer(batch, async (base) => {
    const seen = [];
    let cursor = null;
    do {
      const query = cursor ? `?limit=2&cursor=${encodeURIComponent(cursor)}` : '?limit=2';
      const res = await fetch(`${base}/items${query}`);
      assert.equal(res.status, 200);
      const body = await res.json();
      seen.push(...body.items.map((i) => i.id));
      cursor = body.nextCursor;
    } while (cursor);
    assert.deepEqual(seen, ['e', 'd', 'c', 'b', 'a']);
  });
});
