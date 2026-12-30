import json
import sys

from .check import check

if __name__ == "__main__":
    result, status = check(sys.argv[1]) if len(sys.argv) == 2 else ({"error": "BAD_FILE"}, 2)
    line = json.dumps(result, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n"
    sys.stdout.buffer.write(line.encode("utf-8", errors="backslashreplace"))
    sys.exit(status)
