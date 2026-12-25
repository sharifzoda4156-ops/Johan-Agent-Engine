// Перенос журнала v1 (то, что пишет starter/) в v2.
// Исходник сохраняется в journal.v1.bak байт в байт, перевод идемпотентен:
// прерванный перенос доводится до конца при следующем открытии с тем же результатом.
import { AppError } from './errors.js';
import { V1_BACKUP, ZERO_HASH, makeRecord, recordLine, splitLines } from './journal.js';
import { apply, createState, isFreshAt } from './state.js';
import { compareCodePoints } from './canonical.js';
import { costShare } from './money.js';

/** Время записи v1: миллисекунды числом или ISO-строка. */
function atOf(record) {
  if (typeof record.at === 'number' && Number.isFinite(record.at)) return Math.trunc(record.at);
  if (typeof record.at === 'string') {
    const ms = Date.parse(record.at);
    if (!Number.isNaN(ms)) return ms;
  }
  return null;
}

/** Цена v1 в евро (не больше двух знаков после запятой) в центах. */
function centsOf(price) {
  if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) throw new Error('цена');
  const cents = Math.round(price * 100);
  if (Math.abs(cents - price * 100) > 1e-9) throw new Error('цена v1: больше двух знаков');
  return cents;
}

/** Что делает запись v1 в терминах событий v2. pool — то, что помнит старый сервис:
 *  ключ партии -> сколько единиц уже занято его резервами (растёт на резерве, убывает на
 *  отгрузке и отмене — ровно на picks заказа). */
function planV1(state, pool, record, at) {
  switch (record.type) {
  case 'receive': {
    if (!Array.isArray(record.lines) || record.lines.length === 0) throw new Error('нет lines');
    const warehouse = record.warehouse ?? 'main';
    const lines = record.lines.map((l) => ({
      sku: l.sku, lot: l.lot, qty: l.qty, cost: centsOf(l.price) * l.qty, expires: l.expires ?? null,
    }));
    return { type: 'received', data: { warehouse, lines } };
  }
  case 'reserve': {
    if (state.orders.has(record.orderId)) throw new Error('заказ уже есть');
    if (!Array.isArray(record.lines) || record.lines.length === 0) throw new Error('нет lines');
    // Старый сервис не ограничивал срок резерва: резерв бессрочный, партия годна на момент резерва.
    const allocations = legacyReserve(state, pool, record, at);
    return { type: 'reserved', data: { orderId: record.orderId, expiresAt: null, allocations } };
  }
  case 'ship': {
    const order = state.orders.get(record.orderId);
    if (!order) throw new Error('нет заказа');
    if (order.cancelled) throw new Error('заказ закрыт');
    const items = legacyShip(state, order);
    if (items.length === 0) throw new Error('заказ закрыт');
    // Старая отгрузка — свершившийся факт, срок годности партии не проверяем.
    return { type: 'shipped', data: { orderId: record.orderId, items } };
  }
  case 'cancel': {
    const order = state.orders.get(record.orderId);
    if (!order) throw new Error('нет заказа');
    if (order.cancelled || remainingOf(order).length === 0) throw new Error('заказ закрыт');
    return { type: 'cancelled', data: { orderId: record.orderId } };
  }
  default:
    throw new Error(`неизвестный тип ${record.type}`);
  }
}

/** Порядок партий старого сервиса: склад, затем срок строкой (`null` — пустая строка, поэтому
 *  бессрочные шли первыми), при равенстве — порядок появления партии (как stable sort). */
function legacyLotsOf(state, sku, warehouse) {
  const out = [];
  for (const lot of state.lots.values()) {
    if (lot.sku !== sku) continue;
    if (warehouse !== null && warehouse !== undefined && lot.warehouse !== warehouse) continue;
    out.push(lot);
  }
  out.sort((a, b) => compareCodePoints(a.warehouse, b.warehouse)
    || compareCodePoints(a.expires ?? '', b.expires ?? ''));
  return out;
}

/** Старый резерв v1: прямой повтор того, что делал старый сервис. Его проверка — сумма
 *  qty - reserved по годным на момент события партиям; раскладка — по строкам в порядке строк,
 *  партии своей строкой: склад, затем срок строкой (`null` — пустая, поэтому бессрочные шли
 *  первыми), при равенстве — порядок появления. pool повторяет lot.reserved старого сервиса:
 *  ключ партии -> занято старыми резервами. Возвращает allocations по строкам. */
function legacyReserve(state, pool, record, at) {
  const warehouse = record.warehouse ?? null;
  const lines = record.lines.map((l) => {
    if (!l || typeof l.sku !== 'string' || !Number.isInteger(l.qty) || l.qty <= 0) throw new Error('строка');
    return { sku: l.sku, qty: l.qty };
  });
  const keyOf = (lot) => lot.warehouse + '\u0000' + lot.sku + '\u0000' + lot.lot;
  const freeOf = (lot) => lot.onHand - (pool.get(keyOf(lot)) ?? 0);
  // Старый сервис сначала проверял, что товара хватает: freeQty по годным партиям.
  for (const l of lines) {
    const have = legacyLotsOf(state, l.sku, warehouse)
      .filter((lot) => isFreshAt(lot, at))
      .reduce((n, lot) => n + freeOf(lot), 0);
    if (have < l.qty) throw new Error('не хватает товара');
  }
  const allocations = [];
  for (const l of lines) {
    let need = l.qty;
    for (const lot of legacyLotsOf(state, l.sku, warehouse)) {
      if (need <= 0) break;
      if (!isFreshAt(lot, at)) continue;
      const take = Math.min(need, freeOf(lot));
      if (take <= 0) continue;
      pool.set(keyOf(lot), (pool.get(keyOf(lot)) ?? 0) + take);
      allocations.push({ sku: l.sku, warehouse: lot.warehouse, lot: lot.lot, qty: take });
      need -= take;
    }
    if (need > 0) throw new Error('не хватает товара');
  }
  return allocations;
}

