import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const qsheet = (name) => {
  const ident = /^[\p{L}_][\p{L}\p{N}_]*$/u.test(name)
    && !/^[A-Za-z]{1,3}[0-9]+$/.test(name)
    && !/^(true|false)$/i.test(name);
  return ident ? name : `'${name.replaceAll("'", "''")}'`;
};

export const at = (sheet, cell = '') => `${qsheet(sheet)}!${cell}`;
export const set = (sheet, cell, input) => ({ op: 'set', at: at(sheet, cell), input });

export function colName(n) {
  let s = '';
  while (n > 0) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gb-spec-'));
}

export function tmpFile(name = 'book.json') {
  return path.join(tmpDir(), name);
}

export function cpCompare(a, b) {
  const A = [...a];
  const B = [...b];
  const n = Math.min(A.length, B.length);
  for (let i = 0; i < n; i++) {
    const x = A[i].codePointAt(0);
    const y = B[i].codePointAt(0);
    if (x !== y) return x - y;
  }
  return A.length - B.length;
}

export function canonical(value) {
  if (value === null) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const keys = Object.keys(value).sort(cpCompare);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}

export function cell(input, type, value) {
  return { input, type, value };
}

export function writeV2(file, { sheets, names = {}, rev = 0, history = {} }) {
  const doc = { v: 2, rev, sheets, names, history };
  fs.writeFileSync(file, `${canonical(doc)}\n`);
}

export function countOf(calls, key) {
  return calls.filter((c) => (Array.isArray(c) ? `${c[0]}!${c[1]}` : c) === key).length;
}
