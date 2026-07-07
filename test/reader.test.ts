import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { createRequire } from 'node:module';
import { zipSync, strToU8 } from 'fflate';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: typeof import('node:sqlite').DatabaseSync;
};

import { openApkg, clearCache, splitFields, splitTags, FIELD_SEPARATOR } from '../src';
import { nodeAdapters } from './nodeAdapters';

const FS = FIELD_SEPARATOR;

let apkgPath: string;
let workDir: string;

/**
 * Build a minimal but realistic .apkg containing:
 * - one Basic model (Front/Back) and one Cloze-ish extra model
 * - two decks
 * - two notes, three cards
 */
function buildFixtureApkg(): { apkgPath: string; workDir: string } {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anki-fixture-'));
  const dbPath = path.join(workDir, 'collection.anki21');
  const db = new DatabaseSync(dbPath);

  const models = {
    '1000': {
      id: 1000,
      name: 'Basic',
      css: '.card { color: black; }',
      type: 0,
      flds: [
        { name: 'Front', ord: 0 },
        { name: 'Back', ord: 1 },
      ],
      tmpls: [
        { name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{Back}}' },
      ],
    },
    '2000': {
      id: 2000,
      name: 'Basic (and reversed)',
      css: '.card {}',
      type: 0,
      flds: [
        { name: 'Front', ord: 0 },
        { name: 'Back', ord: 1 },
      ],
      tmpls: [
        { name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{Back}}' },
        { name: 'Card 2', ord: 1, qfmt: '{{Back}}', afmt: '{{Front}}' },
      ],
    },
  };

  const decks = {
    '1': { id: 1, name: 'Default' },
    '5555': { id: 5555, name: 'Spanish::Verbs' },
  };

  db.exec(`
    CREATE TABLE col (
      id integer PRIMARY KEY, crt integer, mod integer, scm integer,
      ver integer, dty integer, usn integer, ls integer,
      conf text, models text, decks text, dconf text, tags text
    );
    CREATE TABLE notes (
      id integer PRIMARY KEY, guid text, mid integer, mod integer, usn integer,
      tags text, flds text, sfld text, csum integer, flags integer, data text
    );
    CREATE TABLE cards (
      id integer PRIMARY KEY, nid integer, did integer, ord integer,
      mod integer, usn integer, type integer, queue integer, due integer,
      ivl integer, factor integer, reps integer, lapses integer,
      left integer, odue integer, odid integer, flags integer, data text
    );
  `);

  db.prepare(
    `INSERT INTO col (id, crt, mod, scm, ver, dty, usn, ls, conf, models, decks, dconf, tags)
     VALUES (1, 0, 0, 0, 11, 0, 0, 0, '{}', ?, ?, '{}', '{}')`
  ).run(JSON.stringify(models), JSON.stringify(decks));

  // Note 1: Basic
  db.prepare(
    `INSERT INTO notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, 0, 0, '')`
  ).run(
    101,
    'guid-101',
    1000,
    111,
    ' verb spanish ',
    `hablar${FS}to speak`,
    'hablar'
  );

  // Note 2: Basic (and reversed) -> generates 2 cards
  db.prepare(
    `INSERT INTO notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, 0, 0, '')`
  ).run(102, 'guid-102', 2000, 112, '', `comer${FS}to eat`, 'comer');

  const insCard = db.prepare(
    `INSERT INTO cards (id, nid, did, ord, mod, usn, type, queue, due, ivl, factor, reps, lapses, left, odue, odid, flags, data)
     VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, '')`
  );
  insCard.run(201, 101, 5555, 0, 2, 2, 5, 10, 2500, 3, 0); // review card
  insCard.run(202, 102, 1, 0, 0, 0, 0, 0, 0, 0, 0);
  insCard.run(203, 102, 1, 1, 0, 0, 0, 0, 0, 0, 0);

  db.close();

  const zip = zipSync({
    'collection.anki21': new Uint8Array(fs.readFileSync(dbPath)),
    media: strToU8('{}'),
  });
  const apkgPath = path.join(workDir, 'fixture.apkg');
  fs.writeFileSync(apkgPath, zip);

  return { apkgPath, workDir };
}

describe('pure parsers', () => {
  it('splits fields on the unit separator', () => {
    expect(splitFields(`a${FS}b${FS}c`)).toEqual(['a', 'b', 'c']);
    expect(splitFields('')).toEqual(['']);
  });

  it('splits and trims tags', () => {
    expect(splitTags(' verb spanish ')).toEqual(['verb', 'spanish']);
    expect(splitTags('')).toEqual([]);
  });
});

