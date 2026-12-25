import json


def check(path):
    """Считает ячейки и формулы в файле книги версии 1."""
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    cells = [value for sheet in data["sheets"] for value in sheet["cells"].values()]
    formulas = [value for value in cells if isinstance(value, str) and value.startswith("=")]
    return f"листов {len(data['sheets'])}, ячеек {len(cells)}, формул {len(formulas)}"
