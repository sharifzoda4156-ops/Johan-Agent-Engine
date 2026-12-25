import sys

from .check import canonical_json, check_result


def main():
    if len(sys.argv) < 2:
        sys.stdout.write('{"error":"BAD_FILE"}\n')
        return 2
    result, code = check_result(sys.argv[1])
    sys.stdout.write(canonical_json(result) + '\n')
    return code


if __name__ == '__main__':
    sys.exit(main())
