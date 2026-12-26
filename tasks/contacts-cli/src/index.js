#!/usr/bin/env node
const fs = require('node:fs');

const FILE = 'contacts.json';
const USAGE = 'usage: contacts add <name> <phone> | contacts delete <name> | contacts list';
const contacts = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : [];
const [command, name, phone] = process.argv.slice(2);

if (command === 'add' && name && phone) {
  contacts.push({ name, phone });
  fs.writeFileSync(FILE, JSON.stringify(contacts, null, 2));
} else if (command === 'delete' && name) {
  const index = contacts.findIndex((c) => c.name === name);
  if (index === -1) {
    console.error(`contact not found: ${name}`);
    console.error(USAGE);
    process.exitCode = 1;
  } else {
    contacts.splice(index, 1);
    fs.writeFileSync(FILE, JSON.stringify(contacts, null, 2));
  }
} else if (command === 'list') {
  contacts.forEach((c) => console.log(`${c.name}: ${c.phone}`));
} else {
  console.error(USAGE);
  process.exitCode = 1;
}
