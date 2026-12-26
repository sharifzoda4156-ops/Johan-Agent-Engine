#!/usr/bin/env node
const fs = require('node:fs');

const FILE = 'contacts.json';
const contacts = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : [];
const [command, name, phone] = process.argv.slice(2);

if (command === 'add' && name && phone) {
  contacts.push({ name, phone });
  fs.writeFileSync(FILE, JSON.stringify(contacts, null, 2));
} else if (command === 'list') {
  contacts.forEach((c) => console.log(`${c.name}: ${c.phone}`));
} else {
  console.error('usage: contacts add <name> <phone> | contacts list');
  process.exitCode = 1;
}
