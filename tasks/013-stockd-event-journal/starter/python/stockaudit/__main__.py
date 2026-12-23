"""python3 -m stockaudit КАТАЛОГ"""
import json
import sys

from . import audit

print(json.dumps(audit(sys.argv[1])))
