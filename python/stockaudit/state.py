"""Проигрывание журнала v2: партии, заказы, деньги. Повторяет правила раздела 2 на Python."""
import datetime

DAY_MS = 86_400_000


class InvalidHistory(Exception):
    """Событие невозможно при верных хешах."""

    def __init__(self, seq):
        super().__init__(seq)
        self.seq = seq


def expires_at_ms(expires):
    """Партия годна по день expires включительно (UTC), то есть до 00:00 UTC следующего дня."""
    if expires is None:
        return None
    d = datetime.date.fromisoformat(expires)
    start = datetime.datetime(d.year, d.month, d.day, tzinfo=datetime.timezone.utc)
    return int(start.timestamp()) * 1000 + DAY_MS


def is_fresh(lot, at):
    limit = expires_at_ms(lot["expires"])
    return limit is None or at < limit


def cost_share(cost, qty, total):
    """round(C*q/Q), половина цента вверх."""
    if total <= 0:
        raise InvalidHistory(0)
    return (2 * cost * qty + total) // (2 * total)


class State:
    def __init__(self):
        self.at = 0
        self.seq = 0
        self.head = "0" * 64
        self.lots = {}  # (warehouse, sku, lot) -> dict
        self.orders = {}  # orderId -> dict
        self.received = 0
        self.shipped = 0
        self.written_off = 0

    def lot(self, warehouse, sku, lot):
        return self.lots.get((warehouse, sku, lot))

    def reserved_by(self, lot, at):
        total = 0
        for order_id, qty in lot["reserved_by"].items():
            order = self.orders.get(order_id)
            if order is None:
                continue
            exp = order["expires_at"]
            if exp is not None and at >= exp:
                continue
            total += qty
        return total

    def free_of(self, lot, at):
        return lot["on_hand"] - self.reserved_by(lot, at)

    def on_hand_cost(self):
        return sum(lot["cost"] for lot in self.lots.values())

    def add_units(self, lot, qty, cost):
        lot["on_hand"] += qty
        lot["cost"] += cost

    def take_units(self, lot, qty):
        if qty == lot["on_hand"]:
            cost = lot["cost"]
        else:
            cost = cost_share(lot["cost"], qty, lot["on_hand"])
        lot["on_hand"] -= qty
        lot["cost"] -= cost
        if lot["on_hand"] == 0:
            lot["cost"] = 0
        return cost


def apply_event(state, event):
    """Применяет событие; бросает InvalidHistory(seq), если событие невозможно."""
    seq = event["seq"]
    kind = event["type"]
    data = event["data"]
    state.seq = seq
    state.at = event["at"]
    state.head = event["hash"]
    try:
        _apply(state, event, seq, kind, data)
    except (KeyError, TypeError, ValueError):
        raise InvalidHistory(seq)
    # Инварианты после каждого события: остатки и деньги не уходят в минус,
    # при нулевом остатке стоимость нулевая, деньги не теряются.
    for lot in state.lots.values():
        if lot["on_hand"] < 0 or lot["cost"] < 0:
            raise InvalidHistory(seq)
        if lot["on_hand"] == 0 and lot["cost"] != 0:
            raise InvalidHistory(seq)
    if state.received != state.on_hand_cost() + state.shipped + state.written_off:
        raise InvalidHistory(seq)