/** Старый сервис при отгрузке и отмене снимал reserved ровно на отгруженное/отменённое. */
function legacyRelease(pool, items) {
  for (const i of items) {
    const key = i.warehouse + '\u0000' + i.sku + '\u0000' + i.lot;
    const left = (pool.get(key) ?? 0) - i.qty;
    if (left > 0) pool.set(key, left);
    else pool.delete(key);
  }
}

function remainingOf(order) {
  const left = new Map();
  const touch = (item, sign) => {
    const key = `${item.warehouse}\u0000${item.sku}\u0000${item.lot}`;
    left.set(key, (left.get(key) ?? 0) + sign * item.qty);
  };
  for (const a of order.allocations) touch(a, 1);
  for (const s of order.shipments) for (const i of s.items) touch(i, -1);
  const out = [];
  for (const [key, qty] of left) {
    if (qty <= 0) continue;
    const [warehouse, sku, lot] = key.split('\u0000');
    out.push({ sku, warehouse, lot, qty });
  }
  return out;
}

/** Старая отгрузка: отгружает всё оставшееся в резерве, срок годности не проверяет.
 *  Состояние не меняет: стоимости считаются по накопленному уходу из партии. */
function legacyShip(state, order) {
  const running = new Map();
  const items = [];
  for (const r of remainingOf(order)) {
    const key = `${r.warehouse}\u0000${r.sku}\u0000${r.lot}`;
    if (!running.has(key)) {
      const lot = state.lots.get(key);
      if (!lot) throw new Error('нет партии');
      running.set(key, { onHand: lot.onHand, cost: lot.cost });
    }
    const cur = running.get(key);
    const cost = costShare(cur.cost, r.qty, cur.onHand);
    cur.onHand -= r.qty;
    cur.cost -= cost;
    if (cur.onHand === 0) cur.cost = 0;
    items.push({ sku: r.sku, warehouse: r.warehouse, lot: r.lot, qty: r.qty, cost });
  }
  return items;
}

/** Переводит строки v1 в записи v2. На диск ничего не пишет. */
export function convertV1(lines) {
  const state = createState();
  const pool = new Map(); // что старый сервис помнил как занятое его резервами
  const out = [];
  let prev = ZERO_HASH;
  let prevAt = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const fail = () => new AppError('UPGRADE_FAILED', 'журнал v1 не переводится', { line: i + 1 });
    let parsed;
    try {
      parsed = JSON.parse(lines[i]);
    } catch {
      throw fail();
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw fail();
    const rawAt = atOf(parsed);
    if (rawAt === null) throw fail();
    const at = Math.max(rawAt, prevAt, state.at);

    let planned;
    try {
      planned = planV1(state, pool, parsed, at);
    } catch {
      throw fail();
    }
    const record = makeRecord({
      seq: out.length + 1, at, type: planned.type, data: planned.data, key: null, fp: null, prev,
    });
    out.push(record);
    prev = record.hash;
    prevAt = at;
    const orderBefore = parsed.type === 'cancel' ? state.orders.get(parsed.orderId) : null;
    apply(state, record);
    if (record.type === 'shipped') legacyRelease(pool, record.data.items);
    if (record.type === 'cancelled' && orderBefore) legacyRelease(pool, orderBefore.allocations);
  }
  return out;
}

/**
 * Доводит перенос v1 до конца: бэкап исходника, затем журнал в v2.
 * Исходник (journal.v1.bak) — байт в байт файл v1. Повтор после обрыва на любом шаге
 * даёт тот же результат. Если перевод невозможен — ничего не пишет и не создаёт.
 */
export async function upgradeV1({ dir, journalPath, raw, lines, write, readText }) {
  const path = await import('node:path');
  const backupPath = path.join(dir, V1_BACKUP);

  // Что переводить: бэкап, если он уже есть (обрыв после шага 1), иначе исходный журнал.
  const backup = await readText(backupPath);
  let source;
  if (backup !== '') {
    const split = splitLines(backup);
    source = split.lines;
  } else {
    source = lines;
  }

  // Сначала перевод: если он невозможен, файлы не трогаем.
  const records = convertV1(source);
  const body = records.map((r) => recordLine(r)).join('');

  // 1. Исходник байт в байт — в бэкап (если его ещё нет).
  if (backup === '') {
    await write(backupPath, Buffer.from(raw ?? `${source.join('\n')}\n`, 'utf8'));
  }
  // 2. Журнал — в v2.
  await write(journalPath, Buffer.from(body, 'utf8'));
  return records;
}
