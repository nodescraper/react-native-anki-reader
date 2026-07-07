/**
 * Reference adapters backed by Node's fs, better-sqlite3, and fflate.
 *
 * These are used by the test suite, but they are also a faithful example
 * of how to implement the adapter interfaces for any environment. The
 * React-Native adapters in the README follow exactly the same shape.
 */
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { createRequire } from 'node:module';
import { unzipSync } from 'fflate';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: typeof import('node:sqlite').DatabaseSync;
};

import type { Adapters, FsAdapter, SqliteAdapter, ZipAdapter } from '../src';

export const nodeFs: FsAdapter = {
  exists: async (p) => fs.existsSync(p),
  readTextFile: (p) => fsp.readFile(p, 'utf8'),
  remove: async (p) => {
    await fsp.rm(p, { recursive: true, force: true });
  },
  join: (...segments) => path.join(...segments),
  cacheDir: os.tmpdir(),
  listDir: (p) => fsp.readdir(p),
};

export const nodeZip: ZipAdapter = {
  unzip: async (source, target) => {
    const data = new Uint8Array(await fsp.readFile(source));
    const files = unzipSync(data);
    await fsp.mkdir(target, { recursive: true });
    for (const [name, bytes] of Object.entries(files)) {
      const dest = path.join(target, name);
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.writeFile(dest, bytes);
    }
    return target;
  },
};

export const nodeSqlite: SqliteAdapter = {
  open: async (dbPath) => {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    return {
      query: async (sql, params = []) =>
        db.prepare(sql).all(...(params as [])) as Record<string, unknown>[],
      close: async () => db.close(),
    };
  },
};

export const nodeAdapters: Adapters = {
  fs: nodeFs,
  zip: nodeZip,
  sqlite: nodeSqlite,
};
