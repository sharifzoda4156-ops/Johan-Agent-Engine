// Подпись и проверка вебхуков: получатель (и отправитель) на Node.js.
// Протокол общий с Python (python/webhooks/sig.py): канонический JSON,
// HMAC-SHA256 над "<timestamp>." + тело, заголовок "t=<ts>,v1=<hex>".
import crypto from 'node:crypto';

export const TOLERANCE = 300;
const MAX_SAFE = 2 ** 53 - 1;
const HEX_SIG = /^[0-9a-f]{64}$/;
const DIGITS = /^[0-9]+$/;

export class VerifyError extends Error {
  constructor(code) {
    super(code);
    this.name = 'VerifyError';
    this.code = code;
  }
}

function quote(text) {
  let out = '"';
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\f') out += '\\f';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (code < 0x20) out += `\\u${code.toString(16).padStart(4, '0')}`;
    else out += ch;
  }
  return out + '"';
}

function canonicalize(value) {
  if (value === null) return 'null';
  if (value === true) return 'true';
  if (value === false) return 'false';
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || Math.abs(value) > MAX_SAFE) throw new TypeError('unsupported number');
    return String(value);
  }
  if (typeof value === 'string') return quote(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (typeof value === 'object') {
    // Только простые объекты (и null-прототипом): Date, Map, Set, классы и т.п.
    // не представимы в протоколе и должны падать TypeError, как в Python.
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && Object.getPrototypeOf(proto) !== null) throw new TypeError('unsupported object');
    // Ключи по кодовым точкам Unicode: JS сортирует строки по UTF-16, поэтому
    // суррогатные пары могут нарушить порядок — сортируем по code point.
    const keys = Object.keys(value).sort(compareCodePoints);
    return `{${keys.map((k) => `${quote(k)}:${canonicalize(value[k])}`).join(',')}}`;
  }
  throw new TypeError('unsupported type');
}

function compareCodePoints(a, b) {
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const ca = ia.next();
    const cb = ib.next();
    if (ca.done && cb.done) return 0;
    if (ca.done) return -1;
    if (cb.done) return 1;
    const da = ca.value.codePointAt(0);
    const db = cb.value.codePointAt(0);
    if (da !== db) return da - db;
  }
}

export function canonical(payload) {
  return canonicalize(payload);
}

// Тело может быть строкой или сырыми байтами (Buffer): подпись считается над
// байтами как есть, поэтому префикс "<ts>." добавляем отдельным update, а не
// склейкой в шаблонную строку (иначе Buffer прошёл бы через UTF-8 декодирование).
const mac = (secret, ts, body) =>
  crypto.createHmac('sha256', secret).update(`${ts}.`).update(body).digest('hex');

export function sign(payload, secret, timestamp = Math.floor(Date.now() / 1000)) {
  if (!Number.isSafeInteger(timestamp)) throw new TypeError('timestamp must be a safe integer');
  const ts = timestamp;
  const body = canonical(payload);
  return { body, header: `t=${ts},v1=${mac(secret, ts, body)}` };
}

function parseHeader(header) {
  const raw = String(header);
  let ts = null;
  const sigs = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) throw new VerifyError('BAD_HEADER');
    const eq = trimmed.indexOf('=');
    if (eq < 0) throw new VerifyError('BAD_HEADER');
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (key === 't') {
      if (ts !== null || !DIGITS.test(value)) throw new VerifyError('BAD_HEADER');
      ts = Number(value);
      if (!Number.isSafeInteger(ts)) throw new VerifyError('BAD_HEADER');
    } else if (key === 'v1') {
      if (!HEX_SIG.test(value)) throw new VerifyError('BAD_HEADER');
      sigs.push(value);
    }
  }
  if (ts === null || sigs.length === 0) throw new VerifyError('BAD_HEADER');
  return { ts, sigs };
}

// Тело — сырые байты (Buffer, любой ArrayBufferView) или строка (UTF-8).
function bodyToBuffer(rawBody) {
  if (typeof rawBody === 'string') return Buffer.from(rawBody, 'utf8');
  if (ArrayBuffer.isView(rawBody)) return Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength);
  if (rawBody instanceof ArrayBuffer) return Buffer.from(rawBody);
  throw new TypeError('body must be a string, Buffer or ArrayBufferView');
}

export function verify(rawBody, header, secrets, { now, tolerance = TOLERANCE } = {}) {
  const { ts, sigs } = parseHeader(header);
  const timestamp = now === undefined || now === null ? Math.floor(Date.now() / 1000) : Math.trunc(now);
  if (Math.abs(timestamp - ts) > tolerance) throw new VerifyError('STALE');
  const body = bodyToBuffer(rawBody);
  const list = Array.isArray(secrets) ? secrets : [secrets];
  const expected = list.map((s) => Buffer.from(mac(s, ts, body), 'utf8'));
  const ok = sigs.some((sig) => {
    const got = Buffer.from(sig, 'utf8');
    return expected.some((exp) => crypto.timingSafeEqual(got, exp));
  });
  if (!ok) throw new VerifyError('BAD_SIGNATURE');
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    throw new VerifyError('BAD_BODY');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new VerifyError('BAD_BODY');
  }
}
