import argparse
import sys

from . import storage


def main(argv=None):
    parser = argparse.ArgumentParser(prog="kassa")
    parser.add_argument("--file", default="kassa.json")
    sub = parser.add_subparsers(dest="cmd", required=True)
    add = sub.add_parser("add")
    add.add_argument("payer")
    add.add_argument("amount")
    add.add_argument("what")
    add.add_argument("--for", dest="among", help="имена через запятую")
    rm = sub.add_parser("rm")
    rm.add_argument("id", type=int)
    sub.add_parser("list")
    sub.add_parser("balance")
    sub.add_parser("settle")
    args = parser.parse_args(argv)

    ledger = storage.load(args.file)
    if args.cmd == "add":
        among = args.among.split(",") if args.among else None
        e = ledger.add_expense(args.payer, args.amount, args.what, among)
        print(f"#{e['id']} {e['payer']} {e['amount']} {e['what']}")
    elif args.cmd == "rm":
        ledger.remove_expense(args.id)
    elif args.cmd == "list":
        for e in ledger.expenses:
            print(f"#{e['id']} {e['payer']:10} {e['amount']:10.2f} {e['what']} ({', '.join(e['among'])})")
    elif args.cmd == "balance":
        for name, value in ledger.balances().items():
            print(f"{name:10} {value:10.2f}")
    elif args.cmd == "settle":
        for debtor, creditor, value in ledger.settle():
            print(f"{debtor} -> {creditor}: {value:.2f}")
    storage.save(args.file, ledger)


if __name__ == "__main__":
    sys.exit(main())
