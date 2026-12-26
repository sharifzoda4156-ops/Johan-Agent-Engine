import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

from gridcheck.check import canonical_json, check, check_result

PY_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLI = [sys.executable, '-m', 'gridcheck']


def cell(inp, typ, val):
    return {'input': inp, 'type': typ, 'value': val}


def book(sheets, names=None, v=2, rev=0, history=None):
    data = {'v': v, 'rev': rev, 'sheets': sheets, 'names': names or {}}
    if history is not None:
        data['history'] = history
    return data


def sheet(name, cells):
    return {'name': name, 'cells': cells}


class CheckTest(unittest.TestCase):
    def write(self, data):
        d = tempfile.mkdtemp(prefix='gridcheck-')
        path = os.path.join(d, 'book.json')
        with open(path, 'w', encoding='utf-8') as f:
            if isinstance(data, str):
                f.write(data)
            else:
                json.dump(data, f, ensure_ascii=False)
        return path

    def run_cli(self, path):
        return subprocess.run(CLI + [path], cwd=PY_DIR, capture_output=True, text=True)

    def test_ok_and_counts_canonical(self):
        cells = {
            'A1': cell('0.1', 'number', '0.1'),
            'A2': cell('0.2', 'number', '0.2'),
            'A3': cell('=A1+A2', 'number', '0.3'),
            'B1': cell("'5", 'text', '5'),
            'B2': cell('TRUE', 'bool', True),
            'B3': cell('=IFERROR(1/0,7)', 'number', '7'),
            'B4': cell('=LEN("😀a")', 'number', '2'),
        }
        path = self.write(book([sheet('Лист', cells)]))
        result, code = check_result(path)
        self.assertEqual(code, 0)
        self.assertEqual(result, {'cells': 7, 'formulas': 3, 'ok': True})
        line = canonical_json(result)
        self.assertEqual(line, '{"cells":7,"formulas":3,"ok":true}')
        before = sorted(os.listdir(os.path.dirname(path)))
        p = self.run_cli(path)
        self.assertEqual(p.returncode, 0)
        self.assertEqual(p.stdout, line + '\n')
        self.assertEqual(p.stderr, '')
        self.assertEqual(sorted(os.listdir(os.path.dirname(path))), before)
        self.assertEqual(check(path), line)

    def test_functions_and_error_rules(self):
        cells = {
            'A1': cell('1', 'number', '1'),
            'A2': cell('2', 'number', '2'),
            'A3': cell('3', 'number', '3'),
            'A4': cell('text', 'text', 'text'),
            'A5': cell('TRUE', 'bool', True),
            'A6': cell('FALSE', 'bool', False),
            'A7': cell('=1/0', 'error', '#DIV/0!'),
            'B1': cell('=SUM(A1:A7)', 'error', '#DIV/0!'),
            'B2': cell('=COUNT(A1:A7)', 'number', '3'),
            'B3': cell('=AVERAGE(A1:A3)', 'number', '2'),
            'B4': cell('=ROUND(2.5,0)', 'number', '3'),
            'B5': cell('=ROUND(-2.5,0)', 'number', '-3'),
            'B6': cell('=ROUND(125,-1)', 'number', '130'),
            'B7': cell('=AND(A1:A5)', 'bool', True),
            'B8': cell('=IF(TRUE,1,1/0)', 'number', '1'),
            'B9': cell('=IFERROR(A7,5)', 'number', '5'),
            'B10': cell('=SUMIF(A1:A6,">1",A1:A6)', 'number', '5'),
            'B11': cell('=MATCH("text",A1:A6)', 'number', '4'),
            'B12': cell('=INDEX(A1:A6,2)', 'number', '2'),
            'B13': cell('=MATCH(9,A1:A6)', 'error', '#N/A'),
            'B14': cell('="x"+1/0', 'error', '#DIV/0!'),
            'B15': cell('=A4+1', 'error', '#VALUE!'),
            'B16': cell('=NO', 'error', '#NAME?'),
            'B17': cell('=Нет!A1', 'error', '#REF!'),
        }
        path = self.write(book([sheet('Sheet1', cells)]))
        result, code = check_result(path)
        self.assertEqual(code, 0, result)
        self.assertEqual(result['ok'], True)

    def test_sumif_match_index_edges(self):
        cells = {
            'A1': cell('1', 'number', '1'),
            'A2': cell('2', 'number', '2'),
            'A3': cell("'2", 'text', '2'),
            'A4': cell('TRUE', 'bool', True),
            'A5': cell("'=2", 'text', '=2'),
            'B1': cell('10', 'number', '10'),
            'B2': cell('20', 'number', '20'),
            'B3': cell('30', 'number', '30'),
            'B4': cell('40', 'number', '40'),
            'B5': cell('50', 'number', '50'),
            'C1': cell('=SUMIF(A1:A5,2,B1:B5)', 'number', '20'),
            'C2': cell('=SUMIF(A1:A5,"<>2",B1:B5)', 'number', '130'),
            'C3': cell('=SUMIF(A1:A5,">",B1:B5)', 'number', '80'),
            'C4': cell('=SUMIF(A1:A5,"=2",B1:B5)', 'number', '20'),
            'C5': cell('=SUMIF(A1:A5,">9999999999999999999",B1:B5)', 'error', '#VALUE!'),
            'C6': cell('=MATCH(0,A1:A5)', 'error', '#N/A'),
            'C7': cell('=MATCH("2",A1:A5)', 'number', '3'),
            'C8': cell('=INDEX(A1:B2,2,2)', 'number', '20'),
            'C9': cell('=INDEX(A1:B2,3,1)', 'error', '#REF!'),
            'C10': cell('=INDEX(A1:B2,1,0)', 'error', '#REF!'),
            'C11': cell('=SUMIF(A1:A2,">0",B1:B3)', 'error', '#VALUE!'),
            'C12': cell('=MATCH(2,A1:B2)', 'error', '#VALUE!'),
            'C13': cell('=INDEX(A1:B2,1,3)', 'error', '#REF!'),
            'C14': cell('=SUMIF(1/0,1)', 'error', '#DIV/0!'),
            'C15': cell('=MATCH(1,1/0)', 'error', '#DIV/0!'),
            'C16': cell('=INDEX(1/0,1)', 'error', '#DIV/0!'),
            'C17': cell('=SUMIF(A1:A2,1,1/0)', 'error', '#DIV/0!'),
            'C18': cell('=SUMIF(A1:A2,1/0,B1:B2)', 'error', '#DIV/0!'),
        }
        path = self.write(book([sheet('Sheet1', cells)]))
        result, code = check_result(path)
        self.assertEqual(code, 0, result)

    def test_cycles_and_names(self):
        cells = {
            'A1': cell('=B1', 'error', '#CYCLE!'),
            'B1': cell('=IFERROR(A1,5)', 'error', '#CYCLE!'),
            'C1': cell('=IFERROR(A1,5)', 'number', '5'),
            'D1': cell('=IF(TRUE,1,D1)', 'error', '#CYCLE!'),
            'E1': cell('=N*2', 'number', '6'),
            'F1': cell('=SUM(N)', 'number', '3'),
            'G1': cell('=Bad!A1', 'error', '#REF!'),
            'H1': cell('=NOPE', 'error', '#NAME?'),
        }
        names = {'N': 'Sheet1!$E$2'}
        cells['E2'] = cell('3', 'number', '3')
        path = self.write(book([sheet('Sheet1', cells)], names=names))
        result, code = check_result(path)
        self.assertEqual(code, 0, result)

    def test_names_and_quoted_sheets(self):
        cells1 = {
            'A1': cell('5', 'number', '5'),
            'A2': cell("='Мой лист'!A1+Sheet1!A1", 'number', '10'),
            'A3': cell('=R', 'number', '5'),
        }
        cells2 = {'A1': cell('5', 'number', '5')}
        path = self.write(book(
            [sheet('Sheet1', cells1), sheet('Мой лист', cells2)],
            names={'R': "'Мой лист'!$A$1"},
        ))
        result, code = check_result(path)
        self.assertEqual(code, 0, result)

    def test_mismatch_one_error_does_not_spoil_dependents(self):
        cells = {
            'A1': cell('1', 'number', '9'),          # испорчено сохранённое значение
            'A2': cell('=A1+1', 'number', '2'),      # правильно от правильного A1
            'A3': cell('=A2*10', 'number', '20'),
            'B1': cell('2', 'number', '2'),
            'B2': cell('=B1+1', 'number', '99'),     # испорчена только формула
        }
        path = self.write(book([sheet('S1', cells), sheet('S2', {'A1': cell('x', 'text', 'y')})]))
        p = self.run_cli(path)
        self.assertEqual(p.returncode, 1)
        self.assertEqual(p.stdout.count('\n'), 1)
        obj = json.loads(p.stdout)
        self.assertEqual(obj['cells'], 6)
        self.assertEqual(obj['formulas'], 3)
        self.assertFalse(obj['ok'])
        self.assertEqual(obj['mismatches'], [
            {'at': 'A1', 'expected': {'type': 'number', 'value': '1'}, 'sheet': 'S1',
             'stored': {'type': 'number', 'value': '9'}},
            {'at': 'B2', 'expected': {'type': 'number', 'value': '3'}, 'sheet': 'S1',
             'stored': {'type': 'number', 'value': '99'}},
            {'at': 'A1', 'expected': {'type': 'text', 'value': 'x'}, 'sheet': 'S2',
             'stored': {'type': 'text', 'value': 'y'}},
        ])
        self.assertEqual(p.stdout, canonical_json(obj) + '\n')

    def test_mismatch_row_major_and_output_canonical(self):
        cells = {
            'A10': cell('1', 'number', '2'),
            'B1': cell('1', 'number', '2'),
            'A2': cell('1', 'number', '2'),
        }
        path = self.write(book([sheet('Лист', cells)]))
        p = self.run_cli(path)
        self.assertEqual(p.returncode, 1)
        obj = json.loads(p.stdout)
        self.assertEqual([m['at'] for m in obj['mismatches']], ['B1', 'A2', 'A10'])
        self.assertIn('Лист', p.stdout)
        self.assertEqual(p.stdout, json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(',', ':')) + '\n')

    def test_history_ignored(self):
        cells = {'A1': cell('=1+1', 'number', '2')}
        for hist in (None, {}, 'что угодно', [1, 2, 3], {'format': 'foreign'}):
            data = book([sheet('Sheet1', cells)], history=hist)
            path = self.write(data)
            result, code = check_result(path)
            self.assertEqual(code, 0, (hist, result))

    def test_cli_writes_nothing_to_disk(self):
        with tempfile.TemporaryDirectory(prefix='gridcheck-nowrite-') as d:
            shutil.copytree(
                os.path.join(PY_DIR, 'gridcheck'), os.path.join(d, 'gridcheck'),
                ignore=shutil.ignore_patterns('__pycache__', '*.pyc'),
            )
            missing = os.path.join(d, 'missing.json')
            before = sorted(
                os.path.relpath(os.path.join(root, name), d)
                for root, _dirs, files in os.walk(d) for name in files
            )
            env = dict(os.environ)
            env.pop('PYTHONDONTWRITEBYTECODE', None)
            p = subprocess.run(
                [sys.executable, '-m', 'gridcheck', missing], cwd=d, env=env,
                capture_output=True, text=True,
            )
            self.assertEqual(p.returncode, 2)
            self.assertEqual(p.stdout, '{"error":"BAD_FILE"}\n')
            after = sorted(
                os.path.relpath(os.path.join(root, name), d)
                for root, _dirs, files in os.walk(d) for name in files
            )
            self.assertEqual(after, before)

    def test_bad_file(self):
        d = tempfile.mkdtemp(prefix='gridcheck-bad-')
        cases = [
            os.path.join(d, 'missing.json'),
            self.write('not json'),
            self.write(book([sheet('S', {})], v=1)),
            self.write(book([sheet('S', {})], v=3)),
            self.write({'v': 2, 'sheets': [], 'names': {}}),
            self.write(book([sheet('S', {'A1': cell('=1+', 'text', '=1+')})])),
            self.write(book([sheet('S', {'A1': cell('=1+', 'error', '#VALUE!')})])),
            self.write(book([sheet('S', {'A1': cell('1', 'number', '1000000000000000000')})])),
            self.write(book([sheet('S', {'A1': cell('1', 'number', 1)})])),
            self.write(book([sheet('S', {'A1': cell('1', 'bool', 'true')})])),
            self.write(book([sheet('S', {'A1': cell('1', 'error', '#BAD')})])),
            self.write(book([sheet('S', {'a1': cell('1', 'number', '1')})])),
            self.write(book([sheet('S', {}), sheet('S', {})])),
            self.write(book([sheet('S', {})], names={'1bad': 'S!$A$1'})),
            self.write(book([sheet('S', {})], names={'N': 'S!A1!'})),
            self.write(book([sheet('S', {'A1': cell('9999999999999999999', 'text', '9999999999999999999')})])),
        ]
        for path in cases:
            with self.subTest(path=path):
                p = self.run_cli(path)
                self.assertEqual(p.returncode, 2)
                self.assertEqual(p.stdout, '{"error":"BAD_FILE"}\n')
        p = subprocess.run(CLI, cwd=PY_DIR, capture_output=True, text=True)
        self.assertEqual(p.returncode, 2)
        self.assertEqual(p.stdout, '{"error":"BAD_FILE"}\n')

    def test_long_chain_formula_and_depth(self):
        cells = {'A1': cell('1', 'number', '1')}
        for i in range(2, 3001):
            cells[f'A{i}'] = cell(f'=A{i-1}+1', 'number', str(i))
        path = self.write(book([sheet('Sheet1', cells)]))
        result, code = check_result(path)
        self.assertEqual(code, 0, result)
        self.assertEqual(result['cells'], 3000)
        self.assertEqual(result['formulas'], 2999)

        long_formula = '=' + '+'.join(['1'] * 4000)
        p = self.write(book([sheet('Sheet1', {'A1': cell(long_formula, 'number', '4000')})]))
        result, code = check_result(p)
        self.assertEqual(code, 0, result)

        ok64 = '=' + '(' * 64 + '1' + ')' * 64
        p = self.write(book([sheet('Sheet1', {'A1': cell(ok64, 'number', '1')})]))
        self.assertEqual(check_result(p)[1], 0)
        bad65 = '=' + '(' * 65 + '1' + ')' * 65
        p = self.write(book([sheet('Sheet1', {'A1': cell(bad65, 'number', '1')})]))
        self.assertEqual(check_result(p)[0], {'error': 'BAD_FILE'})

    def test_literal_types_and_precision(self):
        cells = {
            'A1': cell('0.30000000000000004', 'number', '0.3'),
            'A2': cell('1/3', 'text', '1/3'),
            'A3': cell("'5", 'text', '5'),
            'A4': cell('1e3', 'text', '1e3'),
            'A5': cell(' 5', 'text', ' 5'),
            'A6': cell('+1.50', 'number', '1.5'),
            'A7': cell('-0', 'number', '0'),
            'A8': cell('true', 'bool', True),
            'A9': cell('FaLsE', 'bool', False),
            'B1': cell('=0.1+0.2', 'number', '0.3'),
            'B2': cell('=SUM(0.1,0.2)', 'number', '0.3'),
            'B3': cell('=10/3', 'number', '3.333333333333'),
            'B4': cell('=999999999999999999', 'number', '999999999999999999'),
            'B5': cell('=999999999999999999+1', 'error', '#NUM!'),
        }
        path = self.write(book([sheet('S', cells)]))
        result, code = check_result(path)
        self.assertEqual(code, 0, result)


if __name__ == '__main__':
    unittest.main()
