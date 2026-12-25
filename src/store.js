// Хранилище: журнал v2, перенос v1, сжатие и отчёты по полной истории.
//
// Модель: полная история = файлы архива (по порядку) + журнал. Записи держим в памяти
// целиком: отчёт за прошлое — проигрывание истории до нужного момента.
// Снимок — ускорение и замена вывезенного начала истории.
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from './errors.js';
import { diskIo } from './io.js';
import {
  ARCHIVE_DIR, JOURNAL_FILE, SNAPSHOT_FILE, ZERO_HASH, corrupt, isV1Line,
  makeRecord, parseRecord, recordLine, splitLines,
} from './journal.js';
import { canonicalJson } from './canonical.js';
import { makeSnapshot, restoreSnapshot } from './snapshot.js';
import { apply, createState, nowOf } from './state.js';
import { toEvent } from './commands.js';
import { auditReport, eventsReport, orderReport, stockReport } from './reports.js';
import { parseAsOf, parseCommand, parseEventsQuery, parseKey } from './validate.js';
import { upgradeV1 } from './upgrade.js';

const pad12 = (n) => String(n).padStart(12, '0');
const ARCHIVE_RE = /^(\d{12})-(\d{12})\.jsonl$/;
const archiveName = (from, to) => `${pad12(from)}-${pad12(to)}.jsonl`;

/** Номер записи из первой строки истории (null — строка вообще не разобрать). */
function sniffSeq(line) {
  let rec;
  try {
    rec = JSON.parse(line);
  } catch {
    return null;
  }
  if (!rec || typeof rec !== 'object' || !Number.isInteger(rec.seq)) return null;
  return rec.seq;
}

/** Есть ли файл. */
async function fileExists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

/** Читает файл как utf8; отсутствие файла — пустая строка. */
export async function readText(file) {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return '';
    throw e;
  }
}

/** Имена файлов архива по возрастанию первого seq. */
async function archiveFiles(dir) {
  let names;
  try {
    names = await fs.readdir(dir);
  } catch (e) {
    if (e && e.code === 'ENOENT') return [];
    throw e;
  }
  return names
    .filter((n) => ARCHIVE_RE.test(n))
    .sort((a, b) => {
      const ra = ARCHIVE_RE.exec(a);
      const rb = ARCHIVE_RE.exec(b);
      return Number(ra[1]) - Number(rb[1]) || Number(ra[2]) - Number(rb[2]) || (a < b ? -1 : 1);
    });
}

class Store {
  constructor(dir, { clock, io }) {
    this.dir = dir;
    this.journalPath = path.join(dir, JOURNAL_FILE);
    this.archiveDir = path.join(dir, ARCHIVE_DIR);
    this.snapshotPath = path.join(dir, SNAPSHOT_FILE);
    this.clock = clock;
    this.io = io;
    this.state = createState();
    this.records = []; // история по порядку seq (только то, что есть в файлах)
    this.fileRecords = []; // все записи, лежащие в файлах (включая часть архива ниже снимка)
    this.journal = []; // строки, лежащие в journal.jsonl
    this.archivedTo = 0; // последний seq, лежащий в архиве

    this.base = null; // снимок, если начало истории вывезено
    this.gone = false;
    this.goneUpTo = 0; // последний seq, которого уже нет в файлах (начало истории вывезено)
    this.queue = Promise.resolve();
  }

  async load() {
    const raw = await readText(this.journalPath);
    const journalExists = await fileExists(this.journalPath);
    const { lines, tail } = splitLines(raw);
    if (lines.length > 0 && isV1Line(lines[0])) {
      // Перенос v1: сначала убеждаемся, что он возможен, и только потом трогаем файлы.
      await upgradeV1({
        dir: this.dir, journalPath: this.journalPath, raw, lines,
        write: (f, b) => this.io.writeAtomic(f, b), readText,
      });
      return this.load();
    }
    if (tail.length > 0) {
      // Оборванный хвост никогда не был подтверждён: отбрасываем и обрезаем файл.
      const good = Buffer.byteLength(raw, 'utf8') - Buffer.byteLength(tail, 'utf8');
      await this.io.truncate(this.journalPath, good);
    }
    return this.loadV2(lines, journalExists);
  }

  /** Разбор строк с проверкой цепочки: prevStart — хеш предыдущей записи. */
  parseChain(lines, startSeq, prevStart) {
    const out = [];
    let prev = prevStart;
    for (const line of lines) {
      const rec = parseRecord(line, startSeq + out.length, prev);
      out.push(rec);
      prev = rec.hash;
    }
    return out;
  }

