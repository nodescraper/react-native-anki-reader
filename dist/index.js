'use strict';

// src/parse.ts
var FIELD_SEPARATOR = "";
function splitFields(flds) {
  return flds.split(FIELD_SEPARATOR);
}
function splitTags(tags) {
  return tags.split(" ").filter((t) => t.length > 0);
}
function parseModelsJson(modelsJson) {
  const raw = JSON.parse(modelsJson);
  return Object.values(raw).map(normalizeModel);
}
function parseDecksJson(decksJson) {
  const raw = JSON.parse(decksJson);
  return Object.values(raw).map((d) => ({
    id: Number(d.id),
    name: String(d.name)
  }));
}
function normalizeModel(m) {
  const fields = (m.flds ?? []).map((f) => ({ name: f.name, ord: f.ord })).sort((a, b) => a.ord - b.ord);
  const templates = (m.tmpls ?? []).map((t) => ({ name: t.name, ord: t.ord, qfmt: t.qfmt, afmt: t.afmt })).sort((a, b) => a.ord - b.ord);
  return {
    id: Number(m.id),
    name: m.name,
    css: m.css ?? "",
    type: m.type ?? 0,
    fields,
    templates
  };
}
function mapFieldsByName(fieldValues, model) {
  const out = {};
  if (!model) {
    fieldValues.forEach((v, i) => {
      out[String(i)] = v;
    });
    return out;
  }
  model.fields.forEach((f) => {
    out[f.name] = fieldValues[f.ord] ?? "";
  });
  return out;
}

