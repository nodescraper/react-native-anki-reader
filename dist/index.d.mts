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
interface ZipAdapter {
    /**
     * @param sourcePath Absolute path to the .apkg file.
     * @param targetDir  Absolute path to an (existing or creatable) directory.
     * @returns The directory the contents were extracted to.
     */
    unzip(sourcePath: string, targetDir: string): Promise<string>;
}
/** A single row returned from a SQL query, keyed by column name. */
type SqlRow = Record<string, unknown>;
/**
 * A minimal read-only handle to an opened SQLite database.
 */
interface SqlDatabase {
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
interface SqliteAdapter {
    /** @param dbPath Absolute path to the SQLite file. */
    open(dbPath: string): Promise<SqlDatabase>;
}
/**
 * Minimal filesystem operations. On React Native this is usually
 * `react-native-fs` (RNFS); on Node it is the built-in `fs`.
 */
interface FsAdapter {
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
interface Adapters {
    zip: ZipAdapter;
    sqlite: SqliteAdapter;
    fs: FsAdapter;
}

/**
 * Domain types representing the parsed contents of an Anki collection.
 *
 * These are deliberately friendlier than Anki's raw schema: fields are
 * split and named, models/decks are resolved into objects, and timestamps
 * are exposed as-is (Anki stores them as seconds or milliseconds since
 * epoch depending on the column — see individual field docs).
 */
/** A field definition within a note type (model). */
interface AnkiField {
    name: string;
    /** Ordinal position of the field within the note. */
    ord: number;
}
/** A card template within a note type (model). */
interface AnkiTemplate {
    name: string;
    ord: number;
    /** Front-side format string (contains `{{Field}}` placeholders). */
    qfmt: string;
    /** Back-side format string. */
    afmt: string;
}
/** A note type. Determines the fields a note has and the cards it generates. */
interface AnkiModel {
    id: number;
    name: string;
    fields: AnkiField[];
    templates: AnkiTemplate[];
    /** CSS applied when rendering cards of this type. */
    css: string;
    /** 0 = standard, 1 = cloze. */
    type: number;
}
/** A deck. */
interface AnkiDeck {
    id: number;
    name: string;
}
/**
 * A note: the underlying fact. Field values are exposed both as an ordered
 * array (`fieldValues`) and as a name→value map (`fields`) for convenience.
 */
interface AnkiNote {
    id: number;
    /** Globally-unique id Anki uses for sync/dedup. */
    guid: string;
    /** The note type this note belongs to. */
    modelId: number;
    /** Space-separated tags, already split into an array. */
    tags: string[];
    /** Field values in model field order. */
    fieldValues: string[];
    /** Field values keyed by field name (resolved via the model). */
    fields: Record<string, string>;
    /** Modification time (epoch seconds). */
    mod: number;
}
/**
 * A card: a specific study item generated from a note + template.
 * Anki generates one card per applicable template.
 */
interface AnkiCard {
    id: number;
    /** The note this card renders. */
    noteId: number;
    /** The deck this card lives in. */
    deckId: number;
    /** Template ordinal within the note's model. */
    ord: number;
    /** 0 = new, 1 = learning, 2 = review, 3 = relearning. */
    type: number;
    /** Scheduling queue. Negative values are suspended/buried. */
    queue: number;
    /** Due value; interpretation depends on `queue`/`type`. */
    due: number;
    /** Current interval in days (negative = seconds, for sub-day steps). */
    interval: number;
    /** Ease factor in permille (e.g. 2500 = 250%). */
    factor: number;
    /** Number of reviews. */
    reps: number;
    /** Number of lapses. */
    lapses: number;
}
/**
 * A fully-parsed card, joined with its note and model for direct rendering.
 * Returned by `getCardsWithNotes()`.
 */
interface ResolvedCard extends AnkiCard {
    note: AnkiNote;
    model: AnkiModel;
    /** The specific template this card uses (by `ord`). */
    template: AnkiTemplate | undefined;
    deckName: string;
}
/** Media mapping: numeric filename in the archive → original filename. */
type MediaMap = Record<string, string>;
/** Options for opening a collection. */
interface OpenOptions {
    /**
     * Directory to unzip into. Defaults to a subfolder of the fs adapter's
     * cacheDir named after the archive.
     */
    extractDir?: string;
    /**
     * If true (default), the extracted directory is deleted when `close()`
     * is called. Set false to keep media files around for rendering.
     */
    cleanupOnClose?: boolean;
}

declare class UnsupportedCollectionError extends Error {
    constructor(message: string);
}
/**
 * A reader for a single opened Anki package.
 *
 * Obtain one via {@link openApkg}. Remember to call {@link close} when done
 * to release the SQLite handle and (optionally) delete extracted files.
 */
declare class AnkiPackage {
    private readonly db;
    private readonly adapters;
    private readonly extractDir;
    private readonly cleanupOnClose;
    private modelCache;
    private deckCache;
    private constructor();
    /** @internal Used by {@link openApkg}. */
    static _create(adapters: Adapters, apkgPath: string, options: OpenOptions): Promise<AnkiPackage>;
    /** Return all note types (models) in the collection. */
    getModels(): Promise<AnkiModel[]>;
    /** Return all decks in the collection. */
    getDecks(): Promise<AnkiDeck[]>;
    /** Return all notes, with fields split and mapped to their field names. */
    getNotes(): Promise<AnkiNote[]>;
    /** Return all cards (raw scheduling data, no note join). */
    getCards(): Promise<AnkiCard[]>;
    /**
     * Return cards joined with their note, model, and template — the most
     * convenient shape for rendering study items.
     */
    getCardsWithNotes(): Promise<ResolvedCard[]>;
    /**
     * Return the media mapping (numeric archive filename → original name).
     * Returns an empty object if the deck ships no media.
     */
    getMedia(): Promise<MediaMap>;
    /**
     * Absolute path to a media file on disk, given its original name.
     * Returns null if the deck has no such media. Requires the extract
     * directory to still exist (i.e. don't close with cleanup first).
     */
    resolveMediaPath(originalName: string): Promise<string | null>;
    /** Run an arbitrary read query against the collection database. */
    rawQuery(sql: string, params?: unknown[]): Promise<SqlRow[]>;
    /** Close the database and, unless disabled, delete extracted files. */
    close(): Promise<void>;
    private rowToNote;
    private ensureModels;
    private ensureDecks;
}
/**
 * Open an Anki package for reading.
 *
 * @param adapters Platform adapters (zip, sqlite, fs).
 * @param apkgPath Absolute path to the .apkg file.
 */
declare function openApkg(adapters: Adapters, apkgPath: string, options?: OpenOptions): Promise<AnkiPackage>;
/**
 * Remove any leftover extraction directories this library created in the
 * cache directory (e.g. orphaned by a crash before `close()` ran).
 *
 * This is best-effort housekeeping. It is safe to call at app startup.
 * Requires the fs adapter to implement the optional `listDir` method;
 * if it doesn't, this resolves without doing anything.
 *
 * @returns The number of directories removed.
 */
declare function clearCache(adapters: Adapters): Promise<number>;

/**
 * Anki separates the fields of a note within a single string using the
 * ASCII Unit Separator character (0x1f).
 */
declare const FIELD_SEPARATOR = "\u001F";
/** Split a raw `flds` string into individual field values. */
declare function splitFields(flds: string): string[];
/** Split a raw `tags` string (space-delimited, space-padded) into an array. */
declare function splitTags(tags: string): string[];
/**
 * Parse the `models` JSON blob from the `col` table.
 *
 * In legacy collections this lives in `col.models` as a JSON object keyed
 * by model id. In newer (post-schema-11) collections models live in
 * dedicated tables instead; `parseModelsFromRows` handles that case.
 */
declare function parseModelsJson(modelsJson: string): AnkiModel[];
/** Parse the `decks` JSON blob from the legacy `col` table. */
declare function parseDecksJson(decksJson: string): AnkiDeck[];
/**
 * Build the name→value map for a note's fields given its model.
 * If the note has more values than the model has fields (or vice versa),
 * we map what we can and leave the rest under numeric keys / unmapped.
 */
declare function mapFieldsByName(fieldValues: string[], model: AnkiModel | undefined): Record<string, string>;

export { type Adapters, type AnkiCard, type AnkiDeck, type AnkiField, type AnkiModel, type AnkiNote, AnkiPackage, type AnkiTemplate, FIELD_SEPARATOR, type FsAdapter, type MediaMap, type OpenOptions, type ResolvedCard, type SqlDatabase, type SqlRow, type SqliteAdapter, UnsupportedCollectionError, type ZipAdapter, clearCache, mapFieldsByName, openApkg, parseDecksJson, parseModelsJson, splitFields, splitTags };