  /** Полная история = архив + журнал; снимок подключается, если начало вывезено. */
  async loadV2(journalLines, journalExists = false) {
    const archivedLines = [];
    for (const name of await archiveFiles(this.archiveDir)) {
      const raw = await readText(path.join(this.archiveDir, name));
      const { lines, tail } = splitLines(raw);
      if (tail.length > 0) throw corrupt(archivedLines.length + 1);
      for (const line of lines) archivedLines.push(line);
    }
    const lines = [...archivedLines, ...journalLines];

    if (lines.length === 0) {
      // Файлов нет: либо склад пуст, либо историю вывезли целиком и работаем со снимка.
      const snap = await this.snapshot();
      if (snap) {
        if (snap.seq === 0) throw corrupt(1);
        this.base = snap;
        this.gone = true;
        this.goneUpTo = snap.seq;
        this.archivedTo = snap.seq;
        this.buildState();
        return;
      }
      // Журнал лежит пустым (его когда-то сжали), а архива и годного снимка нет —
      // это потерянная история, а не пустой склад. Свежий склад журнала не имеет.
      if (journalExists) throw corrupt(1);
      return;
    }

    const firstSeq = sniffSeq(lines[0]);
    if (firstSeq === null) throw corrupt(1);

    // Архив и журнал могут перекрываться (обрыв сжатия между шагами 2 и 3):
    // строки журнала, которые уже есть в архиве, пропускаем — но они должны совпасть.
    const archivedEnd = firstSeq + archivedLines.length - 1;
    let skip = 0;
    while (skip < journalLines.length) {
      const seq = sniffSeq(journalLines[skip]);
      if (seq === null || seq > archivedEnd) break;
      const archivedLine = archivedLines[seq - firstSeq];
      if (archivedLine !== journalLines[skip]) throw corrupt(seq);
      skip += 1;
    }
    const fresh = journalLines.slice(skip);

    if (firstSeq === 1) {
      const archived = this.parseChain(archivedLines, 1, ZERO_HASH);
      const last = archived.length ? archived[archived.length - 1] : null;
      const journal = this.parseChain(fresh, last ? last.seq + 1 : 1, last ? last.hash : ZERO_HASH);
      this.records = [...archived, ...journal];
      this.fileRecords = [...this.records];
      this.journal = journalLines.map((l) => `${l}\n`);
      this.archivedTo = last ? last.seq : 0;
      this.buildState();
      return;
    }

    // Начало истории вывезено: продолжение возможно только со снимком этой же истории.
    // Снимок сделан после сжатия и покрывает seq ≤ snap.seq; файлы могут начинаться
    // раньше (часть архива осталась) — записи по snap.seq уже в снимке, их пропускаем.
    const snap = await this.snapshot();
    if (!snap || snap.seq === 0 || firstSeq > snap.seq + 1) throw corrupt(firstSeq);

    // Записи по snap.seq уже в снимке: их тоже проверяем (цепочка от первой) и пропускаем.
    let start = 0;
    while (start < lines.length && sniffSeq(lines[start]) !== null && sniffSeq(lines[start]) <= snap.seq) {
      start += 1;
    }
    const before = this.parseChain(lines.slice(0, start), firstSeq, null);
    const restLines = lines.slice(start);
    if (start > 0) {
      // Последняя запись до снимка должна совпасть с его головой.
      const lastBefore = before[before.length - 1];
      if (lastBefore.seq !== snap.seq || lastBefore.hash !== snap.head) throw corrupt(snap.seq + 1);
    } else if (snap.seq + 1 !== firstSeq) {
      throw corrupt(snap.seq + 1);
    }
    const rest = this.parseChain(restLines, snap.seq + 1, snap.head);
    // В файлах может остаться часть архива ниже снимка: её тоже отдаём в events,
    // но в состояние она не применяется — она уже в снимке.
    this.records = rest;
    this.fileRecords = [...before, ...rest];
    this.journal = fresh.map((l) => `${l}\n`);
    this.archivedTo = snap.seq;
    this.base = snap;
    this.gone = true;
    this.goneUpTo = firstSeq - 1;
    this.buildState();
  }

  async snapshot() {
    const raw = await readText(this.snapshotPath);
    if (raw === '') return null;
    const state = restoreSnapshot(raw);
    return state && state.seq > 0 ? state : null;
  }

  buildState() {
    const state = this.base ? cloneState(this.base) : createState();
    for (const rec of this.records) apply(state, rec);
    // Ключи идемпотентности: из снимка (state.keys) и из всех записей истории.
    for (const rec of this.records) {
      if (rec.key !== null && rec.key !== undefined) state.keys.set(rec.key, rec);
    }
    this.state = state;
  }

  async execute(type, body, { key = null } = {}) {
    const run = this.queue.then(() => this.doExecute(type, body, key));
    this.queue = run.then(() => {}, () => {});
    return run;
  }

