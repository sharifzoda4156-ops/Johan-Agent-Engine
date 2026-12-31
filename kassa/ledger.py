"""Общие расходы компании: кто платил, за кого, кто кому должен.

Все расчёты идут в целых копейках, чтобы суммы сходились точно.
"""
from collections import Counter
from decimal import Decimal, InvalidOperation

# Точный перебор растёт как 2^n; для компании больше этой считаем приближённо.
EXACT_LIMIT = 14


def parse_amount(text):
    """'-1 184,35' -> Decimal('-1184.35')"""
    cleaned = "".join(str(text).split()).replace(",", ".").replace("\u2212", "-")
    try:
        amount = Decimal(cleaned).quantize(Decimal("0.01"))
    except InvalidOperation:
        amount = None
    if amount is None or not amount.is_finite():
        raise ValueError(f"не похоже на сумму: {text!r}")
    return amount


def _cents(amount):
    return round(amount * 100)


class Ledger:
    def __init__(self, people=None, expenses=None, imported=None):
        self.people = people or []
        self.expenses = expenses or []
        # Ключи всех загруженных строк выписок. Живут отдельно от расходов,
        # чтобы удалённый расход не вернулся при повторной загрузке.
        self.imported = imported or []

    def add_person(self, name):
        if name not in self.people:
            self.people.append(name)

    def remove_person(self, name):
        if name not in self.people:
            raise ValueError(f"нет такого человека: {name}")
        for e in self.expenses:
            if name == e["payer"] or name in (e["among"] or []):
                raise ValueError(f"{name} есть в расходе #{e['id']}, сначала исправь его")
        self.people.remove(name)

    def add_expense(self, payer, amount, what, among=None, date=None):
        """among=None — на всех, включая тех, кто появится в кассе позже."""
        amount = float(parse_amount(amount))
        self.add_person(payer)
        for person in among or []:
            self.add_person(person)
        self.expenses.append({
            "id": max((e["id"] for e in self.expenses), default=0) + 1,
            "payer": payer,
            "amount": amount,
            "what": what,
            "among": among or None,
            "date": date,
        })
        return self.expenses[-1]

    def find_expense(self, expense_id):
        for e in self.expenses:
            if e["id"] == expense_id:
                return e
        raise ValueError(f"нет расхода #{expense_id}")

    def remove_expense(self, expense_id):
        e = self.find_expense(expense_id)
        self.expenses.remove(e)
        return e

    def set_among(self, expense_id, among=None):
        e = self.find_expense(expense_id)
        for person in among or []:
            self.add_person(person)
        e["among"] = among or None
        return e

    def import_operations(self, payer, operations, among=None):
        """Добавляет операции из выписки, пропуская уже загруженные.

        Одинаковые строки внутри одного файла — это разные покупки, поэтому
        сравниваем количество, а не просто наличие.
        """
        before = Counter(self.imported)
        in_file = Counter()
        added = []
        for op in operations:
            in_file[op["key"]] += 1
            if in_file[op["key"]] <= before[op["key"]]:
                continue
            self.imported.append(op["key"])
            added.append(self.add_expense(payer, op["amount"], op["what"], among, op["date"]))
        return added

    def _balances_cents(self):
        result = {p: 0 for p in self.people}
        extra = Counter()  # сколько лишних копеек уже досталось каждому
        for e in self.expenses:
            among = e["among"] or self.people
            amount = _cents(e["amount"])
            share, rest = divmod(amount, len(among))
            result[e["payer"]] += amount
            for person in among:
                result[person] -= share
            # то, что не делится поровну, — по копейке тем, кому доставалось реже
            for person in sorted(among, key=lambda p: extra[p])[:rest]:
                result[person] -= 1
                extra[person] += 1
        return result

    def balances(self):
        return {p: c / 100 for p, c in self._balances_cents().items()}

    def settle(self):
        """Кто кому переводит: как можно меньше переводов."""
        balances = [(p, c) for p, c in self._balances_cents().items() if c]
        transfers = []
        for group in _split_groups(balances):
            transfers += _settle_group(group)
        return [(d, c, value / 100) for d, c, value in transfers]


def _split_groups(balances):
    """Делит людей на максимум групп, которые рассчитываются внутри себя.

    Группе из k человек нужно не больше k-1 переводов, поэтому чем больше
    групп, тем меньше переводов всего.
    """
    n = len(balances)
    if n > EXACT_LIMIT:
        return [balances]
    size = 1 << n
    total = [0] * size
    best = [0] * size  # сколько раз можно выйти в ноль, набирая mask по одному
    last = [0] * size
    for mask in range(1, size):
        low = (mask & -mask).bit_length() - 1
        total[mask] = total[mask & (mask - 1)] + balances[low][1]
        last[mask] = max((i for i in range(n) if mask >> i & 1),
                         key=lambda i: best[mask ^ (1 << i)])
        best[mask] = best[mask ^ (1 << last[mask])] + (total[mask] == 0)
    groups = []
    mask = size - 1
    while mask:
        if total[mask] == 0:
            groups.append([])
        groups[-1].append(balances[last[mask]])
        mask ^= 1 << last[mask]
    return groups


def _settle_group(group):
    """Самый большой должник платит тому, кому должны больше всех."""
    left = dict(group)
    transfers = []
    while any(left.values()):
        debtor = min(left, key=left.get)
        creditor = max(left, key=left.get)
        value = min(-left[debtor], left[creditor])
        left[debtor] += value
        left[creditor] -= value
        transfers.append((debtor, creditor, value))
    return transfers
