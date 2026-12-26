#!/usr/bin/env node
const fs = require('node:fs');

const FILE = 'notes.json';
const notes = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : [];
const [command, ...rest] = process.argv.slice(2);

if (command === 'add' && rest.length) {
  notes.push(rest.join(' '));
  fs.writeFileSync(FILE, JSON.stringify(notes, null, 2));
} else if (command === 'list') {
  notes.forEach((note, i) => console.log(`${i + 1}. ${note}`));
} else {
  console.error('usage: notes add <text> | notes list');
  process.exitCode = 1;
}
