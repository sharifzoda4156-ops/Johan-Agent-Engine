// Файл книги. Формат описан в docs/format.md.
import fs from 'node:fs';
import { keyName, nameKey } from './coords.js';
import { BookError } from './errors.js';
import { makeCell, nameText } from './model.js';
import { Sheet } from './sheet.js';

export function writeFile(file, { sheets, names }) {
  const data = {
    version: 1,
    sheets: sheets.map((s) => ({
      name: s.name,
      cells: Object.fromEntries(s.keys.map((k) => {
        const { input, value } = s.cells.get(k);
        return [keyName(k), typeof value === 'bigint' && input[0] !== '=' ? Number(input) : input];
      })),
    })),
    names: Object.fromEntries([...names].map(([name, ref]) => [name, nameText(ref).replaceAll('$', '')])),
  };
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

export function readFile(file, model) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data.version !== 1) throw new BookError('BAD_FILE', 'неизвестная версия файла');
  for (const { name, cells } of data.sheets) {
    const sheet = new Sheet(name);
    model.sheets.push(sheet);
    for (const [addr, raw] of Object.entries(cells)) sheet.put(nameKey(addr), makeCell(String(raw)));
  }
  for (const [name, ref] of Object.entries(data.names ?? {})) {
    model.perform(['n', name, null, ref, 0], []);
  }
  for (const sheet of model.sheets) {
    for (const cell of sheet.cells.values()) if (cell.tree) model.pending.add(cell);
  }
  model.recalculate();
}
