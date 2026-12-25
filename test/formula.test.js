import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, parseAddress, parseEntered, print } from '../src/formula.js';

const canon = (f) => print(parse(f));

test('канонический вид', () => {
  assert.equal(canon('= sum( b$3 : $a1 ) + 007.50 '), '=SUM($A1:B$3)+7.5');
  assert.equal(canon('=((1)) + -a1 & "a ""b"" c"'), '=((1))+-A1&"a ""b"" c"');
  assert.equal(canon("='Sheet1'!a1+'Мой лист'!A1:B2+'It''s'!C3+Лист2!A1"), "=Sheet1!A1+'Мой лист'!A1:B2+'It''s'!C3+Лист2!A1");
  assert.equal(canon("=true<>False+Rate+'A1'!B2+TRUE!A1"), "=TRUE<>FALSE+Rate+'A1'!B2+TRUE!A1");
  assert.equal(canon('=#REF!+1.0000000000004'), '=#REF!+1');
});

test('что не принимается', () => {
  for (const f of ['=1+', '=A0', '=A100001', '=AAA1', '=A1!B2', '=Мой лист!A1', '=1e3', '=.5', '=ROUND()', '=NOT(1,2)',
    '=1000000000000000000', '="a', '=A1(2)']) {
    assert.throws(() => parse(f), { code: 'BAD_FORMULA' }, f);
  }
});

test('пределы: 64 уровня и 8192 символа', () => {
  const nested = (n) => `=${'('.repeat(n)}1${')'.repeat(n)}`;
  assert.ok(parse(nested(64)));
  assert.throws(() => parse(nested(65)), { code: 'BAD_FORMULA' });
  assert.ok(parse(`=${'-'.repeat(64)}1`));
  assert.throws(() => parse(`=${'-'.repeat(65)}1`), { code: 'BAD_FORMULA' });
  assert.ok(parseEntered(`=1${'+1'.repeat(4095)}`));
  assert.throws(() => parseEntered(`=10${'+1'.repeat(4095)}`), { code: 'BAD_FORMULA' });
});

test('адреса операций', () => {
  assert.equal(parseAddress('Sheet1!b2').a.c, 2);
  assert.equal(parseAddress("'Мой лист'!C3:A1").a.c, 1);
  for (const bad of ['A1', 'Sheet1!$A$1', 'Мой лист!A1', 'Sheet1!', 'Sheet1!AAA1']) assert.equal(parseAddress(bad), null, bad);
});