  async doExecute(type, body, key) {
    const idem = parseKey(key);
    const cmd = parseCommand(type, body);
    const fp = canonicalJson({ type, body });
    if (idem !== null) {
      const seen = this.state.keys.get(idem);
      if (seen) {
        if (seen.fp !== fp) {
          throw new AppError('IDEMPOTENCY_MISMATCH', `ключ ${idem} уже использован другим запросом`);
        }
        return { ...this.publicEvent(seen), replayed: true };
      }
    }

    const at = nowOf(this.state, this.clock);
    const planned = toEvent(this.state, type, cmd, at);
    const record = makeRecord({
      seq: this.state.seq + 1, at, type: planned.type, data: planned.data, key: idem,
      fp: idem === null ? null : fp, prev: this.state.head,
    });
    const line = recordLine(record);

    // Команда подтверждается только после записи на диск.
    try {
      await this.io.appendDurable(this.journalPath, Buffer.from(line, 'utf8'));
    } catch (e) {
      await this.io.truncate(this.journalPath, Buffer.byteLength(this.journal.join(''), 'utf8')).catch(() => {});
      throw new AppError('WRITE_FAILED', `запись журнала не удалась: ${e && e.message}`);
    }
    this.records.push(record);
    this.fileRecords.push(record);
    this.journal.push(line);
    apply(this.state, record);
    if (idem !== null) this.state.keys.set(idem, record);
    return { ...this.publicEvent(record), replayed: false };
  }

  publicEvent(record) {
    // Копия: возвращённое принадлежит вызывающему и не должно менять хранилище.
    return { seq: record.seq, at: record.at, type: record.type, data: structuredClone(record.data) };
  }

  /** Время отчёта: asOf или текущее время команды. */
  timeOf(asOf) {
    const parsed = parseAsOf(asOf);
    if (parsed === null) return nowOf(this.state, this.clock);
    if (this.gone && parsed < this.base.at) {
      throw new AppError('HISTORY_GONE', 'начала истории уже нет в файлах');
    }
    return parsed;
  }

  /** Состояние на момент at. */
  stateAt(at) {
    const state = this.base ? cloneState(this.base) : createState();
    for (const rec of this.records) {
      if (rec.at > at) break;
      apply(state, rec);
    }
    return state;
  }

  async stock({ asOf, sku, warehouse } = {}) {
    const at = this.timeOf(asOf);
    return stockReport(this.stateAt(at), at, { sku, warehouse });
  }

  async order(id, { asOf } = {}) {
    const at = this.timeOf(asOf);
    return orderReport(this.stateAt(at), id, at);
  }

  async audit({ asOf } = {}) {
    const at = this.timeOf(asOf);
    return auditReport(this.stateAt(at), at);
  }

  async events({ after, limit } = {}) {
    const q = parseEventsQuery({ after, limit });
    return eventsReport(this.fileRecords, q, this.goneUpTo);
  }

  async compact() {
    const run = this.queue.then(() => this.doCompact());
    this.queue = run.then(() => {}, () => {});
    return run;
  }

  /** Сжатие: снимок, архив, очистка журнала — именно в таком порядке. */
  async doCompact() {
    const lastSeq = this.state.seq;
    if (this.journal.length === 0 && lastSeq === this.archivedTo) return { seq: lastSeq };
    if (this.journal.length === 0 && this.records.length === 0) return { seq: lastSeq };

    const from = this.archivedTo + 1;
    // Строки, которых ещё нет в архиве: всё, что после archivedTo.
    const fresh = this.records.filter((r) => r.seq > this.archivedTo);
    const body = fresh.map((r) => recordLine(r)).join('');
    const snapshot = canonicalJson(makeSnapshot(this.state));

    // 1. Снимок.
    await this.io.writeAtomic(this.snapshotPath, Buffer.from(snapshot, 'utf8'));
    // 2. Архив — строки журнала без изменений.
    if (fresh.length > 0) {
      await fs.mkdir(this.archiveDir, { recursive: true });
      const name = archiveName(from, lastSeq);
      const exists = (await archiveFiles(this.archiveDir)).includes(name);
      if (!exists) await this.io.writeAtomic(path.join(this.archiveDir, name), Buffer.from(body, 'utf8'));
    }
    // 3. Очистка журнала.
    if (this.journal.length > 0) {
      await this.io.writeAtomic(this.journalPath, Buffer.from('', 'utf8'));
      this.journal = [];
    }
    this.archivedTo = Math.max(this.archivedTo, lastSeq);
    return { seq: lastSeq };
  }

  async close() {}
}

function cloneState(state) {
  const copy = createState();
  copy.at = state.at;
  copy.seq = state.seq;
  copy.head = state.head;
  copy.received = state.received;
  copy.shipped = state.shipped;
  copy.writtenOff = state.writtenOff;
  // Глубокая копия: отчёты за прошлое и снимок не должны менять живое состояние.
  for (const [key, lot] of state.lots) copy.lots.set(key, structuredClone(lot));
  for (const [id, order] of state.orders) copy.orders.set(id, structuredClone(order));
  for (const [key, rec] of state.keys) copy.keys.set(key, structuredClone(rec));
  return copy;
}

export async function openStore(dir, { clock = Date.now, io = diskIo } = {}) {
  await fs.mkdir(dir, { recursive: true });
  const store = new Store(dir, { clock, io });
  await store.load();
  return store;
}
