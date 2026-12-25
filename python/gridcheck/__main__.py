import os
import sys

sys.dont_write_bytecode = True


def _remove_own_bytecode():
    # python -m компилирует __main__.py в __pycache__ до выполнения модуля;
    # убираем только этот кэш, чтобы команда ничего не оставляла на диске.
    cache = os.path.join(os.path.dirname(os.path.abspath(__file__)), '__pycache__')
    try:
        for name in os.listdir(cache):
            if name.startswith('__main__.') and name.endswith('.pyc'):
                os.remove(os.path.join(cache, name))
        if not os.listdir(cache):
            os.rmdir(cache)
    except OSError:
        pass


_remove_own_bytecode()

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