// src/AnkiPackage.ts
var COLLECTION_CANDIDATES = [
  "collection.anki21",
  "collection.anki2"
];
var COMPRESSED_COLLECTION = "collection.anki21b";
var EXTRACT_DIR_PREFIX = "anki-reader-";
var UnsupportedCollectionError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "UnsupportedCollectionError";
  }
};
var AnkiPackage = class _AnkiPackage {
  constructor(db, adapters, extractDir, cleanupOnClose) {
    this.db = db;
    this.adapters = adapters;
    this.extractDir = extractDir;
    this.cleanupOnClose = cleanupOnClose;
    this.modelCache = null;
    this.deckCache = null;
  }
  /** @internal Used by {@link openApkg}. */
  static async _create(adapters, apkgPath, options) {
    const { fs, zip, sqlite } = adapters;
    if (!await fs.exists(apkgPath)) {
      throw new Error(`Anki package not found: ${apkgPath}`);
    }
    const baseName = apkgPath.split(/[/\\]/).pop() ?? "deck";
    const extractDir = options.extractDir ?? fs.join(fs.cacheDir, `${EXTRACT_DIR_PREFIX}${baseName}`);
    const cleanupOnClose = options.cleanupOnClose ?? true;
    await fs.remove(extractDir);
    try {
      await zip.unzip(apkgPath, extractDir);
      let collectionPath = null;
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
            'This .apkg uses the newer zstd-compressed collection.anki21b format, which is not supported. Re-export the deck from Anki with "Support older Anki versions" enabled, or open it once in a recent Anki desktop and re-export.'
          );
        }
        throw new Error(
          "No Anki collection database found inside the package."
        );
      }
      const db = await sqlite.open(collectionPath);
      return new _AnkiPackage(db, adapters, extractDir, cleanupOnClose);
    } catch (err) {
      if (cleanupOnClose) {
        await fs.remove(extractDir).catch(() => {
        });
      }
      throw err;
    }
  }
  /** Return all note types (models) in the collection. */
  async getModels() {
    return Array.from((await this.ensureModels()).values());
  }
  /** Return all decks in the collection. */
  async getDecks() {
    return Array.from((await this.ensureDecks()).values());
  }
  /** Return all notes, with fields split and mapped to their field names. */
  async getNotes() {
    const models = await this.ensureModels();
    const rows = await this.db.query(
      "SELECT id, guid, mid, mod, tags, flds FROM notes"
    );
    return rows.map((r) => this.rowToNote(r, models));
  }
  /** Return all cards (raw scheduling data, no note join). */
  async getCards() {
    const rows = await this.db.query(
      "SELECT id, nid, did, ord, type, queue, due, ivl, factor, reps, lapses FROM cards"
    );
    return rows.map(rowToCard);
  }
  /**
   * Return cards joined with their note, model, and template — the most
   * convenient shape for rendering study items.
   */
  async getCardsWithNotes() {
    const [cards, notes, models, decks] = await Promise.all([
      this.getCards(),
      this.getNotes(),
      this.ensureModels(),
      this.ensureDecks()
    ]);
    const notesById = new Map(notes.map((n) => [n.id, n]));
    const resolved = [];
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
        deckName: decks.get(card.deckId)?.name ?? ""
      });
    }
    return resolved;
  }
  /**
   * Return the media mapping (numeric archive filename → original name).
   * Returns an empty object if the deck ships no media.
   */
  async getMedia() {
    const { fs } = this.adapters;
    const mediaPath = fs.join(this.extractDir, "media");
    if (!await fs.exists(mediaPath)) return {};
    const text = await fs.readTextFile(mediaPath);
    try {
      return JSON.parse(text);
    } catch {
      return {};
    }
  }
  /**
   * Absolute path to a media file on disk, given its original name.
   * Returns null if the deck has no such media. Requires the extract
   * directory to still exist (i.e. don't close with cleanup first).
   */
  async resolveMediaPath(originalName) {
    const media = await this.getMedia();
    const entry = Object.entries(media).find(([, name]) => name === originalName);
    if (!entry) return null;
    return this.adapters.fs.join(this.extractDir, entry[0]);
  }
  /** Run an arbitrary read query against the collection database. */
  async rawQuery(sql, params = []) {
    return this.db.query(sql, params);
  }
  /** Close the database and, unless disabled, delete extracted files. */
  async close() {
    await this.db.close();
    if (this.cleanupOnClose) {
      await this.adapters.fs.remove(this.extractDir);
    }
  }
  // --- internal helpers ---
  rowToNote(r, models) {
    const modelId = Number(r.mid);
    const model = models.get(modelId);
    const fieldValues = splitFields(String(r.flds ?? ""));
    return {
      id: Number(r.id),
      guid: String(r.guid ?? ""),
      modelId,
      mod: Number(r.mod ?? 0),
      tags: splitTags(String(r.tags ?? "")),
      fieldValues,
      fields: mapFieldsByName(fieldValues, model)
    };
  }
  async ensureModels() {
    if (this.modelCache) return this.modelCache;
    const rows = await this.db.query("SELECT models FROM col LIMIT 1");
    const json = rows[0]?.models;
    const models = json ? parseModelsJson(String(json)) : [];
    this.modelCache = new Map(models.map((m) => [m.id, m]));
    return this.modelCache;
  }
  async ensureDecks() {
    if (this.deckCache) return this.deckCache;
    const rows = await this.db.query("SELECT decks FROM col LIMIT 1");
    const json = rows[0]?.decks;
    const decks = json ? parseDecksJson(String(json)) : [];
    this.deckCache = new Map(decks.map((d) => [d.id, d]));
    return this.deckCache;
  }
};
function rowToCard(r) {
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
    lapses: Number(r.lapses)
  };
}
function emptyModel(id) {
  return { id, name: "", fields: [], templates: [], css: "", type: 0 };
}
async function openApkg(adapters, apkgPath, options = {}) {
  return AnkiPackage._create(adapters, apkgPath, options);
}
async function clearCache(adapters) {
  const { fs } = adapters;
  if (!fs.listDir) return 0;
  let entries;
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
    }
  }
  return removed;
}

exports.AnkiPackage = AnkiPackage;
exports.FIELD_SEPARATOR = FIELD_SEPARATOR;
exports.UnsupportedCollectionError = UnsupportedCollectionError;
exports.clearCache = clearCache;
exports.mapFieldsByName = mapFieldsByName;
exports.openApkg = openApkg;
exports.parseDecksJson = parseDecksJson;
exports.parseModelsJson = parseModelsJson;
exports.splitFields = splitFields;
exports.splitTags = splitTags;
//# sourceMappingURL=index.js.map
//# sourceMappingURL=index.js.map