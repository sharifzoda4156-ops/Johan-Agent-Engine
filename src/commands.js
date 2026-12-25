// Проверка правил команды и решение о записи журнала.
import { compareCodePoints } from './canonical.js';
import { AppError } from './errors.js';
import { costShare, mul } from './money.js';
import {
  expiresAtMs, freeEverywhere, freeInWarehouse, freeOf, isFreshAt, lotKey, lotsOf,
  warehousesWithStock,
} from './state.js';

/** Доли доставки: пропорционально qty*unitCost (если все нули — пропорционально qty),
 *  метод наибольших остатков, при равных остатках цент получает более ранняя строка. */
function freightShares(lines, freight) {
  const n = lines.length;
  const shares = new Array(n).fill(0);
  if (freight === 0 || n === 0) return shares;
  const byCost = lines.map((l) => mul(l.qty, l.unitCost));
  const totalCost = byCost.reduce((a, b) => a + b, 0n);
  const weights = totalCost === 0n ? lines.map((l) => BigInt(l.qty)) : byCost;
  const base = weights.reduce((a, b) => a + b, 0n);
  if (base === 0n) return shares;

  const remainders = [];
  let assigned = 0;
  for (let i = 0; i < n; i += 1) {
    const num = BigInt(freight) * weights[i];
    shares[i] = Number(num / base);
    assigned += shares[i];
    remainders.push({ i, r: num % base });
  }
  remainders.sort((a, b) => (a.r === b.r ? a.i - b.i : (a.r > b.r ? -1 : 1)));
  let left = freight - assigned;
  for (let k = 0; left > 0; k += 1) {
    shares[remainders[k % n].i] += 1;
    left -= 1;
  }
  return shares;
}

/** Срок годности пары sku + lot один на все склады. */
function checkKnownExpiry(state, sku, lot, expires) {
  for (const l of state.lots.values()) {
    if (l.sku === sku && l.lot === lot) {
      if (l.expires !== expires) {
        throw new AppError('LOT_MISMATCH', `у партии ${sku}/${lot} другой срок годности`);
      }
      return;
    }
  }
}

function receivePlan(state, cmd) {
  const shares = freightShares(cmd.lines, cmd.freight);
  for (const l of cmd.lines) checkKnownExpiry(state, l.sku, l.lot, l.expires);
  const plan = [];
  for (let i = 0; i < cmd.lines.length; i += 1) {
    const l = cmd.lines[i];
    for (const other of plan) {
      if (other.sku === l.sku && other.lot === l.lot && other.expires !== l.expires) {
        throw new AppError('LOT_MISMATCH', `у партии ${l.sku}/${l.lot} другой срок годности`);
      }
    }
    plan.push({
      sku: l.sku,
      lot: l.lot,
      qty: l.qty,
      cost: Number(mul(l.qty, l.unitCost)) + shares[i],
      expires: l.expires,
    });
  }
  return { warehouse: cmd.warehouse, lines: plan };
}

/** Подбор партий для резерва: всё или ничего. Весь заказ идёт с первого по порядку склада,
 *  который покрывает его целиком; если такого нет — каждая строка набирается по складам.
 *  validUntil — до какого момента партия должна быть годна (null — только на момент at). */
export function planReserve(state, cmd, at, validUntil) {
  const short = cmd.lines
    .map((l) => ({
      sku: l.sku,
      requested: l.qty,
      available: freeEverywhere(state, l.sku, cmd.warehouse, at, validUntil),
    }))
    .filter((l) => l.available < l.requested);
  if (short.length) throw new AppError('INSUFFICIENT_STOCK', 'недостаточно товара', { lines: short });

  const allocations = [];
  if (cmd.warehouse != null) {
    for (const l of cmd.lines) takeFrom(state, l.sku, cmd.warehouse, l.qty, at, validUntil, allocations);
    return allocations;
  }
  const set = new Set();
  for (const l of cmd.lines) {
    for (const w of warehousesWithStock(state, l.sku, at, null)) set.add(w);
  }
  const shops = [...set].sort(compareCodePoints);
  const whole = shops.find((w) => cmd.lines.every(
    (l) => freeInWarehouse(state, l.sku, w, at, validUntil) >= l.qty,
  ));
  if (whole !== undefined) {
    for (const l of cmd.lines) takeFrom(state, l.sku, whole, l.qty, at, validUntil, allocations);
    return allocations;
  }
  for (const l of cmd.lines) {
    let left = l.qty;
    for (const w of shops) {
      if (left === 0) break;
      const take = Math.min(left, freeInWarehouse(state, l.sku, w, at, validUntil));
      if (take <= 0) continue;
      takeFrom(state, l.sku, w, take, at, validUntil, allocations);
      left -= take;
    }
  }
  return allocations;
}

