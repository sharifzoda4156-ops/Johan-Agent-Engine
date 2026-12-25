import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, print } from '../src/formula.js';
import { copied, invertChange, rewrite } from '../src/refs.js';

const apply = (f, change, host = 'S', newHost = host) => print(rewrite(parse(f), host, newHost, change).tree);
const rows = (kind, at, count = 1, sheet = 'S') => [kind, 'r', sheet, at, count];

test('вставка: диапазон растёт только изнутри', () => {
  assert.equal(apply('=SUM(A2:A4)', rows('ins', 2)), '=SUM(A3:A5)');
  assert.equal(apply('=SUM(A2:A4)', rows('ins', 4)), '=SUM(A2:A5)');
  assert.equal(apply('=SUM(A2:A4)', rows('ins', 5)), '=SUM(A2:A4)');
  assert.equal(apply('=$A$5+"A5"+Other!A5', rows('ins', 1, 2)), '=$A$7+"A5"+Other!A5');
  assert.equal(apply('=A100000+SUM(A99999:A100000)', rows('ins', 1)), '=#REF!+SUM(A100000:A100000)');
});

test('удаление: диапазон сжимается', () => {
  assert.equal(apply('=SUM(A2:A6)+A3', rows('del', 1, 3)), '=SUM(A1:A3)+#REF!');
  assert.equal(apply('=SUM(A2:A6)', rows('del', 5, 9)), '=SUM(A2:A4)');
  assert.equal(apply('=SUM(A2:A3)+Other!A2', rows('del', 2, 2, 'Other')), '=SUM(A2:A3)+#REF!');
  assert.equal(apply('=SUM(B1:D1)', ['del', 'c', 'S', 3, 1]), '=SUM(B1:C1)');
});

test('перенос', () => {
  const move = ['mv', 'S', 1, 1, 2, 1, 'S', 5, 3];
  assert.equal(apply('=A1+SUM(A1:A2)+SUM(A1:A3)+C5+SUM(C5:C7)', move), '=C5+SUM(C5:C6)+SUM(A1:A3)+#REF!+SUM(C5:C7)');
  const away = ['mv', 'S', 1, 1, 1, 1, 'T', 1, 1];
  assert.equal(apply('=A1+S!A1+B1', away), '=T!A1+T!A1+B1');
  assert.equal(apply('=A1+B1', away, 'S', 'T'), '=A1+S!B1');
  assert.equal(apply('=C9+E5', ['mv', 'S', 1, 1, 1, 1, 'S', 9, 3], 'S'), '=#REF!+E5');
  assert.deepEqual(invertChange(invertChange(move)), move);
});

test('копирование', () => {
  assert.equal(print(copied(parse('=A1+$B$2+C$3'), 2, 1)), '=B3+$B$2+D$3');
  assert.equal(print(copied(parse('=A1+SUM(A1:B2)'), -1, 0)), '=#REF!+SUM(#REF!)');
  assert.equal(print(copied(parse('=SUM(A1:A$3)'), 4, 0)), '=SUM(A$3:A5)');
});
