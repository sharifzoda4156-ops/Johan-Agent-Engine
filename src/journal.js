// Формат журнала v2: канонический JSON, цепочка хешей, чтение с проверкой целостности.
import crypto from 'node:crypto';
import { AppError } from './errors.js';
import { canonicalJson } from './canonical.js';

export const ZERO_HASH = '0'.repeat(64);
export const JOURNAL_FILE = 'journal.jsonl';
export const V1_BACKUP = 'journal.v1.bak';
export const SNAPSHOT_FILE = 'snapshot.json';
export const ARCHIVE_DIR = 'archive';

export const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

/** Хеш записи: SHA-256 канонического JSON без поля hash. */
export function recordHash(record) {
  const rest = { ...record };
  delete rest.hash;
  return sha256(canonicalJson(rest));
}

export const recordLine = (record) => `${canonicalJson(record)}\n`;

/** Запись журнала с посчитанными hash и prev. */
export function makeRecord({ seq, at, type, data, key, fp, prev }) {
  const record = { v: 2, seq, at, type, data, key: key ?? null, fp: fp ?? null, prev };
  record.hash = recordHash(record);
  return record;
}

/** Разбор файла на строки: { lines, tail }, где tail — всё после последнего \n. */
export function splitLines(text) {
  const lastNl = text.lastIndexOf('\n');
  if (lastNl < 0) return { lines: [], tail: text };
  const body = text.slice(0, lastNl);
  return { lines: body === '' ? [] : body.split('\n'), tail: text.slice(lastNl + 1) };
}

export const corrupt = (seq) => new AppError('JOURNAL_CORRUPT', 'журнал повреждён', { seq });

/** Разбирает строку журнала v2 и проверяет её место в цепочке.
 *  prev — ожидаемый хеш предыдущей записи; null, если предыдущей записи в файлах нет. */
export function parseRecord(line, seq, prev) {
  let rec;
  try {
    rec = JSON.parse(line);
  } catch {
    throw corrupt(seq);
  }
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) throw corrupt(seq);
  if (rec.v !== 2 || rec.seq !== seq) throw corrupt(seq);
  if (prev === null ? typeof rec.prev !== 'string' || !/^[0-9a-f]{64}$/.test(rec.prev) : rec.prev !== prev) {
    throw corrupt(seq);
  }
  if (typeof rec.hash !== 'string') throw corrupt(seq);
  if (typeof rec.at !== 'number' || !Number.isInteger(rec.at)) throw corrupt(seq);
  if (typeof rec.type !== 'string') throw corrupt(seq);
  if (!rec.data || typeof rec.data !== 'object') throw corrupt(seq);
  if (recordHash(rec) !== rec.hash) throw corrupt(seq);
  return rec;
}

/** Строка писана старым сервисом (v1): поле v отсутствует, но есть seq и type. */
export function isV1Line(line) {
  let rec;
  try {
    rec = JSON.parse(line);
  } catch {
    return false;
  }
  return Boolean(rec) && typeof rec === 'object' && !Array.isArray(rec)
    && rec.v === undefined && typeof rec.type === 'string' && typeof rec.seq === 'number';
}
