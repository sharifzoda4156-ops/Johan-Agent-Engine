import sys

from .check import check

if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.stdout.write('{"error":"BAD_FILE"}\n')
        sys.exit(2)
    text, code = check(sys.argv[1])
    sys.stdout.write(text)
    sys.exit(code)