function takeFrom(state, sku, warehouse, qty, at, validUntil, out) {
  let left = qty;
  for (const lot of lotsOf(state, sku, warehouse)) {
    if (left === 0) break;
    if (validUntil === null) {
      if (!isFreshAt(lot, at)) continue;
    } else if (expiresAtMs(lot.expires) < validUntil) continue;
    const free = freeOf(state, lot, at);
    if (free <= 0) continue;
    const take = Math.min(left, free);
    out.push({ sku, warehouse, lot: lot.lot, qty: take });
    left -= take;
  }
}

/** Что из резерва ещё не обработано: allocations минус отгруженное, в порядке allocations. */
export function orderRemaining(order) {
  const left = new Map();
  const keys = [];
  const add = (sku, warehouse, lot, qty) => {
    const key = lotKey(warehouse, sku, lot);
    if (!left.has(key)) keys.push(key);
    left.set(key, (left.get(key) ?? 0) + qty);
  };
  for (const a of order.allocations) add(a.sku, a.warehouse, a.lot, a.qty);
  for (const s of order.shipments) for (const i of s.items) add(i.sku, i.warehouse, i.lot, -i.qty);
  const out = [];
  for (const key of keys) {
    const qty = left.get(key);
    if (qty > 0) {
      const [warehouse, sku, lot] = key.split('\u0000');
      out.push({ sku, warehouse, lot, qty });
    }
  }
  return out;
}

function checksForAction(state, orderId, at) {
  const order = state.orders.get(orderId);
  if (!order) throw new AppError('ORDER_NOT_FOUND', `нет заказа ${orderId}`);
  if (order.cancelled) throw new AppError('ORDER_CLOSED', `заказ ${orderId} отменён`);
  const remaining = orderRemaining(order);
  if (remaining.length === 0) throw new AppError('ORDER_CLOSED', `заказ ${orderId} отгружен целиком`);
  if (order.expiresAt !== null && at >= order.expiresAt) {
    throw new AppError('RESERVATION_EXPIRED', `резерв заказа ${orderId} истёк`);
  }
  return { order, remaining };
}

function shipPlan(state, cmd, at, legacy = false) {
  const { remaining } = checksForAction(state, cmd.orderId, at);
  const have = new Map();
  for (const r of remaining) have.set(r.sku, (have.get(r.sku) ?? 0) + r.qty);

  const want = new Map();
  if (cmd.lines === null) {
    for (const [sku, qty] of have) want.set(sku, qty);
  } else {
    for (const l of cmd.lines) {
      if ((have.get(l.sku) ?? 0) < l.qty) {
        throw new AppError('SHIP_EXCEEDS_RESERVED', `в резерве ${cmd.orderId} нет столько ${l.sku}`);
      }
      want.set(l.sku, l.qty);
    }
  }

  // Копим остатки партии по мере решения: две строки из одной партии должны видеть убыль.
  const running = new Map();
  const lotOf = (r) => {
    const key = lotKey(r.warehouse, r.sku, r.lot);
    if (!running.has(key)) {
      const lot = state.lots.get(key);
      if (!lot || (!legacy && !isFreshAt(lot, at))) {
        throw new AppError('LOT_EXPIRED', `партия ${r.sku}/${r.lot} уже негодна`);
      }
      running.set(key, { onHand: lot.onHand, cost: lot.cost, expires: lot.expires });
    }
    return running.get(key);
  };

  const items = [];
  for (const r of remaining) {
    const take = Math.min(want.get(r.sku) ?? 0, r.qty);
    if (take <= 0) continue;
    want.set(r.sku, want.get(r.sku) - take);
    const lot = lotOf(r);
    const cost = lot.onHand === take ? lot.cost : costShare(lot.cost, take, lot.onHand);
    lot.onHand -= take;
    lot.cost -= cost;
    if (lot.onHand === 0) lot.cost = 0;
    items.push({ sku: r.sku, warehouse: r.warehouse, lot: r.lot, qty: take, cost });
  }
  return { orderId: cmd.orderId, items };
}