def _apply(state, event, seq, kind, data):

    if kind == "received":
        warehouse = data["warehouse"]
        for index, line in enumerate(data["lines"]):
            key = (warehouse, line["sku"], line["lot"])
            lot = state.lots.get(key)
            if lot is None:
                lot = {
                    "warehouse": warehouse,
                    "sku": line["sku"],
                    "lot": line["lot"],
                    "expires": line.get("expires"),
                    "on_hand": 0,
                    "cost": 0,
                    "order_seq": seq,
                    "order_line": index,
                    "reserved_by": {},
                }
                state.lots[key] = lot
            if line["qty"] <= 0 or line["cost"] < 0:
                raise InvalidHistory(seq)
            state.add_units(lot, line["qty"], line["cost"])
            state.received += line["cost"]
        return

    if kind == "reserved":
        order_id = data["orderId"]
        if order_id in state.orders:
            raise InvalidHistory(seq)
        order = {
            "order_id": order_id,
            "expires_at": data.get("expiresAt"),
            "allocations": [dict(a) for a in data["allocations"]],
            "shipments": [],
            "returns": [],
            "cancelled": False,
            "shipped_qty": {},  # (warehouse, sku, lot) -> отгружено
            "returned_qty": {},  # (warehouse, sku, lot) -> возвращено
        }
        for a in data["allocations"]:
            lot = state.lots.get((a["warehouse"], a["sku"], a["lot"]))
            if lot is None:
                raise InvalidHistory(seq)
            free = state.free_of(lot, state.at)
            if a["qty"] <= 0 or free < a["qty"]:
                raise InvalidHistory(seq)
            lot["reserved_by"][order_id] = lot["reserved_by"].get(order_id, 0) + a["qty"]
        state.orders[order_id] = order
        return

    if kind == "shipped":
        order = state.orders.get(data["orderId"])
        if order is None:
            raise InvalidHistory(seq)
        if order["cancelled"]:
            raise InvalidHistory(seq)
        items = [dict(i) for i in data["items"]]
        if not items:
            raise InvalidHistory(seq)
        for item in items:
            lot = state.lots.get((item["warehouse"], item["sku"], item["lot"]))
            if lot is None:
                raise InvalidHistory(seq)
            held = lot["reserved_by"].get(data["orderId"], 0)
            if item["qty"] <= 0 or item["qty"] > held:
                raise InvalidHistory(seq)
            if item["qty"] > lot["on_hand"] or item["cost"] > lot["cost"] or item["cost"] < 0:
                raise InvalidHistory(seq)

            state.add_units(lot, -item["qty"], -item["cost"])
            left = held - item["qty"]
            if left > 0:
                lot["reserved_by"][data["orderId"]] = left
            else:
                lot["reserved_by"].pop(data["orderId"], None)
            state.shipped += item["cost"]
            order["shipped_qty"][item["sku"]] = order["shipped_qty"].get(item["sku"], 0) + item["qty"]
        order["shipments"].append({"items": items})
        return

    if kind == "cancelled":
        order = state.orders.get(data["orderId"])
        if order is None:
            raise InvalidHistory(seq)
        if order["cancelled"]:
            raise InvalidHistory(seq)
        order["cancelled"] = True
        for a in order["allocations"]:
            lot = state.lots.get((a["warehouse"], a["sku"], a["lot"]))
            if lot is None:
                raise InvalidHistory(seq)
            lot["reserved_by"].pop(data["orderId"], None)
        return

    if kind == "returned":
        order = state.orders.get(data["orderId"])
        if order is None:
            raise InvalidHistory(seq)
        items = [dict(i) for i in data["items"]]
        if not items:
            raise InvalidHistory(seq)
        for item in items:
            lot = state.lots.get((item["warehouse"], item["sku"], item["lot"]))
            if lot is None:
                raise InvalidHistory(seq)
            if item["qty"] <= 0 or item["cost"] < 0:
                raise InvalidHistory(seq)
            shipped = order["shipped_qty"].get(item["sku"], 0)
            returned = order["returned_qty"].get(item["sku"], 0)
            if returned + item["qty"] > shipped:
                raise InvalidHistory(seq)
            order["returned_qty"][item["sku"]] = returned + item["qty"]
            state.add_units(lot, item["qty"], item["cost"])
            state.shipped -= item["cost"]
        order["returns"].append({"items": items})
        return

    if kind == "adjusted":
        lot = state.lots.get((data["warehouse"], data["sku"], data["lot"]))
        if lot is None:
            raise InvalidHistory(seq)
        delta = data["delta"]
        if delta > 0:
            state.add_units(lot, delta, 0)
        else:
            if -delta > state.free_of(lot, state.at):
                raise InvalidHistory(seq)
            if data["cost"] > lot["cost"] or data["cost"] < 0:
                raise InvalidHistory(seq)
            state.add_units(lot, delta, -data["cost"])
            state.written_off += data["cost"]
        return

    if kind == "transferred":
        warehouse_from = data["from"]
        warehouse_to = data["to"]
        items = data["items"]
        if not items:
            raise InvalidHistory(seq)
        for index, item in enumerate(items):
            src = state.lots.get((warehouse_from, data["sku"], item["lot"]))
            if src is None:
                raise InvalidHistory(seq)
            if item["qty"] <= 0 or item["qty"] > state.free_of(src, state.at):
                raise InvalidHistory(seq)
            moved = state.take_units(src, item["qty"])
            key = (warehouse_to, data["sku"], item["lot"])
            dst = state.lots.get(key)
            if dst is None:
                dst = {
                    "warehouse": warehouse_to,
                    "sku": data["sku"],
                    "lot": item["lot"],
                    "expires": src["expires"],
                    "on_hand": 0,
                    "cost": 0,
                    "order_seq": seq,
                    "order_line": index,
                    "reserved_by": {},
                }
                state.lots[key] = dst
            state.add_units(dst, item["qty"], moved)
        return

    raise InvalidHistory(seq)
