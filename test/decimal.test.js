import { test } from 'node:test';
import assert from 'node:assert/strict';
import { div, formatDecimal as f, fromNumber, mul, parseDecimal as p, round } from '../src/decimal.js';

test('точная арифметика с 12 знаками', () => {
  assert.equal(f(p('0.1') + p('0.2')), '0.3');
  assert.equal(f(mul(p('0.000001'), p('0.0000005'))), '0.000000000001');
  assert.equal(f(mul(p('-0.000001'), p('0.0000005'))), '-0.000000000001');
  assert.equal(f(div(p('2'), p('3'))), '0.666666666667');
  assert.equal(f(div(p('-2'), p('3'))), '-0.666666666667');
  assert.equal(f(round(p('-2.5'), 0)), '-3');
  assert.equal(f(round(p('150'), -2)), '200');
});

test('разбор и обычная запись', () => {
  assert.equal(f(p('007.500')), '7.5');
  assert.equal(f(p('-0')), '0');
  assert.equal(f(p('1.0000000000005')), '1.000000000001');
  assert.equal(p('1e3'), undefined);
  assert.equal(p(' 5'), undefined);
  assert.equal(p('1000000000000000000'), null);
  assert.equal(p('999999999999999999.9999999999995'), null);
  assert.equal(f(p('999999999999999999.999999999999')), '999999999999999999.999999999999');
});

test('числа JSON', () => {
  assert.equal(f(fromNumber(1e-7)), '0.0000001');
  assert.equal(f(fromNumber(-1.5e-7)), '-0.00000015');
  assert.equal(f(fromNumber(5e-13)), '0.000000000001');
  assert.equal(f(fromNumber(4e-13)), '0');
  assert.equal(f(fromNumber(0.1)), '0.1');
  assert.equal(fromNumber(1e21), null);
  assert.equal(fromNumber(Infinity), null);
});
