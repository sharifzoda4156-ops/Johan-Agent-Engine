"""Общие расходы компании: кто платил, за кого, кто кому должен."""


class Ledger:
    def __init__(self, people=None, expenses=None):
        self.people = people or []
        self.expenses = expenses or []

    def add_person(self, name):
        if name not in self.people:
            self.people.append(name)

    def add_expense(self, payer, amount, what, among=None, date=None):
        self.add_person(payer)
        among = among or list(self.people)
        for person in among:
            self.add_person(person)
        self.expenses.append({
            "id": len(self.expenses) + 1,
            "payer": payer,
            "amount": float(amount),
            "what": what,
            "among": among,
            "date": date,
        })
        return self.expenses[-1]

    def remove_expense(self, expense_id):
        del self.expenses[expense_id - 1]

    def balances(self):
        result = {p: 0.0 for p in self.people}
        for e in self.expenses:
            share = round(e["amount"] / len(e["among"]), 2)
            result[e["payer"]] += e["amount"]
            for person in e["among"]:
                result[person] -= share
        return result

    def settle(self):
        """Кто кому переводит."""
        balances = self.balances()
        transfers = []
        for debtor, d in balances.items():
            if d >= 0:
                continue
            total = sum(b for b in balances.values() if b > 0)
            for creditor, c in balances.items():
                if c <= 0:
                    continue
                transfers.append((debtor, creditor, round(-d * c / total, 2)))
        return transfers
