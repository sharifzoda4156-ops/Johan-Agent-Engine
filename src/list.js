import { readFileSync } from 'node:fs';

export const load = (file = new URL('../data/members.json', import.meta.url)) => JSON.parse(readFileSync(file, 'utf8'));
export const emails = (members) => members.map((m) => m.email).filter(Boolean);
