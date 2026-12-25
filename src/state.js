// Партии и заказы в памяти. apply() вызывается и при выполнении команды, и при проигрывании журнала.
// Здесь же — арифметика склада: стоимость партии, свободное количество, порядок списания.
import { compareCodePoints } from './canonical.js';
import { costShare } from './money.js';

const DAY = 86_400_000;

export function createState() {
  return {
    at: 0, // время последнего события
    seq: 0,
    head: '0'.repeat(64),
    lots: new Map(), // lotKey -> партия
    orders: new Map(), // orderId -> заказ
    received: 0,
    shipped: 0, // за вычетом возвратов
    writtenOff: 0,
    keys: new Map(), // ключ идемпотентности -> { seq, fp, type }
  };
}

export const lotKey = (warehouse, sku, lot) => `${warehouse}\u0000${sku}\u0000${lot}`;

export function splitLotKey(key) {
  const i = key.indexOf('\u0000');
  const j = key.indexOf('\u0000', i + 1);
  return { warehouse: key.slice(0, i), sku: key.slice(i + 1, j), lot: key.slice(j + 1) };
}

/** Партия годна по день expires включительно (UTC), то есть до 00:00 UTC следующего дня. */
export function expiresAtMs(expires) {
  if (expires === null || expires === undefined) return Infinity;
  return Date.parse(`${expires}T00:00:00.000Z`) + DAY;
}

export function isFreshAt(lot, at) {
  return at < expiresAtMs(lot.expires);
}

/** Время команды: часы сервера могут отставать от последнего события. */
export const nowOf = (state, clock) => Math.max(clock(), state.at);

export function findLot(state, warehouse, sku, lot) {
  return state.lots.get(lotKey(warehouse, sku, lot));
}

/** Порядок списания внутри склада: раньше истекает — раньше уходит, бессрочные последними,
 *  при равном сроке — кто раньше впервые поступил (номер события, затем порядок строк). */
export function byConsumptionOrder(a, b) {
  const ea = expiresAtMs(a.expires);
  const eb = expiresAtMs(b.expires);
  if (ea !== eb) return ea < eb ? -1 : 1;
  if (a.orderSeq !== b.orderSeq) return a.orderSeq - b.orderSeq;
  return a.orderLine - b.orderLine;
}

export function lotsOf(state, sku, warehouse) {
  const out = [];
  for (const lot of state.lots.values()) {
    if (lot.sku !== sku) continue;
    if (warehouse !== null && warehouse !== undefined && lot.warehouse !== warehouse) continue;
    out.push(lot);
  }
  out.sort(byConsumptionOrder);
  return out;
}

/** Что из партии держат резервы, действующие в момент at. */
export function reservedBy(state, lot, at) {
  let n = 0;
  for (const [orderId, qty] of lot.reservedBy) {
    const order = state.orders.get(orderId);
    if (!order) continue;
    if (order.expiresAt !== null && at >= order.expiresAt) continue;
    n += qty;
  }
  return n;
}

/** Количество, свободное для новых резервов. */
export function freeOf(state, lot, at) {
  return lot.onHand - reservedBy(state, lot, at);
}

/** Склады, где у sku есть годные партии со свободным количеством, по кодовым точкам. */
export function warehousesWithStock(state, sku, at, only) {
  const set = new Set();
  for (const lot of state.lots.values()) {
    if (lot.sku !== sku) continue;
    if (only !== null && only !== undefined && lot.warehouse !== only) continue;
    if (!isFreshAt(lot, at)) continue;
    if (freeOf(state, lot, at) > 0) set.add(lot.warehouse);
  }
  return [...set].sort(compareCodePoints);
}

/** Сколько товара можно взять с одного склада в момент at: партия должна быть годна
 *  вплоть до момента validUntil (или просто годна, если срок не задан). */
export function freeInWarehouse(state, sku, warehouse, at, validUntil) {
  let n = 0;
  for (const lot of lotsOf(state, sku, warehouse)) {
    if (validUntil !== null && validUntil !== undefined) {
      if (expiresAtMs(lot.expires) < validUntil) continue;
    } else if (!isFreshAt(lot, at)) continue;
    const free = freeOf(state, lot, at);
    if (free > 0) n += free;
  }
  return n;
}

/** Сколько товара доступно этому резерву на подходящих складах. */
export function freeEverywhere(state, sku, only, at, validUntil) {
  return warehousesWithStock(state, sku, at, only)
    .reduce((n, w) => n + freeInWarehouse(state, sku, w, at, validUntil), 0);
}

/** Уходит qty единиц по правилу round(C·q/Q); последние единицы забирают весь остаток. */
export function takeUnits(lot, qty) {
  const cost = lot.onHand === qty ? lot.cost : costShare(lot.cost, qty, lot.onHand);
  lot.onHand -= qty;
  lot.cost -= cost;
  if (lot.onHand === 0) lot.cost = 0;
  return cost;
}

export function addUnits(lot, qty, cost) {
  lot.onHand += qty;
  lot.cost += cost;
}

