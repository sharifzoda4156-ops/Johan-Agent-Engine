import json
import sys

from .check import run_check


def main(argv):
    if len(argv) < 2:
        sys.stdout.write('{"error":"BAD_FILE"}\n')
        return 2
    try:
        code, result = run_check(argv[1])
    except Exception:
        code, result = 2, {"error": "BAD_FILE"}
    sys.stdout.write(json.dumps(result, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n")
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv))
