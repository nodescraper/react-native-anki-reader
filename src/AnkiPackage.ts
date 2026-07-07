import type { Adapters, SqlDatabase } from './adapters';
import type {
  AnkiCard,
  AnkiDeck,
  AnkiModel,
  AnkiNote,
  MediaMap,
  OpenOptions,
  ResolvedCard,
} from './types';
import {
  mapFieldsByName,
  parseDecksJson,
  parseModelsJson,
  splitFields,
  splitTags,
} from './parse';

/**
 * Candidate collection filenames inside an .apkg, newest first.
 *
 * `.anki21b` is a zstd-compressed SQLite database used by very recent Anki
 * versions. This library cannot read it directly (it would need a zstd
 * decompressor); when only that file is present we throw a clear error.
 * Most decks shared in the wild still ship an `.anki21` or `.anki2`.
 */
const COLLECTION_CANDIDATES = [
  'collection.anki21',
  'collection.anki2',
] as const;

const COMPRESSED_COLLECTION = 'collection.anki21b';

/**
 * Prefix for directories this library creates inside the cache dir.
 * Used both when extracting and by {@link clearCache} to find stragglers.
 */
const EXTRACT_DIR_PREFIX = 'anki-reader-';

export class UnsupportedCollectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedCollectionError';
  }
}

/**
 * A reader for a single opened Anki package.
 *
 * Obtain one via {@link openApkg}. Remember to call {@link close} when done
 * to release the SQLite handle and (optionally) delete extracted files.
 */
export class AnkiPackage {
  private modelCache: Map<number, AnkiModel> | null = null;
  private deckCache: Map<number, AnkiDeck> | null = null;

  private constructor(
    private readonly db: SqlDatabase,
    private readonly adapters: Adapters,
    private readonly extractDir: string,
    private readonly cleanupOnClose: boolean
  ) {}

  /** @internal Used by {@link openApkg}. */
  static async _create(
    adapters: Adapters,
    apkgPath: string,
    options: OpenOptions
  ): Promise<AnkiPackage> {
    const { fs, zip, sqlite } = adapters;

    if (!(await fs.exists(apkgPath))) {
      throw new Error(`Anki package not found: ${apkgPath}`);
    }

    const baseName = apkgPath.split(/[/\\]/).pop() ?? 'deck';
    const extractDir =
      options.extractDir ??
      fs.join(fs.cacheDir, `${EXTRACT_DIR_PREFIX}${baseName}`);
    const cleanupOnClose = options.cleanupOnClose ?? true;

    // Self-heal: remove anything left over from a previous run (e.g. an
    // extraction orphaned by a crash or force-quit) so we always start from
    // a clean directory.
    await fs.remove(extractDir);

    try {
      await zip.unzip(apkgPath, extractDir);

      let collectionPath: string | null = null;
      for (const candidate of COLLECTION_CANDIDATES) {
        const p = fs.join(extractDir, candidate);
        if (await fs.exists(p)) {
          collectionPath = p;
          break;
        }
      }

      if (!collectionPath) {
        const compressed = fs.join(extractDir, COMPRESSED_COLLECTION);
        if (await fs.exists(compressed)) {
          throw new UnsupportedCollectionError(
            'This .apkg uses the newer zstd-compressed collection.anki21b ' +
              'format, which is not supported. Re-export the deck from Anki ' +
              'with "Support older Anki versions" enabled, or open it once in ' +
              'a recent Anki desktop and re-export.'
          );
        }
        throw new Error(
          'No Anki collection database found inside the package.'
        );
      }

      const db = await sqlite.open(collectionPath);
      return new AnkiPackage(db, adapters, extractDir, cleanupOnClose);
    } catch (err) {
      // If anything failed after we started extracting, don't leave files
      // behind — clean up before propagating the error (unless the caller
      // explicitly asked to keep the extraction).
      if (cleanupOnClose) {
        await fs.remove(extractDir).catch(() => {
          /* best-effort cleanup; surface the original error */
        });
      }
      throw err;
    }
  }

  /** Return all note types (models) in the collection. */
  async getModels(): Promise<AnkiModel[]> {
    return Array.from((await this.ensureModels()).values());
  }

  /** Return all decks in the collection. */
  async getDecks(): Promise<AnkiDeck[]> {
    return Array.from((await this.ensureDecks()).values());
  }

  /** Return all notes, with fields split and mapped to their field names. */
  async getNotes(): Promise<AnkiNote[]> {
    const models = await this.ensureModels();
    const rows = await this.db.query(
      'SELECT id, guid, mid, mod, tags, flds FROM notes'
    );
    return rows.map((r) => this.rowToNote(r, models));
  }

  /** Return all cards (raw scheduling data, no note join). */
  async getCards(): Promise<AnkiCard[]> {
    const rows = await this.db.query(
      'SELECT id, nid, did, ord, type, queue, due, ivl, factor, reps, lapses FROM cards'
    );
    return rows.map(rowToCard);
  }

