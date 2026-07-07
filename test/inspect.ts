import { openApkg } from '../src/index';
import { nodeAdapters } from './nodeAdapters';

const APKG = process.argv[2];

function truncate(s: string, n = 60): string {
  const oneLine = s.replace(/\n/g, '\\n');
  return oneLine.length > n ? oneLine.slice(0, n) + '…' : oneLine;
}

async function main() {
  console.log('Opening:', APKG);
  const pkg = await openApkg(nodeAdapters, APKG, { cleanupOnClose: false });

  try {
    const decks = await pkg.getDecks();
    console.log('\n=== DECKS (' + decks.length + ') ===');
    for (const d of decks) console.log(`  [${d.id}] ${d.name}`);

    const models = await pkg.getModels();
    console.log('\n=== MODELS (' + models.length + ') ===');
    for (const m of models) {
      console.log(
        `  [${m.id}] "${m.name}" type=${m.type} ` +
          `fields=[${m.fields.map((f) => f.name).join(', ')}] ` +
          `templates=[${m.templates.map((t) => t.name).join(', ')}]`
      );
    }

    const notes = await pkg.getNotes();
    console.log('\n=== NOTES (' + notes.length + ') ===');
    for (const n of notes.slice(0, 5)) {
      const fieldStr = Object.entries(n.fields)
        .map(([k, v]) => `${k}="${truncate(v, 40)}"`)
        .join('  ');
      console.log(`  [${n.id}] tags=[${n.tags.join(',')}] ${fieldStr}`);
    }
    if (notes.length > 5) console.log(`  … and ${notes.length - 5} more`);

    const cards = await pkg.getCardsWithNotes();
    console.log('\n=== CARDS (' + cards.length + ') ===');
    for (const c of cards.slice(0, 5)) {
      const front = Object.values(c.note.fields)[0] ?? '';
      console.log(
        `  [${c.id}] deck="${c.deckName}" tmpl="${c.template?.name ?? '?'}" ` +
          `type=${c.type} front="${truncate(String(front), 40)}"`
      );
    }
    if (cards.length > 5) console.log(`  … and ${cards.length - 5} more`);

    const media = await pkg.getMedia();
    const mediaCount = Object.keys(media).length;
    console.log('\n=== MEDIA (' + mediaCount + ') ===');
    for (const [k, v] of Object.entries(media).slice(0, 5)) {
      console.log(`  ${k} -> ${v}`);
    }

    // --- Sanity / integrity checks ---
    console.log('\n=== INTEGRITY CHECKS ===');
    const check = (label: string, ok: boolean, detail = '') =>
      console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);

    check('at least one deck', decks.length > 0);
    check('at least one model', models.length > 0);
    check('at least one note', notes.length > 0);
    check('at least one card', cards.length > 0);

    const notesMissingFields = notes.filter(
      (n) => Object.keys(n.fields).length === 0
    );
    check('all notes have named fields', notesMissingFields.length === 0,
      notesMissingFields.length ? `${notesMissingFields.length} without` : '');

    const cardsMissingTemplate = cards.filter((c) => !c.template);
    check('all cards resolved a template', cardsMissingTemplate.length === 0,
      cardsMissingTemplate.length ? `${cardsMissingTemplate.length} unresolved` : '');

    const cardsMissingDeck = cards.filter((c) => !c.deckName);
    check('all cards resolved a deck name', cardsMissingDeck.length === 0,
      cardsMissingDeck.length ? `${cardsMissingDeck.length} without name` : '');

    const orphanCards = cards.length !==
      (await pkg.rawQuery('SELECT COUNT(*) as c FROM cards'))[0].c;
    check('all cards joined to a note (no orphans dropped)', !orphanCards);
  } finally {
    await pkg.close();
  }
}

main().catch((e) => {
  console.error('\nERROR:', e);
  process.exit(1);
});
