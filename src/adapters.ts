/**
 * Adapter interfaces.
 *
 * This library does not bundle any native modules. Instead, the consumer
 * supplies small adapters that wrap whatever unzip / SQLite implementation
 * they already have in their app. This keeps the package free of native
 * dependencies, testable on plain Node, and resilient to breaking changes
 * in the underlying native libraries.
 */

/**
 * Unzips an .apkg archive (a plain ZIP file) to a directory on disk and
 * returns the absolute path to that directory.
 *
 * A typical React Native implementation wraps `react-native-zip-archive`:
 *
 * ```ts
 * import { unzip } from 'react-native-zip-archive';
 * const zipAdapter: ZipAdapter = {
 *   unzip: (source, target) => unzip(source, target),
 * };
 * ```
 */
export interface ZipAdapter {
  /**
   * @param sourcePath Absolute path to the .apkg file.
   * @param targetDir  Absolute path to an (existing or creatable) directory.
   * @returns The directory the contents were extracted to.
   */
  unzip(sourcePath: string, targetDir: string): Promise<string>;
}

/** A single row returned from a SQL query, keyed by column name. */
export type SqlRow = Record<string, unknown>;

/**
 * A minimal read-only handle to an opened SQLite database.
 */
export interface SqlDatabase {
  /** Run a query and return all rows. Parameters are bound positionally (`?`). */
  query(sql: string, params?: unknown[]): Promise<SqlRow[]>;
  /** Close the underlying database handle and release resources. */
  close(): Promise<void>;
}

/**
 * Opens a SQLite database file for reading.
 *
 * A typical React Native implementation wraps `op-sqlite`:
 *
 * ```ts
 * import { open } from '@op-engineering/op-sqlite';
 * const sqliteAdapter: SqliteAdapter = {
 *   open: async (path) => {
 *     const db = open({ name: path });
 *     return {
 *       query: async (sql, params = []) => {
 *         const res = await db.executeAsync(sql, params);
 *         return res.rows?._array ?? [];
 *       },
 *       close: async () => db.close(),
 *     };
 *   },
 * };
 * ```
 */
export interface SqliteAdapter {
  /** @param dbPath Absolute path to the SQLite file. */
  open(dbPath: string): Promise<SqlDatabase>;
}

/**
 * Minimal filesystem operations. On React Native this is usually
 * `react-native-fs` (RNFS); on Node it is the built-in `fs`.
 */
export interface FsAdapter {
  /** Resolve to true if the path exists. */
  exists(path: string): Promise<boolean>;
  /** Read a UTF-8 text file. */
  readTextFile(path: string): Promise<string>;
  /** Remove a file or directory (recursively). Should not throw if absent. */
  remove(path: string): Promise<void>;
  /** Join path segments with the platform separator. */
  join(...segments: string[]): string;
  /** A writable temp/cache directory to unzip into. */
  cacheDir: string;
  /**
   * Optional. List the entry names (not full paths) directly inside a
   * directory. Only required if you want {@link clearCache} to remove
   * straggler extractions left by crashes. React-native-fs users can
   * implement it with `RNFS.readDir`.
   */
  listDir?(path: string): Promise<string[]>;
}

/** The full set of adapters the reader needs. */
export interface Adapters {
  zip: ZipAdapter;
  sqlite: SqliteAdapter;
  fs: FsAdapter;
}
