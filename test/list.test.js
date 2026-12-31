import test from 'node:test';
import assert from 'node:assert';
import { emails } from '../src/list.js';

test('skips empty emails', () => assert.deepEqual(emails([{ email: 'a@x' }, { email: '' }]), ['a@x']));
