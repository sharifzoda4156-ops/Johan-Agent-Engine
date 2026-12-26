import sys

from .check import canonical_json, verify_file

if __name__ == "__main__":
    if len(sys.argv) != 2:
        print(canonical_json({"error": "BAD_FILE"}))
        sys.exit(2)
    code, payload = verify_file(sys.argv[1])
    print(canonical_json(payload))
    sys.exit(code)
