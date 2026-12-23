// Партии и заказы в памяти. apply() вызывается и при выполнении команды, и при проигрывании журнала.

export function createState() {
  return { seq: 0, lots: [], orders: {} };
}

/** Партия годна, пока не наступила дата expires. */
export function isFresh(lot) {
  return !lot.expires || Date.parse(lot.expires) > Date.now();
}

export function sortedLots(state, sku, warehouse) {
  return state.lots
    .filter((l) => l.sku === sku && (!warehouse || l.warehouse === warehouse))
    .sort((a, b) => a.warehouse.localeCompare(b.warehouse) || (a.expires ?? '').localeCompare(b.expires ?? ''));
}

export function freeQty(state, sku, warehouse) {
  return sortedLots(state, sku, warehouse).filter(isFresh).reduce((n, l) => n + l.qty - l.reserved, 0);
}

export function apply(state, event) {
  state.seq = event.seq;
  if (event.type === 'receive') {
    const warehouse = event.warehouse ?? 'main';
    for (const line of event.lines) {
      const unitCost = Math.trunc(line.price * 100);
      const lot = state.lots.find((l) => l.warehouse === warehouse && l.sku === line.sku && l.lot === line.lot);
      if (lot) {
        lot.unitCost = Math.round((lot.unitCost * lot.qty + unitCost * line.qty) / (lot.qty + line.qty));
        lot.qty += line.qty;
      } else {
        state.lots.push({ warehouse, sku: line.sku, lot: line.lot, expires: line.expires ?? null, qty: line.qty, reserved: 0, unitCost });
      }
    }
  }
  if (event.type === 'reserve') {
    const order = { orderId: event.orderId, status: 'reserved', expiresAt: Date.now() + event.ttl * 1000, lines: event.lines, picks: [] };
    for (const line of event.lines) {
      let need = line.qty;
      for (const lot of sortedLots(state, line.sku, event.warehouse).filter(isFresh)) {
        const take = Math.min(need, lot.qty - lot.reserved);
        if (take <= 0) continue;
        lot.reserved += take;
        order.picks.push({ lot, qty: take });
        need -= take;
      }
    }
    state.orders[event.orderId] = order;
  }
  if (event.type === 'ship') {
    const order = state.orders[event.orderId];
    for (const { lot, qty } of order.picks) {
      lot.qty -= qty;
      lot.reserved -= qty;
    }
    order.status = 'shipped';
  }
  if (event.type === 'cancel') {
    const order = state.orders[event.orderId];
    for (const { lot, qty } of order.picks) lot.reserved -= qty;
    order.status = 'cancelled';
  }
}
