import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/book.js';
import { set } from './spec-helpers.js';

const d = (b, cell, input) => {
  b.apply(set('Sheet1', cell, input));
  return b.display(`Sheet1!${cell}`);
};

test('0.1+0.2 равно 0.3', () => {
  const b = createBook();
  assert.equal(d(b, 'A1', '=0.1+0.2'), '0.3');
  assert.equal(b.get('Sheet1!A1').value, '0.3');
});

test('округление результата операции до 12 знаков', () => {
  const b = createBook();
  assert.equal(d(b, 'A1', '=1/3'), '0.333333333333');
  assert.equal(d(b, 'A2', '=2/3'), '0.666666666667');
  assert.equal(d(b, 'A3', '=(1/3)*3'), '0.999999999999');
});

test('половина округляется от нуля (деление)', () => {
  const b = createBook();
  assert.equal(d(b, 'A1', '=1/2000000000000'), '0.000000000001');
  assert.equal(d(b, 'A2', '=-1/2000000000000'), '-0.000000000001');
});

test('обычная запись без экспоненты, лишних нулей и -0', () => {
  const b = createBook();
  assert.equal(d(b, 'A1', '=1000000000000'), '1000000000000');
  assert.equal(d(b, 'A2', '=0.000001'), '0.000001');
  assert.equal(d(b, 'A3', '=-2.5'), '-2.5');
  assert.equal(d(b, 'A4', '=-0'), '0');
  assert.equal(d(b, 'A5', '=1/1000000000000'), '0.000000000001');
  assert.equal(d(b, 'A6', '=1.500'), '1.5');
});

test('результат вне предела — #NUM!, на границе допустим', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '999999999999999999'),
    set('Sheet1', 'A2', '1'),
  ]);
  assert.equal(b.display('Sheet1!A1'), '999999999999999999');
  b.apply(set('Sheet1', 'B1', '=A1+A2'));
  assert.equal(b.display('Sheet1!B1'), '#NUM!');
  b.apply(set('Sheet1', 'B2', '=1000000000*1000000000'));
  assert.equal(b.display('Sheet1!B2'), '#NUM!');
  b.apply(set('Sheet1', 'B3', '=-999999999999999999-1'));
  assert.equal(b.display('Sheet1!B3'), '#NUM!');
});

test('деление на ноль — #DIV/0!', () => {
  const b = createBook();
  assert.equal(d(b, 'A1', '=1/0'), '#DIV/0!');
  assert.equal(d(b, 'A2', '=0/0'), '#DIV/0!');
  assert.equal(d(b, 'A3', '=1/A5'), '#DIV/0!');
});

test('SUM складывает точно и проверяет и округляет только итог', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '999999999999999999'),
    set('Sheet1', 'A2', '1'),
    set('Sheet1', 'A3', '-1'),
  ]);
  assert.equal(d(b, 'B1', '=SUM(A1:A3)'), '999999999999999999');
  assert.equal(d(b, 'B2', '=A1+A2'), '#NUM!');
});

test('AVERAGE складывает точно до деления', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '999999999999999999'),
    set('Sheet1', 'A2', '-999999999999999998'),
  ]);
  assert.equal(d(b, 'B1', '=AVERAGE(A1:A2)'), '0.5');
});

test('пустая строка очищает ячейку', () => {
  const b = createBook();
  b.apply(set('Sheet1', 'A1', '5'));
  b.apply(set('Sheet1', 'A1', ''));
  assert.deepEqual(b.get('Sheet1!A1'), { input: '', type: 'empty', value: null });
});

test('апостроф в начале даёт текст после него, каким бы он ни был', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', "'123"),
    set('Sheet1', 'A2', "'=1+1"),
    set('Sheet1', 'A3', "''abc"),
    set('Sheet1', 'A4', "'"),
  ]);
  assert.equal(b.get('Sheet1!A1').type, 'text');
  assert.equal(b.get('Sheet1!A1').value, '123');
  assert.equal(b.get('Sheet1!A2').type, 'text');
  assert.equal(b.get('Sheet1!A2').value, '=1+1');
  assert.equal(b.get('Sheet1!A3').value, "'abc");
  assert.equal(b.get('Sheet1!A4').type, 'text');
  assert.equal(b.get('Sheet1!A4').value, '');
});

test('числовой ввод: знак, дробь, лишние знаки округляются', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', '12'),
    set('Sheet1', 'A2', '+12'),
    set('Sheet1', 'A3', '-12.50'),
    set('Sheet1', 'A4', '007'),
    set('Sheet1', 'A5', '1.2345678901235'),
    set('Sheet1', 'A6', '-0.0000000000005'),
    set('Sheet1', 'A7', '0.0000000000004'),
  ]);
  assert.deepEqual(b.get('Sheet1!A1'), { input: '12', type: 'number', value: '12' });
  assert.deepEqual(b.get('Sheet1!A2'), { input: '+12', type: 'number', value: '12' });
  assert.deepEqual(b.get('Sheet1!A3'), { input: '-12.50', type: 'number', value: '-12.5' });
  assert.deepEqual(b.get('Sheet1!A4'), { input: '007', type: 'number', value: '7' });
  assert.equal(b.get('Sheet1!A5').value, '1.234567890124');
  assert.equal(b.get('Sheet1!A6').value, '-0.000000000001');
  assert.equal(b.get('Sheet1!A7').value, '0');
});

test('число вне предела при вводе — VALIDATION', () => {
  const b = createBook();
  for (const bad of ['1000000000000000000', '-1000000000000000000', '1000000000000000000.5']) {
    assert.throws(() => b.apply(set('Sheet1', 'A1', bad)), (e) => e.code === 'VALIDATION');
  }
  assert.equal(b.get('Sheet1!A1').type, 'empty');
});

test('числовой ввод -0 и +0 даёт обычный ноль', () => {
  const b = createBook();
  b.apply([set('Sheet1', 'A1', '-0'), set('Sheet1', 'A2', '+0')]);
  assert.deepEqual(b.get('Sheet1!A1'), { input: '-0', type: 'number', value: '0' });
  assert.equal(b.get('Sheet1!A2').value, '0');
});

test('true и false в любом регистре — логическое', () => {
  const b = createBook();
  b.apply([
    set('Sheet1', 'A1', 'true'),
    set('Sheet1', 'A2', 'TRUE'),
    set('Sheet1', 'A3', 'TrUe'),
    set('Sheet1', 'A4', 'FALSE'),
  ]);
  assert.deepEqual(b.get('Sheet1!A1'), { input: 'true', type: 'bool', value: true });
  assert.equal(b.get('Sheet1!A2').value, true);
  assert.deepEqual(b.get('Sheet1!A3'), { input: 'TrUe', type: 'bool', value: true });
  assert.equal(b.get('Sheet1!A4').value, false);
});

test('всё остальное — текст как есть', () => {
  const b = createBook();
  const inputs = ['1e3', ' 5', '5 ', '.5', '12.', '--5', '+', '1,5'];
  inputs.forEach((input, i) => b.apply(set('Sheet1', `A${i + 1}`, input)));
  inputs.forEach((input, i) => {
    const g = b.get(`Sheet1!A${i + 1}`);
    assert.equal(g.type, 'text', `ввод ${JSON.stringify(input)}`);
    assert.equal(g.value, input);
    assert.equal(g.input, input);
  });
});
