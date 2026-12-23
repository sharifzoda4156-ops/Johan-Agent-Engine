import http from 'node:http';
import { AppError } from './errors.js';

const MAX_BODY = 1024 * 1024;

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY) throw new AppError('TOO_LARGE', 'тело больше 1 МиБ');
  }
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

async function route(store, req, res) {
  const url = new URL(req.url, 'http://localhost');
  const parts = url.pathname.split('/').slice(1);
  if (req.method === 'POST' && parts[0] === 'commands' && parts.length === 2) {
    const { replayed, ...event } = await store.execute(parts[1], await readBody(req), { key: req.headers['idempotency-key'] });
    return send(res, replayed ? 200 : 201, event, replayed ? { 'idempotent-replay': 'true' } : {});
  }
  if (req.method === 'GET' && url.pathname === '/stock') {
    return send(res, 200, await store.stock({ sku: url.searchParams.get('sku'), warehouse: url.searchParams.get('warehouse') }));
  }
  if (req.method === 'GET' && parts[0] === 'orders' && parts.length === 2) {
    return send(res, 200, await store.order(parts[1]));
  }
  throw new AppError('NOT_FOUND', 'нет такого адреса');
}

export function createServer(store) {
  return http.createServer((req, res) => {
    route(store, req, res).catch((e) => {
      const known = e instanceof AppError;
      const error = { code: known ? e.code : 'INTERNAL', message: known ? e.message : 'внутренняя ошибка' };
      if (known && e.details) error.details = e.details;
      send(res, known ? e.status : 500, { error });
    });
  });
}
