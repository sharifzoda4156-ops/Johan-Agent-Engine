// Отчёты: остатки, заказ, сверка и поток событий.
import { AppError } from './errors.js';
import { orderRemaining, orderState } from './commands.js';
import { compareCodePoints } from './canonical.js';
import { ZERO_HASH } from './journal.js';
import { freeOf, isFreshAt, lotsForReport, reservedBy } from './state.js';

/** Что резерв ещё держит по каждому sku (только действующая часть). */
function remainingBySku(order) {
  const out = new Map();
  for (const r of orderRemaining(order)) out.set(r.sku, (out.get(r.sku) ?? 0) + r.qty);
  return out;
}

/** Сводка по складу и sku: остаток, резерв, свободное в годных партиях, стоимость. */
export function stockReport(state, asOf, { sku, warehouse } = {}) {
  const items = new Map();
  for (const lot of lotsForReport(state, { sku, warehouse })) {
    const key = `${lot.warehouse}\u0000${lot.sku}`;
    let item = items.get(key);
    if (!item) {
      item = { warehouse: lot.warehouse, sku: lot.sku, onHand: 0, reserved: 0, available: 0, cost: 0 };
      items.set(key, item);
    }
    item.onHand += lot.onHand;
    item.reserved += reservedBy(state, lot, asOf);
    if (isFreshAt(lot, asOf)) item.available += Math.max(0, freeOf(state, lot, asOf));
    item.cost += lot.cost;
  }
  const list = [...items.values()]
    .filter((i) => i.onHand !== 0)
    .sort((a, b) => compareCodePoints(a.warehouse, b.warehouse) || compareCodePoints(a.sku, b.sku));
  return { asOf, items: list };
}

export function orderReport(state, id, asOf) {
  const order = state.orders.get(id);
  if (!order) throw new AppError('ORDER_NOT_FOUND', `нет заказа ${id}`);
  const info = orderState(order, asOf);
  const skus = new Set();
  for (const a of order.allocations) skus.add(a.sku);
  for (const s of order.shipments) for (const i of s.items) skus.add(i.sku);
  for (const r of order.returns) for (const i of r.items) skus.add(i.sku);

  const ordered = new Map();
  for (const a of order.allocations) ordered.set(a.sku, (ordered.get(a.sku) ?? 0) + a.qty);
  const shipped = new Map();
  for (const s of order.shipments) {
    for (const i of s.items) shipped.set(i.sku, (shipped.get(i.sku) ?? 0) + i.qty);
  }
  const returned = new Map();
  for (const r of order.returns) {
    for (const i of r.items) returned.set(i.sku, (returned.get(i.sku) ?? 0) + i.qty);
  }
  // Резерв держит только необработанную часть и только пока время < expiresAt.
  const holds = !order.cancelled && (order.expiresAt === null || asOf < order.expiresAt);
  const held = holds ? remainingBySku(order) : new Map();

  const lines = [...skus].sort(compareCodePoints).map((sku) => ({
    sku,
    ordered: ordered.get(sku) ?? 0,
    reserved: held.get(sku) ?? 0,
    shipped: shipped.get(sku) ?? 0,
    returned: returned.get(sku) ?? 0,
  }));
  return { orderId: id, status: info.status, expiresAt: order.expiresAt, lines };
}

export function auditReport(state, asOf) {
  const lots = [];
  for (const lot of lotsForReport(state)) {
    if (lot.onHand === 0) continue;
    const reserved = reservedBy(state, lot, asOf);
    const available = isFreshAt(lot, asOf) ? Math.max(0, lot.onHand - reserved) : 0;
    lots.push({
      warehouse: lot.warehouse,
      sku: lot.sku,
      lot: lot.lot,
      expires: lot.expires,
      onHand: lot.onHand,
      reserved,
      available,
      cost: lot.cost,
    });
  }
  // Деньги: стоимость остатка, а не количество.
  let onHand = 0;
  for (const lot of state.lots.values()) onHand += lot.cost;
  return {
    at: asOf,
    seq: state.seq,
    head: state.head ?? ZERO_HASH,
    lots,
    money: {
      received: state.received,
      onHand,
      shipped: state.shipped,
      writtenOff: state.writtenOff,
    },
  };
}

/** events: записи из файлов с seq > after. goneUpTo — последний seq, которого в файлах уже нет
 *  (начало истории вывезли): если следующего за after события в файлах нет, это ошибка, а не
 *  пустой ответ — даже когда более поздние события есть. */
export function eventsReport(records, { after, limit }, goneUpTo = 0) {
  if (after < goneUpTo) {
    throw new AppError('HISTORY_GONE', 'начала истории уже нет в файлах');
  }
  const out = [];
  for (const rec of records) {
    if (rec.seq <= after) continue;
    out.push({ seq: rec.seq, at: rec.at, type: rec.type, data: structuredClone(rec.data) });
    if (out.length >= limit) break;
  }
  if (out.length === 0) return { events: out, next: after };
  return { events: out, next: out[out.length - 1].seq };
}

export { orderState };