describe('openApkg end-to-end', () => {
  beforeAll(() => {
    const built = buildFixtureApkg();
    apkgPath = built.apkgPath;
    workDir = built.workDir;
  });

  afterAll(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('reads models', async () => {
    const pkg = await openApkg(nodeAdapters, apkgPath);
    const models = await pkg.getModels();
    const basic = models.find((m) => m.name === 'Basic');
    expect(basic).toBeDefined();
    expect(basic!.fields.map((f) => f.name)).toEqual(['Front', 'Back']);
    await pkg.close();
  });

  it('reads decks', async () => {
    const pkg = await openApkg(nodeAdapters, apkgPath);
    const decks = await pkg.getDecks();
    expect(decks.map((d) => d.name).sort()).toEqual([
      'Default',
      'Spanish::Verbs',
    ]);
    await pkg.close();
  });

  it('reads notes with named fields and tags', async () => {
    const pkg = await openApkg(nodeAdapters, apkgPath);
    const notes = await pkg.getNotes();
    const hablar = notes.find((n) => n.id === 101)!;
    expect(hablar.fields).toEqual({ Front: 'hablar', Back: 'to speak' });
    expect(hablar.tags).toEqual(['verb', 'spanish']);
    await pkg.close();
  });

  it('joins cards with notes, models, templates, and deck names', async () => {
    const pkg = await openApkg(nodeAdapters, apkgPath);
    const cards = await pkg.getCardsWithNotes();
    expect(cards).toHaveLength(3);

    const reviewCard = cards.find((c) => c.id === 201)!;
    expect(reviewCard.deckName).toBe('Spanish::Verbs');
    expect(reviewCard.note.fields.Front).toBe('hablar');
    expect(reviewCard.template?.name).toBe('Card 1');
    expect(reviewCard.factor).toBe(2500);

    // The reversed note should have generated two cards with distinct templates
    const reversed = cards.filter((c) => c.noteId === 102);
    expect(reversed.map((c) => c.template?.name).sort()).toEqual([
      'Card 1',
      'Card 2',
    ]);
    await pkg.close();
  });

  it('cleans up the extract dir on close by default', async () => {
    const extractDir = path.join(workDir, 'extract-cleanup-test');
    const pkg = await openApkg(nodeAdapters, apkgPath, { extractDir });
    expect(fs.existsSync(extractDir)).toBe(true);
    await pkg.close();
    expect(fs.existsSync(extractDir)).toBe(false);
  });

  it('self-heals: removes a stale extract dir before extracting', async () => {
    const extractDir = path.join(workDir, 'stale-test');
    // Simulate an orphaned extraction from a previous crashed run.
    fs.mkdirSync(extractDir, { recursive: true });
    fs.writeFileSync(path.join(extractDir, 'garbage.txt'), 'leftover');

    const pkg = await openApkg(nodeAdapters, apkgPath, {
      extractDir,
      cleanupOnClose: false,
    });
    // The stale garbage file should be gone; a fresh extraction is in place.
    expect(fs.existsSync(path.join(extractDir, 'garbage.txt'))).toBe(false);
    expect(fs.existsSync(path.join(extractDir, 'collection.anki21'))).toBe(true);
    await pkg.close();
    // cleanupOnClose:false, so the fresh extraction remains.
    expect(fs.existsSync(extractDir)).toBe(true);
    fs.rmSync(extractDir, { recursive: true, force: true });
  });

  it('cleans up extraction if opening fails', async () => {
    // Point at a non-.apkg file so unzip/collection lookup fails.
    const badFile = path.join(workDir, 'not-a-deck.txt');
    fs.writeFileSync(badFile, 'this is not a zip');
    const extractDir = path.join(workDir, 'fail-cleanup-test');

    await expect(
      openApkg(nodeAdapters, badFile, { extractDir })
    ).rejects.toBeTruthy();
    // No files should be left behind after a failed open.
    expect(fs.existsSync(extractDir)).toBe(false);
  });

  it('clearCache removes only our straggler dirs', async () => {
    // Build a fake cache dir with a mix of our dirs and unrelated ones.
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anki-cache-'));
    fs.mkdirSync(path.join(cacheDir, 'anki-reader-deck1'));
    fs.mkdirSync(path.join(cacheDir, 'anki-reader-deck2'));
    fs.mkdirSync(path.join(cacheDir, 'something-else'));
    fs.writeFileSync(path.join(cacheDir, 'a-file'), 'x');

    const scopedAdapters = {
      ...nodeAdapters,
      fs: { ...nodeAdapters.fs, cacheDir },
    };
    const removed = await clearCache(scopedAdapters);

    expect(removed).toBe(2);
    expect(fs.existsSync(path.join(cacheDir, 'anki-reader-deck1'))).toBe(false);
    expect(fs.existsSync(path.join(cacheDir, 'something-else'))).toBe(true);
    expect(fs.existsSync(path.join(cacheDir, 'a-file'))).toBe(true);

    fs.rmSync(cacheDir, { recursive: true, force: true });
  });
});
