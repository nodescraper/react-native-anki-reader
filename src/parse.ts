import type {
  AnkiModel,
  AnkiDeck,
  AnkiField,
  AnkiTemplate,
} from './types';

/**
 * Anki separates the fields of a note within a single string using the
 * ASCII Unit Separator character (0x1f).
 */
export const FIELD_SEPARATOR = '\x1f';

/** Split a raw `flds` string into individual field values. */
export function splitFields(flds: string): string[] {
  // An empty note still has one (empty) field, matching Anki behaviour.
  return flds.split(FIELD_SEPARATOR);
}

/** Split a raw `tags` string (space-delimited, space-padded) into an array. */
export function splitTags(tags: string): string[] {
  return tags.split(' ').filter((t) => t.length > 0);
}

/**
 * Parse the `models` JSON blob from the `col` table.
 *
 * In legacy collections this lives in `col.models` as a JSON object keyed
 * by model id. In newer (post-schema-11) collections models live in
 * dedicated tables instead; `parseModelsFromRows` handles that case.
 */
export function parseModelsJson(modelsJson: string): AnkiModel[] {
  const raw = JSON.parse(modelsJson) as Record<string, RawModel>;
  return Object.values(raw).map(normalizeModel);
}

/** Parse the `decks` JSON blob from the legacy `col` table. */
export function parseDecksJson(decksJson: string): AnkiDeck[] {
  const raw = JSON.parse(decksJson) as Record<string, RawDeck>;
  return Object.values(raw).map((d) => ({
    id: Number(d.id),
    name: String(d.name),
  }));
}

interface RawModel {
  id: number | string;
  name: string;
  css?: string;
  type?: number;
  flds: Array<{ name: string; ord: number }>;
  tmpls: Array<{ name: string; ord: number; qfmt: string; afmt: string }>;
}

interface RawDeck {
  id: number | string;
  name: string;
}

function normalizeModel(m: RawModel): AnkiModel {
  const fields: AnkiField[] = (m.flds ?? [])
    .map((f) => ({ name: f.name, ord: f.ord }))
    .sort((a, b) => a.ord - b.ord);

  const templates: AnkiTemplate[] = (m.tmpls ?? [])
    .map((t) => ({ name: t.name, ord: t.ord, qfmt: t.qfmt, afmt: t.afmt }))
    .sort((a, b) => a.ord - b.ord);

  return {
    id: Number(m.id),
    name: m.name,
    css: m.css ?? '',
    type: m.type ?? 0,
    fields,
    templates,
  };
}

/**
 * Build the name→value map for a note's fields given its model.
 * If the note has more values than the model has fields (or vice versa),
 * we map what we can and leave the rest under numeric keys / unmapped.
 */
export function mapFieldsByName(
  fieldValues: string[],
  model: AnkiModel | undefined
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!model) {
    fieldValues.forEach((v, i) => {
      out[String(i)] = v;
    });
    return out;
  }
  model.fields.forEach((f) => {
    out[f.name] = fieldValues[f.ord] ?? '';
  });
  return out;
}
