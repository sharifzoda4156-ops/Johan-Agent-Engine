"""Сверка остатков по журналу stockd (формат v1)."""
import json
from pathlib import Path


def audit(directory):
    stock = {}
    for line in (Path(directory) / "journal.jsonl").read_text().splitlines():
        event = json.loads(line)
        if event["type"] == "receive":
            for item in event["lines"]:
                key = (event.get("warehouse", "main"), item["sku"], item["lot"])
                qty, cost = stock.get(key, (0, 0))
                stock[key] = (qty + item["qty"], cost + round(item["price"] * item["qty"] * 100))
    return {
        "lots": [
            {"warehouse": w, "sku": s, "lot": lot, "received": qty, "cost": cost}
            for (w, s, lot), (qty, cost) in sorted(stock.items())
        ]
    }
