'use strict';

/**
 * Stremio catalog extras parser.
 *
 * The SDK receives extras in the path, for example:
 *   /catalog/tv/wise:123/genre=News&skip=100.json
 * Values are not always URL-encoded: a genre such as "News & Sport" arrives
 * with a literal `&`, which a naive split would turn into two bogus extras.
 *
 * Only the known extra names are treated as separators, so `&` and `/` inside
 * a value survive. Both the segment form (`/genre=…/skip=…`) and the joined
 * SDK form (`genre=…&skip=…`) are supported.
 */

const EXTRA_NAMES = ['genre', 'search', 'skip', 'date'];
const EXTRA_BOUNDARY = new RegExp(`[\\/&](?=(?:${EXTRA_NAMES.join('|')})=)`);
const EXTRA_START = new RegExp(`(?:^|[\\/&])(?:${EXTRA_NAMES.join('|')})=`, 'g');

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch (_) {
    // A malformed sequence must not turn a catalog request into a 500:
    // keep the raw value and let the filter simply return no rows.
    return value;
  }
}

/**
 * Canonical form used to compare an extra with a group name.
 * HTML copy/paste can turn `&` into `&amp;`; XMLTV/M3U sources often carry
 * trailing spaces. Neither difference should hide a genre.
 */
function normalizeExtra(value) {
  return String(value == null ? '' : value)
    .normalize('NFC')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Extracts the catalog id and its extras from the route parameter. */
function parseCatalogPath(value) {
  const raw = String(value == null ? '' : value);
  const boundary = raw.match(EXTRA_BOUNDARY);
  const idPart = boundary ? raw.slice(0, boundary.index) : raw;
  const extrasPart = boundary ? raw.slice(boundary.index + 1) : '';
  return {
    // legacy ids from older builds may contain "|extra"
    catalogId: idPart.split('|')[0],
    extras: parseExtras(extrasPart),
  };
}

/**
 * Parses an extras string. Every value ends where the next known extra starts,
 * not at the first `&`: "genre=News & Sport&skip=10" keeps the ampersand.
 */
function parseExtras(value) {
  const raw = String(value == null ? '' : value);
  const matches = [];
  EXTRA_START.lastIndex = 0;
  let match;
  while ((match = EXTRA_START.exec(raw)) !== null) {
    matches.push({ key: match[0].replace(/^[\/&]/, '').replace(/=$/, ''), start: match.index, end: EXTRA_START.lastIndex });
  }
  const out = {};
  for (let i = 0; i < matches.length; i++) {
    const current = matches[i];
    const next = matches[i + 1];
    const stop = next ? next.start : raw.length;
    out[current.key] = normalizeExtra(safeDecode(raw.slice(current.end, stop)));
  }
  return out;
}

module.exports = {
  EXTRA_NAMES,
  parseCatalogPath,
  parseExtras,
  normalizeExtra,
  safeDecode,
};