/** Партии в порядке отчёта: warehouse, sku, lot по кодовым точкам. */
export function lotsForReport(state, filter = {}) {
  const out = [];
  for (const lot of state.lots.values()) {
    if (lot.onHand === 0) continue;
    if (filter.sku != null && lot.sku !== filter.sku) continue;
    if (filter.warehouse != null && lot.warehouse !== filter.warehouse) continue;
    out.push(lot);
  }
  out.sort((a, b) => compareCodePoints(a.warehouse, b.warehouse)
    || compareCodePoints(a.sku, b.sku)
    || compareCodePoints(a.lot, b.lot));
  return out;
}

function newLot(event, line, index, warehouse, sku, lot, expires) {
  return {
    warehouse,
    sku,
    lot,
    expires,
    onHand: 0,
    cost: 0,
    orderSeq: event.seq ?? 0,
    orderLine: index,
    reservedBy: new Map(),
  };
}

/** Применение события к состоянию. Ничего не проверяет: всё решено в событии. */
export function apply(state, event) {
  const { type, data, at } = event;
  state.seq = event.seq ?? state.seq;
  state.at = at;
  if (event.hash) state.head = event.hash;

  switch (type) {
  case 'received': {
    for (let i = 0; i < data.lines.length; i += 1) {
      const line = data.lines[i];
      const key = lotKey(data.warehouse, line.sku, line.lot);
      let lot = state.lots.get(key);
      if (!lot) {
        lot = newLot(event, line, i, data.warehouse, line.sku, line.lot, line.expires ?? null);
        state.lots.set(key, lot);
      }
      addUnits(lot, line.qty, line.cost);
      state.received += line.cost;
    }
    break;
  }
  case 'reserved': {
    const order = {
      orderId: data.orderId,
      expiresAt: data.expiresAt ?? null,
      allocations: data.allocations.map((a) => ({ ...a })),
      shipments: [],
      returns: [],
      log: [], // отгрузки и возвраты по порядку: [{ type: 'shipped'|'returned', items }]
      cancelled: false,
    };
    for (const a of data.allocations) {
      const lot = state.lots.get(lotKey(a.warehouse, a.sku, a.lot));
      if (!lot) continue;
      lot.reservedBy.set(data.orderId, (lot.reservedBy.get(data.orderId) ?? 0) + a.qty);
    }
    state.orders.set(data.orderId, order);
    break;
  }
  case 'shipped': {
    const order = state.orders.get(data.orderId);
    if (!order) break;
    const items = data.items.map((item) => ({ ...item }));
    for (const item of items) {
      const lot = state.lots.get(lotKey(item.warehouse, item.sku, item.lot));
      if (!lot) continue;
      addUnits(lot, -item.qty, -item.cost);
      const left = (lot.reservedBy.get(data.orderId) ?? 0) - item.qty;
      if (left > 0) lot.reservedBy.set(data.orderId, left);
      else lot.reservedBy.delete(data.orderId);
      state.shipped += item.cost;
    }
    order.shipments.push({ items });
    order.log.push({ type: 'shipped', items });
    break;
  }
  case 'cancelled': {
    const order = state.orders.get(data.orderId);
    if (!order) break;
    order.cancelled = true;
    for (const a of order.allocations) {
      const lot = state.lots.get(lotKey(a.warehouse, a.sku, a.lot));
      if (lot) lot.reservedBy.delete(data.orderId);
    }
    break;
  }
  case 'returned': {
    const order = state.orders.get(data.orderId);
    const items = data.items.map((item) => ({ ...item }));
    for (const item of items) {
      const lot = state.lots.get(lotKey(item.warehouse, item.sku, item.lot));
      if (lot) addUnits(lot, item.qty, item.cost);
      state.shipped -= item.cost;
    }
    if (order) {
      order.returns.push({ items });
      order.log.push({ type: 'returned', items });
    }
    break;
  }
  case 'adjusted': {
    const lot = state.lots.get(lotKey(data.warehouse, data.sku, data.lot));
    if (!lot) break;
    if (data.delta > 0) addUnits(lot, data.delta, 0);
    else {
      addUnits(lot, data.delta, -data.cost);
      state.writtenOff += data.cost;
    }
    break;
  }
  case 'transferred': {
    const seq = event.seq ?? 0;
    for (let i = 0; i < data.items.length; i += 1) {
      const item = data.items[i];
      const src = state.lots.get(lotKey(data.from, data.sku, item.lot));
      if (!src) continue;
      const movedCost = takeUnits(src, item.qty);
      const key = lotKey(data.to, data.sku, item.lot);
      let dst = state.lots.get(key);
      if (!dst) {
        dst = newLot(event, item, i, data.to, data.sku, item.lot, src.expires);
        dst.orderSeq = seq;
        dst.orderLine = i;
        state.lots.set(key, dst);
      }
      addUnits(dst, item.qty, movedCost);
    }
    break;
  }
  default:
    throw new Error(`неизвестный тип события ${type}`);
  }
}
