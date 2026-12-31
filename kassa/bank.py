"""Чтение банковской выписки (CSV, как в примеры/vypiska.csv)."""
import csv

from .ledger import parse_amount

COLUMNS = ["Дата операции", "Описание", "Сумма", "Валюта", "Статус"]
CURRENCY = "TJS"


def _decode(raw):
    try:
        return raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        return raw.decode("cp1251")


def read_statement(path):
    """Возвращает (операции в кассу, [(причина, строка выписки), ...] пропущенное).

    Если хоть одну строку не удалось понять — ValueError, чтобы не загрузить
    выписку наполовину незаметно.
    """
    with open(path, "rb") as f:
        lines = _decode(f.read()).splitlines()

    header = next((i for i, line in enumerate(lines) if line.startswith(COLUMNS[0])), None)
    if header is None:
        raise ValueError(f"{path}: не похоже на выписку, нет строки «{COLUMNS[0]};...»")
    names = [c.strip() for c in lines[header].split(";")]
    missing = [c for c in COLUMNS if c not in names]
    if missing:
        raise ValueError(f"{path}: в выписке нет колонок: {', '.join(missing)}")
    card = next((line.split("*")[-1].strip() for line in lines[:header] if "*" in line), "")

    operations, skipped = [], []
    # QUOTE_NONE: банк пишет кавычки в названиях как есть, без экранирования
    rows = csv.reader(lines[header + 1:], delimiter=";", quoting=csv.QUOTE_NONE)
    for number, cells in enumerate(rows, header + 2):
        if not any(c.strip() for c in cells):
            continue
        if len(cells) != len(names):
            raise ValueError(f"{path}, строка {number}: не то количество колонок")
        row = {name: cell.strip() for name, cell in zip(names, cells)}
        try:
            amount = parse_amount(row["Сумма"])
        except ValueError as err:
            raise ValueError(f"{path}, строка {number}: {err}") from None
        date, what = row["Дата операции"], row["Описание"]
        op = {
            "date": date,
            "what": what,
            "amount": -amount,  # списание в выписке с минусом, возврат уменьшает расход
            "key": "|".join([card, date, what, str(amount)]),
        }
        lowered = what.lower()
        if row["Статус"].lower() != "выполнено":
            skipped.append((row["Статус"].lower(), op))
        elif row["Валюта"] != CURRENCY:
            skipped.append((f"валюта {row['Валюта']}", op))
        elif lowered.startswith("перевод"):
            skipped.append(("перевод", op))
        elif amount > 0 and not lowered.startswith("возврат"):
            skipped.append(("поступление", op))
        else:
            operations.append(op)
    return operations, skipped
