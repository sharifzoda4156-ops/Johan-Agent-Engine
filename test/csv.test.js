import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';
import { toCsv } from '../src/csv.js';

test('CSV quotes commas, newlines and embedded quotes', () => {
  const book = createBook();
  book.apply({ op: 'set', at: 'Sheet1!A1', input: 'a,"b"\nc' });
  assert.equal(toCsv(book, 'Sheet1'), '"a,""b""\nc"\n');
});
