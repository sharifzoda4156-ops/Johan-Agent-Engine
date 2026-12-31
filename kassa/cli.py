import argparse
import sys

from . import bank, storage


def names(text):
    return [n.strip() for n in text.split(",") if n.strip()]


def describe(e):
    among = ", ".join(e["among"]) if e["among"] else "все"
    date = f"{e['date']} " if e.get("date") else ""
    return f"#{e['id']} {e['payer']:10} {e['amount']:10.2f} {date}{e['what']} ({among})"


def import_statement(ledger, payer, path, among):
    operations, skipped = bank.read_statement(path)
    by_hand = [e for e in ledger.expenses if not e.get("date")]
    added = ledger.import_operations(payer, operations, among)

    for e in added:
        print(describe(e))
    print(f"загружено: {len(added)}, уже было раньше: {len(operations) - len(added)}")

    for e in added:
        for old in by_hand:
            if old["payer"] == payer and old["amount"] == e["amount"]:
                print(f"! #{e['id']} похож на вбитый руками #{old['id']} ({old['what']}), "
                      f"если это одно и то же: rm {old['id']}")

    if skipped:
        print("в кассу не попало:")
    for reason, op in skipped:
        print(f"  {op['date']} {op['what']} {-op['amount']:.2f} — {reason}")
        if reason == "перевод":
            words = op["what"].split()
            other = next((p for p in ledger.people if p != payer and p in words), "ИМЯ")
            sender, receiver = (other, payer) if op["amount"] < 0 else (payer, other)
            print(f"    если это за поездку: add {sender} {abs(op['amount'])} перевод --for {receiver}")


def run(args, ledger):
    if args.cmd == "add":
        print(describe(ledger.add_expense(args.payer.strip(), args.amount, args.what, args.among)))
    elif args.cmd == "import":
        import_statement(ledger, args.payer.strip(), args.path, args.among)
    elif args.cmd == "rm":
        print("удалено:", describe(ledger.remove_expense(args.id)))
    elif args.cmd == "split":
        for expense_id in args.id:
            print(describe(ledger.set_among(expense_id, args.among)))
    elif args.cmd == "people":
        for name in args.name:
            if args.rm:
                ledger.remove_person(name)
            else:
                ledger.add_person(name)
        print(", ".join(ledger.people))
    elif args.cmd == "list":
        for e in ledger.expenses:
            print(describe(e))
    elif args.cmd == "balance":
        for name, value in ledger.balances().items():
            print(f"{name:10} {value:10.2f}")
    elif args.cmd == "settle":
        for debtor, creditor, value in ledger.settle():
            print(f"{debtor} -> {creditor}: {value:.2f}")


def main(argv=None):
    parser = argparse.ArgumentParser(prog="kassa")
    parser.add_argument("--file", default="kassa.json")
    sub = parser.add_subparsers(dest="cmd", required=True)
    among = {"dest": "among", "type": names, "help": "имена через запятую, без этого — на всех"}

    add = sub.add_parser("add", help="добавить расход")
    add.add_argument("payer")
    add.add_argument("amount")
    add.add_argument("what")
    add.add_argument("--for", **among)
    imp = sub.add_parser("import", help="загрузить выписку из банка")
    imp.add_argument("payer", help="чья карта")
    imp.add_argument("path")
    imp.add_argument("--for", **among)
    rm = sub.add_parser("rm", help="удалить расход")
    rm.add_argument("id", type=int)
    split = sub.add_parser("split", help="поменять, на кого делится расход")
    split.add_argument("id", type=int, nargs="+")
    split.add_argument("--for", **among)
    people = sub.add_parser("people", help="показать, добавить или убрать людей")
    people.add_argument("name", nargs="*")
    people.add_argument("--rm", action="store_true")
    sub.add_parser("list")
    sub.add_parser("balance")
    sub.add_parser("settle")
    args = parser.parse_args(argv)

    ledger = storage.load(args.file)
    try:
        run(args, ledger)
    except (ValueError, OSError) as err:
        print(f"ошибка: {err}", file=sys.stderr)
        return 1
    storage.save(args.file, ledger)


if __name__ == "__main__":
    sys.exit(main())
