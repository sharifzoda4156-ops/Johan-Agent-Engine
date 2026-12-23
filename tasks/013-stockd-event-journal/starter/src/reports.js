import { AppError } from './errors.js';
import { isFresh } from './state.js';

export function stockReport(state, { sku, warehouse } = {}) {
  const items = {};
  for (const lot of state.lots) {
    if ((sku && lot.sku !== sku) || (warehouse && lot.warehouse !== warehouse) || lot.qty === 0) continue;
    const item = (items[`${lot.warehouse}/${lot.sku}`] ??= {
      warehouse: lot.warehouse, sku: lot.sku, onHand: 0, reserved: 0, available: 0, cost: 0,
    });
    item.onHand += lot.qty;
    item.reserved += lot.reserved;
    if (isFresh(lot)) item.available += lot.qty - lot.reserved;
    item.cost += lot.qty * lot.unitCost;
  }
  return { asOf: Date.now(), items: Object.values(items).sort((a, b) => (a.warehouse + a.sku).localeCompare(b.warehouse + b.sku)) };
}

export function orderReport(state, id) {
  const order = state.orders[id];
  if (!order) throw new AppError('ORDER_NOT_FOUND', `нет заказа ${id}`);
  return { orderId: id, status: order.status, expiresAt: order.expiresAt, lines: order.lines };
}
