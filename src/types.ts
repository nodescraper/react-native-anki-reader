/**
 * Domain types representing the parsed contents of an Anki collection.
 *
 * These are deliberately friendlier than Anki's raw schema: fields are
 * split and named, models/decks are resolved into objects, and timestamps
 * are exposed as-is (Anki stores them as seconds or milliseconds since
 * epoch depending on the column — see individual field docs).
 */

/** A field definition within a note type (model). */
export interface AnkiField {
  name: string;
  /** Ordinal position of the field within the note. */
  ord: number;
}

/** A card template within a note type (model). */
export interface AnkiTemplate {
  name: string;
  ord: number;
  /** Front-side format string (contains `{{Field}}` placeholders). */
  qfmt: string;
  /** Back-side format string. */
  afmt: string;
}

/** A note type. Determines the fields a note has and the cards it generates. */
export interface AnkiModel {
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
export interface AnkiDeck {
  id: number;
  name: string;
}

/**
 * A note: the underlying fact. Field values are exposed both as an ordered
 * array (`fieldValues`) and as a name→value map (`fields`) for convenience.
 */
export interface AnkiNote {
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
export interface AnkiCard {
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
export interface ResolvedCard extends AnkiCard {
  note: AnkiNote;
  model: AnkiModel;
  /** The specific template this card uses (by `ord`). */
  template: AnkiTemplate | undefined;
  deckName: string;
}

/** Media mapping: numeric filename in the archive → original filename. */
export type MediaMap = Record<string, string>;

/** Options for opening a collection. */
export interface OpenOptions {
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