/** Что из отгруженного ещё не возвращено, по партиям. */
function outstanding(order) {
  const out = new Map();
  const touch = (item, sign) => {
    const key = lotKey(item.warehouse, item.sku, item.lot);
    out.set(key, (out.get(key) ?? 0) + sign * item.qty);
  };
  for (const s of order.shipments) for (const i of s.items) touch(i, 1);
  for (const r of order.returns) for (const i of r.items) touch(i, -1);
  return out;
}

function returnPlan(state, cmd) {
  const order = state.orders.get(cmd.orderId);
  if (!order) throw new AppError('ORDER_NOT_FOUND', `нет заказа ${cmd.orderId}`);
  const left = outstanding(order);
  const bySku = new Map();
  for (const [key, qty] of left) {
    const sku = key.split('\u0000')[1];
    bySku.set(sku, (bySku.get(sku) ?? 0) + qty);
  }
  for (const l of cmd.lines) {
    if ((bySku.get(l.sku) ?? 0) < l.qty) {
      throw new AppError('RETURN_EXCEEDS_SHIPPED', `возврат ${l.sku} больше отгруженного`);
    }
  }

  // Возврат идёт с последних отгруженных единиц. Журнал заказа (отгрузки и возвраты в
  // порядке событий) даёт остаток каждой строки отгрузки: прошлый возврат списывает с конца
  // ровно так же. Для строки отгрузки — остаток количества и стоимости; стоимость части
  // возврата round(остаток_стоимости · take / остаток_кол-ва), последняя забирает остаток.
  const used = []; // строки отгрузок с учётом возвратов: { sku, warehouse, lot, qty, cost, back, backCost }
  for (const e of order.log ?? []) {
    if (e.type === 'shipped') {
      for (const i of e.items) {
        used.push({ sku: i.sku, warehouse: i.warehouse, lot: i.lot, qty: i.qty, cost: i.cost, back: 0, backCost: 0 });
      }
      continue;
    }
    // Прошлый возврат: его строки идут с конца списка строк отгрузок, как их тогда и брали.
    let li = used.length - 1;
    for (let bi = e.items.length - 1; bi >= 0; bi -= 1) {
      const b = e.items[bi];
      let need = b.qty;
      let costLeft = b.cost;
      while (need > 0 && li >= 0) {
        const t = used[li];
        const restQty = t.qty - t.back;
        const same = t.sku === b.sku && t.warehouse === b.warehouse && t.lot === b.lot;
        if (restQty <= 0 || !same) { li -= 1; continue; }
        const n = Math.min(need, restQty);
        const restCost = t.cost - t.backCost;
        const c = n === restQty ? restCost : Math.min(costLeft, costShare(restCost, n, restQty));
        t.back += n;
        t.backCost += c;
        need -= n;
        costLeft -= c;
        if (n === restQty) li -= 1;
      }
    }
  }

  // Сколько каждой строки отгрузки ещё не возвращено.
  const rest = used.map((t) => ({ ...t, qty: t.qty - t.back, cost: t.cost - t.backCost }));
  const want = new Map(cmd.lines.map((l) => [l.sku, l.qty]));
  const items = [];
  for (let li = rest.length - 1; li >= 0; li -= 1) {
    const t = rest[li];
    const need = want.get(t.sku) ?? 0;
    if (need <= 0 || t.qty <= 0) continue;
    const key = lotKey(t.warehouse, t.sku, t.lot);
    const take = Math.min(need, left.get(key) ?? 0, t.qty);
    if (take <= 0) continue;
    const cost = take === t.qty ? t.cost : costShare(t.cost, take, t.qty);
    items.push({ sku: t.sku, warehouse: t.warehouse, lot: t.lot, qty: take, cost });
    left.set(key, (left.get(key) ?? 0) - take);
    want.set(t.sku, need - take);
    t.qty -= take;
    t.cost -= cost;
  }
  return { orderId: cmd.orderId, items };
}

