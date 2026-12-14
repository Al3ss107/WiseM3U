#!/usr/bin/env node
'use strict';

/**
 * Catalog extras parser: genres containing a literal `&` must not be split
 * into two bogus extras. Covers path segments, SDK joined extras, URL-encoded
 * values and the `&amp;` copy/paste variant.
 */
const assert = require('assert');
const { parseCatalogPath, parseExtras, normalizeExtra } = require('../src/catalogExtras');

let pass = 0;
function ok(condition, message) {
  assert(condition, message);
  pass++;
  console.log('PASS ' + message);
}

const ampGenre = '🇮🇹 Intrattenimento & Cultura';

const plain = parseExtras(`genre=${ampGenre}`);
ok(plain.genre === ampGenre, 'literal & survives inside genre');

const joined = parseExtras(`genre=${ampGenre}&skip=100`);
ok(joined.genre === ampGenre && joined.skip === '100', 'joined extras split only on known keys');

const encoded = parseExtras(`genre=${encodeURIComponent(ampGenre)}&search=film`);
ok(encoded.genre === ampGenre && encoded.search === 'film', 'URL-encoded value is decoded');

const slash = parseExtras('genre=Rock%2FPop/skip=50');
ok(slash.genre === 'Rock/Pop' && slash.skip === '50', 'slash inside a value is preserved');

const spaces = parseExtras('search=rock & roll&genre=Sport');
ok(spaces.search === 'rock & roll' && spaces.genre === 'Sport', 'ampersand in search survives');

const target = parseCatalogPath(`wise:abc/genre=${ampGenre}&skip=20`);
ok(target.catalogId === 'wise:abc', 'catalog id parsed');
ok(target.extras.genre === ampGenre && target.extras.skip === '20', 'all extras parsed from the path');

const noExtras = parseCatalogPath('wise:abc');
ok(noExtras.catalogId === 'wise:abc' && Object.keys(noExtras.extras).length === 0, 'catalog without extras');

const legacy = parseCatalogPath('wise:abc|tv');
ok(legacy.catalogId === 'wise:abc', 'legacy pipe suffix ignored');

ok(normalizeExtra('  A  &amp;   B  ') === 'A & B', 'entity and whitespace normalization');

console.log(`\nALL CATALOG EXTRA TESTS PASSED (${pass})`);
