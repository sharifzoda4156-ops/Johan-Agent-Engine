// Снимок состояния: ускоряет открытие и заменяет вывезенное начало истории.
// Не источник истины: пока полная история на месте, состояние восстанавливается из неё.
import { compareCodePoints } from './canonical.js';
import { createState, lotKey } from './state.js';

export const SNAPSHOT_FORMAT = 'stockd-snapshot';
export const SNAPSHOT_VERSION = 1;

/** Состояние после последнего применённого события. */
export function makeSnapshot(state) {
  const lots = [];
  for (const lot of state.lots.values()) {
    // Пустые партии тоже сохраняем: от них зависит порядок списания и adjust.
    lots.push({
      warehouse: lot.warehouse,
      sku: lot.sku,
      lot: lot.lot,
      expires: lot.expires,
      onHand: lot.onHand,
      cost: lot.cost,
      orderSeq: lot.orderSeq,
      orderLine: lot.orderLine,
    });
  }
  lots.sort((a, b) => compareCodePoints(a.warehouse, b.warehouse)
    || compareCodePoints(a.sku, b.sku) || compareCodePoints(a.lot, b.lot));

  const orders = [];
  for (const order of state.orders.values()) {
    orders.push({
      orderId: order.orderId,
      expiresAt: order.expiresAt,
      cancelled: order.cancelled,
      allocations: order.allocations,
      shipments: order.shipments,
      returns: order.returns,
      log: order.log ?? [],
    });
  }
  orders.sort((a, b) => compareCodePoints(a.orderId, b.orderId));

  const keys = [];
  for (const [key, rec] of state.keys ?? []) {
    keys.push({ key, fp: rec.fp ?? null, seq: rec.seq, type: rec.type ?? null, at: rec.at ?? 0, data: rec.data ?? null });
  }
  keys.sort((a, b) => compareCodePoints(a.key, b.key));

  return {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    seq: state.seq,
    at: state.at,
    head: state.head,
    lots,
    orders,
    keys,
    money: { received: state.received, shipped: state.shipped, writtenOff: state.writtenOff },
  };
}

/** Снимок без журнала отгрузок/возвратов (старый формат): порядок восстановить нельзя,
 *  считаем, что сначала были все отгрузки, потом все возвраты. */
function orderLogOf(raw) {
  const log = [];
  for (const s of raw.shipments ?? []) log.push({ type: 'shipped', items: (s.items ?? []).map((i) => ({ ...i })) });
  for (const r of raw.returns ?? []) log.push({ type: 'returned', items: (r.items ?? []).map((i) => ({ ...i })) });
  return log;
}

const isInt = (v) => Number.isInteger(v);
const isStr = (v) => typeof v === 'string';

/** Разбирает снимок. null — если негоден или относится к другой истории. */
export function restoreSnapshot(raw) {
  let snap;
  try {
    snap = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!snap || typeof snap !== 'object' || snap.format !== SNAPSHOT_FORMAT) return null;
  if (snap.version !== SNAPSHOT_VERSION) return null;
  if (!isInt(snap.seq) || snap.seq < 0 || !isInt(snap.at)) return null;
  if (!isStr(snap.head) || !/^[0-9a-f]{64}$/.test(snap.head)) return null;
  if (!Array.isArray(snap.lots) || !Array.isArray(snap.orders)) return null;
  if (!snap.money || typeof snap.money !== 'object') return null;
  if (!isInt(snap.money.received) || !isInt(snap.money.shipped) || !isInt(snap.money.writtenOff)) return null;

  const state = createState();
  state.seq = snap.seq;
  state.at = snap.at;
  state.head = snap.head;
  state.received = snap.money.received;
  state.shipped = snap.money.shipped;
  state.writtenOff = snap.money.writtenOff;
  for (const raw of snap.keys ?? []) {
    if (!raw || !isStr(raw.key) || !isInt(raw.seq)) return null;
    if (raw.fp !== null && raw.fp !== undefined && !isStr(raw.fp)) return null;
    if (raw.type !== null && raw.type !== undefined && !isStr(raw.type)) return null;
    if (raw.data !== null && raw.data !== undefined && typeof raw.data !== 'object') return null;
    state.keys.set(raw.key, {
      seq: raw.seq, key: raw.key, fp: raw.fp ?? null, type: raw.type ?? null,
      at: isInt(raw.at) ? raw.at : 0, data: raw.data ?? null,
    });
  }

  for (const raw of snap.lots) {
    if (!raw || !isStr(raw.warehouse) || !isStr(raw.sku) || !isStr(raw.lot)) return null;
    if (!isInt(raw.onHand) || !isInt(raw.cost) || raw.onHand < 0 || raw.cost < 0) return null;
    if (raw.expires !== null && raw.expires !== undefined && !isStr(raw.expires)) return null;
    if (!isInt(raw.orderSeq ?? 0) || !isInt(raw.orderLine ?? 0)) return null;
    const key = lotKey(raw.warehouse, raw.sku, raw.lot);
    if (state.lots.has(key)) return null;
    state.lots.set(key, {
      warehouse: raw.warehouse,
      sku: raw.sku,
      lot: raw.lot,
      expires: raw.expires ?? null,
      onHand: raw.onHand,
      cost: raw.cost,
      orderSeq: raw.orderSeq ?? 0,
      orderLine: raw.orderLine ?? 0,
      reservedBy: new Map(),
    });
  }
  for (const raw of snap.orders) {
    if (!raw || !isStr(raw.orderId) || !Array.isArray(raw.allocations)) return null;
    if (raw.expiresAt !== null && raw.expiresAt !== undefined && !isInt(raw.expiresAt)) return null;
    if (!Array.isArray(raw.shipments) || !Array.isArray(raw.returns)) return null;
    const order = {
      orderId: raw.orderId,
      expiresAt: raw.expiresAt ?? null,
      cancelled: Boolean(raw.cancelled),
      allocations: raw.allocations.map((a) => ({ ...a })),
      shipments: raw.shipments.map((s) => ({ items: (s.items ?? []).map((i) => ({ ...i })) })),
      returns: raw.returns.map((s) => ({ items: (s.items ?? []).map((i) => ({ ...i })) })),
      log: Array.isArray(raw.log)
        ? raw.log.map((e) => ({ type: e.type, items: (e.items ?? []).map((i) => ({ ...i })) }))
        : orderLogOf(raw),
    };
    state.orders.set(raw.orderId, order);
    // Резервы, которые заказ ещё держит: всё распределённое минус отгруженное.
    if (!order.cancelled) {
      const held = new Map();
      const touch = (item, sign) => {
        const key = lotKey(item.warehouse, item.sku, item.lot);
        held.set(key, (held.get(key) ?? 0) + sign * item.qty);
      };
      for (const a of order.allocations) touch(a, 1);
      for (const s of order.shipments) for (const i of s.items) touch(i, -1);
      for (const [key, qty] of held) {
        if (qty <= 0) continue;
        const lot = state.lots.get(key);
        if (lot) lot.reservedBy.set(order.orderId, (lot.reservedBy.get(order.orderId) ?? 0) + qty);
      }
    }
  }
  return state;
}
