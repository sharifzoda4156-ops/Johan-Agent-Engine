import sys

from .check import run

if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.stdout.write('{"error":"BAD_FILE"}\n')
        sys.exit(2)
    sys.exit(run(sys.argv[1]))
