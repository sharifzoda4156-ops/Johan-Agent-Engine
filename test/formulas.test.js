import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';
import { parse, print } from '../src/parser.js';

const set = (at, input) => ({ op: 'set', at: 'Sheet1!' + at, input });
test('canonical formulas keep parentheses, quoted text and coordinate locks', () => {
  assert.equal(print(parse(`= sum('Лист'!b$3:$a01, ("A5 ""ok"""), +01.200)`)),
    'SUM(Лист!$A1:B$3,("A5 ""ok"""),+1.2)');
  assert.throws(() => parse('=INDEX(A1)'), { code: 'BAD_FORMULA' });
  assert.throws(() => parse('=AAA1'), { code: 'BAD_FORMULA' });
  assert.throws(() => parse('=' + '-'.repeat(65) + '1'), { code: 'BAD_FORMULA' });
  assert.doesNotThrow(() => parse('=' + Array(4000).fill('1').join('+')));
});

test('fixed decimals round ties away from zero and aggregate before checking the limit', () => {
  const book = createBook();
  book.apply([
    set('A1', '=0.1+0.2'), set('A2', '=ROUND(-2.5)'), set('A3', '=SUM(999999999999999999,2,-2)'),
    set('A4', '=999999999999999999+1'), set('A5', '="x"+1/0'), set('A6', '=COUNT(A1:A5,1/0,TRUE)'),
    set('B1', '5'), set('B2', '8'), set('C1', '3'), set('C2', '4'),
    set('D1', '=SUMIF(B1:B2,">5",C1:C2)'), set('D2', '=MATCH(8,B1:B2)'), set('D3', '=INDEX(B1:C2,2,2)'),
  ]);
  assert.deepEqual(book.cells('Sheet1').filter(({ at }) => /^[AD]/.test(at)).map(({ text }) => text),
    ['0.3', '4', '-3', '2', '999999999999999999', '4', '#NUM!', '#DIV/0!', '3']);
});