  /**
   * Return cards joined with their note, model, and template — the most
   * convenient shape for rendering study items.
   */
  async getCardsWithNotes(): Promise<ResolvedCard[]> {
    const [cards, notes, models, decks] = await Promise.all([
      this.getCards(),
      this.getNotes(),
      this.ensureModels(),
      this.ensureDecks(),
    ]);

    const notesById = new Map(notes.map((n) => [n.id, n]));

    const resolved: ResolvedCard[] = [];
    for (const card of cards) {
      const note = notesById.get(card.noteId);
      if (!note) continue;
      const model = models.get(note.modelId);
      const template = model?.templates.find((t) => t.ord === card.ord);
      resolved.push({
        ...card,
        note,
        // A missing model would be a corrupt collection; construct a stub.
        model: model ?? emptyModel(note.modelId),
        template,
        deckName: decks.get(card.deckId)?.name ?? '',
      });
    }
    return resolved;
  }

  /**
   * Return the media mapping (numeric archive filename → original name).
   * Returns an empty object if the deck ships no media.
   */
  async getMedia(): Promise<MediaMap> {
    const { fs } = this.adapters;
    const mediaPath = fs.join(this.extractDir, 'media');
    if (!(await fs.exists(mediaPath))) return {};
    const text = await fs.readTextFile(mediaPath);
    try {
      return JSON.parse(text) as MediaMap;
    } catch {
      return {};
    }
  }

  /**
   * Absolute path to a media file on disk, given its original name.
   * Returns null if the deck has no such media. Requires the extract
   * directory to still exist (i.e. don't close with cleanup first).
   */
  async resolveMediaPath(originalName: string): Promise<string | null> {
    const media = await this.getMedia();
    const entry = Object.entries(media).find(([, name]) => name === originalName);
    if (!entry) return null;
    return this.adapters.fs.join(this.extractDir, entry[0]);
  }

  /** Run an arbitrary read query against the collection database. */
  async rawQuery(sql: string, params: unknown[] = []) {
    return this.db.query(sql, params);
  }

  /** Close the database and, unless disabled, delete extracted files. */
  async close(): Promise<void> {
    await this.db.close();
    if (this.cleanupOnClose) {
      await this.adapters.fs.remove(this.extractDir);
    }
  }

  // --- internal helpers ---

  private rowToNote(
    r: Record<string, unknown>,
    models: Map<number, AnkiModel>
  ): AnkiNote {
    const modelId = Number(r.mid);
    const model = models.get(modelId);
    const fieldValues = splitFields(String(r.flds ?? ''));
    return {
      id: Number(r.id),
      guid: String(r.guid ?? ''),
      modelId,
      mod: Number(r.mod ?? 0),
      tags: splitTags(String(r.tags ?? '')),
      fieldValues,
      fields: mapFieldsByName(fieldValues, model),
    };
  }

  private async ensureModels(): Promise<Map<number, AnkiModel>> {
    if (this.modelCache) return this.modelCache;
    const rows = await this.db.query('SELECT models FROM col LIMIT 1');
    const json = rows[0]?.models;
    const models = json ? parseModelsJson(String(json)) : [];
    this.modelCache = new Map(models.map((m) => [m.id, m]));
    return this.modelCache;
  }

  private async ensureDecks(): Promise<Map<number, AnkiDeck>> {
    if (this.deckCache) return this.deckCache;
    const rows = await this.db.query('SELECT decks FROM col LIMIT 1');
    const json = rows[0]?.decks;
    const decks = json ? parseDecksJson(String(json)) : [];
    this.deckCache = new Map(decks.map((d) => [d.id, d]));
    return this.deckCache;
  }
}

function rowToCard(r: Record<string, unknown>): AnkiCard {
  return {
    id: Number(r.id),
    noteId: Number(r.nid),
    deckId: Number(r.did),
    ord: Number(r.ord),
    type: Number(r.type),
    queue: Number(r.queue),
    due: Number(r.due),
    interval: Number(r.ivl),
    factor: Number(r.factor),
    reps: Number(r.reps),
    lapses: Number(r.lapses),
  };
}

function emptyModel(id: number): AnkiModel {
  return { id, name: '', fields: [], templates: [], css: '', type: 0 };
}

/**
 * Open an Anki package for reading.
 *
 * @param adapters Platform adapters (zip, sqlite, fs).
 * @param apkgPath Absolute path to the .apkg file.
 */
export async function openApkg(
  adapters: Adapters,
  apkgPath: string,
  options: OpenOptions = {}
): Promise<AnkiPackage> {
  return AnkiPackage._create(adapters, apkgPath, options);
}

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
export async function clearCache(adapters: Adapters): Promise<number> {
  const { fs } = adapters;
  if (!fs.listDir) return 0;

  let entries: string[];
  try {
    entries = await fs.listDir(fs.cacheDir);
  } catch {
    return 0;
  }

  let removed = 0;
  for (const name of entries) {
    if (!name.startsWith(EXTRACT_DIR_PREFIX)) continue;
    try {
      await fs.remove(fs.join(fs.cacheDir, name));
      removed++;
    } catch {
      /* best-effort; skip entries we can't remove */
    }
  }
  return removed;
}
