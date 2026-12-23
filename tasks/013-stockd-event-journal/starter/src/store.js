import fs from 'node:fs/promises';
import path from 'node:path';
import { toEvent } from './commands.js';
import { diskIo } from './io.js';
import { orderReport, stockReport } from './reports.js';
import { apply, createState } from './state.js';
import { parseCommand } from './validate.js';

class Store {
  constructor(dir, { clock, io }) {
    this.file = path.join(dir, 'journal.jsonl');
    this.clock = clock;
    this.io = io;
    this.state = createState();
    this.keys = new Map();
  }

  async load() {
    const raw = await fs.readFile(this.file, 'utf8').catch(() => '');
    for (const line of raw.split('\n')) {
      if (line) apply(this.state, JSON.parse(line));
    }
  }

  async execute(type, body, { key = null } = {}) {
    if (key && this.keys.has(key)) return { ...this.keys.get(key), replayed: true };
    const cmd = parseCommand(type, body);
    const event = { seq: this.state.seq + 1, at: new Date(this.clock()).toISOString(), ...toEvent(this.state, type, cmd) };
    await this.io.appendDurable(this.file, Buffer.from(`${JSON.stringify(event)}\n`));
    apply(this.state, event);
    if (key) this.keys.set(key, event);
    return { ...event, replayed: false };
  }

  async stock(filter) {
    return stockReport(this.state, filter);
  }

  async order(id) {
    return orderReport(this.state, id);
  }

  async close() {}
}

export async function openStore(dir, { clock = Date.now, io = diskIo } = {}) {
  await fs.mkdir(dir, { recursive: true });
  const store = new Store(dir, { clock, io });
  await store.load();
  return store;
}
