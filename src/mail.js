import { load, emails } from './list.js';

const text = process.argv[2];
if (!text) { console.error('usage: mail TEXT'); process.exit(1); }
for (const to of emails(load())) console.log(`To: ${to}\n${text}\n`);
