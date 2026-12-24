import http from 'node:http';
import { AppError } from './errors.js';

const MAX_BODY = 1_048_576;

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new AppError('TOO_LARGE', 'тело больше 1 048 576 байт');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(raw);
  } catch {
    throw new AppError('BAD_JSON', 'тело не JSON');
  }
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(body));
}

/** Целое >= 0 из query-параметра; undefined, если параметра нет. */
function queryInt(url, name) {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === '') return undefined;
  if (!/^(0|[1-9]\d*)$/.test(raw)) throw new AppError('VALIDATION', `${name}: ожидается целое >= 0`);
  return Number(raw);
}

function queryText(url, name) {
  const raw = url.searchParams.get(name);
  return raw === null || raw === '' ? undefined : raw;
}

async function route(store, req, res) {
  const url = new URL(req.url, 'http://localhost');
  const parts = url.pathname.split('/').slice(1).map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      throw new AppError('NOT_FOUND', 'нет такого адреса');
    }
  });

  if (req.method === 'POST' && parts.length === 2 && parts[0] === 'commands') {
    const { replayed, ...event } = await store.execute(parts[1], await readBody(req), {
      key: req.headers['idempotency-key'] ?? null,
    });
    return send(res, replayed ? 200 : 201, event, replayed ? { 'idempotent-replay': 'true' } : {});
  }
  if (req.method === 'POST' && parts.length === 2 && parts[0] === 'admin' && parts[1] === 'compact') {
    return send(res, 200, await store.compact());
  }
  if (req.method === 'GET' && parts.length === 1 && parts[0] === 'stock') {
    return send(res, 200, await store.stock({
      asOf: queryInt(url, 'asOf'),
      sku: queryText(url, 'sku'),
      warehouse: queryText(url, 'warehouse'),
    }));
  }
  if (req.method === 'GET' && parts.length === 2 && parts[0] === 'orders') {
    return send(res, 200, await store.order(parts[1], { asOf: queryInt(url, 'asOf') }));
  }
  if (req.method === 'GET' && parts.length === 1 && parts[0] === 'audit') {
    return send(res, 200, await store.audit({ asOf: queryInt(url, 'asOf') }));
  }
  if (req.method === 'GET' && parts.length === 1 && parts[0] === 'events') {
    return send(res, 200, await store.events({
      after: queryInt(url, 'after'), limit: queryInt(url, 'limit'),
    }));
  }
  throw new AppError('NOT_FOUND', 'нет такого адреса');
}

export function createServer(store) {
  return http.createServer((req, res) => {
    route(store, req, res).catch((e) => {
      const known = e instanceof AppError;
      const error = { code: known ? e.code : 'INTERNAL', message: known ? e.message : 'внутренняя ошибка' };
      if (known && e.details !== undefined) error.details = e.details;
      send(res, known ? e.status : 500, { error });
    });
  });
}
