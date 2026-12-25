import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

test('документация, план и история коммитов', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  assert.match(readme, /gridbook/);
  assert.match(readme, /gridcheck/);
  const plan = fs.readFileSync(path.join(root, 'docs/PLAN.md'), 'utf8');
  assert.match(plan, /## Этапы/);
  assert.match(plan, /Python/);
  const format = fs.readFileSync(path.join(root, 'docs/format.md'), 'utf8');
  assert.match(format, /## Версия 2/);
  assert.match(format, /## Версия 1/);
  if (fs.existsSync(path.join(root, '.git'))) {
    const added = execFileSync('git', ['log', '--format=%H', '--diff-filter=A', '--', 'docs/PLAN.md'], {
      cwd: root, encoding: 'utf8',
    }).trim().split('\n').filter(Boolean);
    assert.ok(added.length >= 1);
    const planCommit = added[added.length - 1];
    const after = execFileSync('git', ['log', '--format=%H', `${planCommit}..HEAD`], {
      cwd: root, encoding: 'utf8',
    }).trim().split('\n').filter(Boolean);
    assert.ok(after.length >= 5, `коммитов после плана: ${after.length}`);
  }
});
