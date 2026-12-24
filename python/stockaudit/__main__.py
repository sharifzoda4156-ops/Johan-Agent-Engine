"""python3 -m stockaudit КАТАЛОГ [--at МС]"""
import argparse
import sys

from .audit import audit_checked


def main(argv=None):
    parser = argparse.ArgumentParser(prog="stockaudit", add_help=True)
    parser.add_argument("directory")
    parser.add_argument("--at", type=int, default=None, dest="at")
    args = parser.parse_args(argv)

    code, line = audit_checked(args.directory, args.at)
    sys.stdout.write(line + "\n")
    return code


if __name__ == "__main__":
    sys.exit(main())