function adjustPlan(state, cmd, at) {
  const lot = state.lots.get(lotKey(cmd.warehouse, cmd.sku, cmd.lot));
  if (!lot) throw new AppError('LOT_NOT_FOUND', `нет партии ${cmd.sku}/${cmd.lot}`);
  if (cmd.delta > 0) return { cost: 0 };
  const free = freeOf(state, lot, at);
  const need = -cmd.delta;
  if (free < need) {
    throw new AppError('INSUFFICIENT_STOCK', 'недостаточно товара', {
      lines: [{ sku: cmd.sku, requested: need, available: free }],
    });
  }
  return { cost: need === lot.onHand ? lot.cost : costShare(lot.cost, need, lot.onHand) };
}

function transferPlan(state, cmd, at) {
  const have = freeInWarehouse(state, cmd.sku, cmd.from, at, null);
  if (have < cmd.qty) {
    throw new AppError('INSUFFICIENT_STOCK', 'недостаточно товара', {
      lines: [{ sku: cmd.sku, requested: cmd.qty, available: have }],
    });
  }
  const items = [];
  let left = cmd.qty;
  for (const lot of lotsOf(state, cmd.sku, cmd.from)) {
    if (left === 0) break;
    if (!isFreshAt(lot, at)) continue;
    const free = freeOf(state, lot, at);
    if (free <= 0) continue;
    const take = Math.min(left, free);
    const cost = take === lot.onHand ? lot.cost : costShare(lot.cost, take, lot.onHand);
    items.push({ lot: lot.lot, qty: take, cost });
    left -= take;
  }
  return { from: cmd.from, to: cmd.to, sku: cmd.sku, items };
}

/** Правила команды: возвращает {type, data} события или бросает AppError. */
export function toEvent(state, type, cmd, at) {
  switch (type) {
  case 'receive':
    return { type: 'received', data: receivePlan(state, cmd) };
  case 'reserve': {
    if (state.orders.has(cmd.orderId)) throw new AppError('ORDER_EXISTS', `заказ ${cmd.orderId} уже есть`);
    const expiresAt = cmd.ttl === null ? null : at + cmd.ttl * 1000;
    const allocations = planReserve(state, cmd, at, expiresAt);
    return { type: 'reserved', data: { orderId: cmd.orderId, expiresAt, allocations } };
  }
  case 'ship':
    return { type: 'shipped', data: shipPlan(state, cmd, at) };
  case 'cancel':
    checksForAction(state, cmd.orderId, at); // порядок проверок совпадает с ship
    return { type: 'cancelled', data: { orderId: cmd.orderId } };
  case 'return':
    return { type: 'returned', data: returnPlan(state, cmd) };
  case 'adjust': {
    const plan = adjustPlan(state, cmd, at);
    return {
      type: 'adjusted',
      data: {
        warehouse: cmd.warehouse,
        sku: cmd.sku,
        lot: cmd.lot,
        delta: cmd.delta,
        reason: cmd.reason,
        cost: plan.cost,
      },
    };
  }
  case 'transfer':
    return { type: 'transferred', data: transferPlan(state, cmd, at) };
  default:
    throw new AppError('NOT_FOUND', `неизвестная команда ${type}`);
  }
}

/** Статус заказа и его количества в момент at. */
export function orderState(order, at) {
  const remaining = orderRemaining(order);
  let shippedAll = 0;
  for (const s of order.shipments) for (const i of s.items) shippedAll += i.qty;
  let returnedAll = 0;
  for (const r of order.returns) for (const i of r.items) returnedAll += i.qty;
  let ordered = 0;
  for (const a of order.allocations) ordered += a.qty;
  let status;
  if (order.cancelled) status = 'cancelled';
  else if (remaining.length === 0) status = 'shipped';
  else if (order.expiresAt !== null && at >= order.expiresAt) status = 'expired';
  else if (shippedAll > 0) status = 'partial';
  else status = 'reserved';
  return { remaining, shippedAll, returnedAll, ordered, status };
}
