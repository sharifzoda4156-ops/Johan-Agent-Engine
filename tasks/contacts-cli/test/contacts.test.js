const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CLI = path.resolve(__dirname, '../src/index.js');

function runCli(args, contacts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contacts-cli-'));
  if (contacts) {
    fs.writeFileSync(path.join(dir, 'contacts.json'), JSON.stringify(contacts, null, 2));
  }
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8' });
  const file = path.join(dir, 'contacts.json');
  const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  return { ...result, saved };
}

test('delete removes a contact by name and saves the list', () => {
  const result = runCli(['delete', 'Али'], [
    { name: 'Али', phone: '+992 900 00 00 00' },
    { name: 'Боб', phone: '+992 900 00 00 01' },
  ]);
  assert.equal(result.status, 0);
  assert.deepEqual(result.saved, [{ name: 'Боб', phone: '+992 900 00 00 01' }]);
});

test('delete without a name prints usage and exits with code 1', () => {
  const result = runCli(['delete'], [{ name: 'Али', phone: '+992 900 00 00 00' }]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /usage:.*delete <name>/);
  assert.deepEqual(result.saved, [{ name: 'Али', phone: '+992 900 00 00 00' }]);
});

test('delete of an unknown contact reports an error and exits with code 1', () => {
  const result = runCli(['delete', 'Нет'], [{ name: 'Али', phone: '+992 900 00 00 00' }]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not found/);
  assert.deepEqual(result.saved, [{ name: 'Али', phone: '+992 900 00 00 00' }]);
});
