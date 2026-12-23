// Проверка правил команды и подготовка записи журнала.
import { AppError } from './errors.js';
import { freeQty } from './state.js';

function openOrder(state, id) {
  const order = state.orders[id];
  if (!order) throw new AppError('ORDER_NOT_FOUND', `нет заказа ${id}`);
  if (order.status !== 'reserved') throw new AppError('ORDER_CLOSED', `заказ ${id} закрыт`);
  return order;
}

export function toEvent(state, type, cmd) {
  if (type === 'receive') {
    return {
      type,
      warehouse: cmd.warehouse,
      // В журнале цены в евро.
      lines: cmd.lines.map(({ unitCost, ...line }) => ({ ...line, price: unitCost / 100 })),
    };
  }
  if (type === 'reserve') {
    if (state.orders[cmd.orderId]) throw new AppError('ORDER_EXISTS', `заказ ${cmd.orderId} уже есть`);
    const short = cmd.lines
      .map((l) => ({ sku: l.sku, requested: l.qty, available: freeQty(state, l.sku, cmd.warehouse) }))
      .filter((l) => l.available < l.requested);
    if (short.length) throw new AppError('INSUFFICIENT_STOCK', 'недостаточно товара', { lines: short });
    return { type, orderId: cmd.orderId, ttl: cmd.ttl, warehouse: cmd.warehouse ?? undefined, lines: cmd.lines };
  }
  openOrder(state, cmd.orderId);
  return { type, orderId: cmd.orderId };
}
