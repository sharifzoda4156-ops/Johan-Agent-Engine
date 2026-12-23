// Работа с диском. Все изменения файлов данных идут через этот объект: тесты подменяют его, чтобы имитировать сбои.
import fs from 'node:fs/promises';
import path from 'node:path';

async function syncDir(dir) {
  const handle = await fs.open(dir, 'r').catch(() => null);
  if (!handle) return;
  try { await handle.sync(); } catch { /* не все файловые системы это умеют */ } finally { await handle.close(); }
}

export const diskIo = {
  /** Дописывает байты в конец файла и ждёт, пока они окажутся на диске. */
  async appendDurable(file, buffer) {
    const handle = await fs.open(file, 'a');
    try {
      await handle.writeFile(buffer);
      await handle.sync();
    } finally {
      await handle.close();
    }
  },

  /** Заменяет файл целиком: читатель видит либо старое содержимое, либо новое. */
  async writeAtomic(file, buffer) {
    const tmp = `${file}.tmp`;
    const handle = await fs.open(tmp, 'w');
    try {
      await handle.writeFile(buffer);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmp, file);
    await syncDir(path.dirname(file));
  },

  /** Обрезает файл до указанного размера в байтах. */
  async truncate(file, size) {
    const handle = await fs.open(file, 'r+');
    try {
      await handle.truncate(size);
      await handle.sync();
    } finally {
      await handle.close();
    }
  },
};
