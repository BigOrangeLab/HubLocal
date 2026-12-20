// SPDX-License-Identifier: GPL-3.0-or-later
//
// HTML character references, as an HTML parser decodes them in text.

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™',
  hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«',
  raquo: '»', bull: '•', middot: '·', euro: '€', pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶',
  deg: '°', plusmn: '±', times: '×', divide: '÷', iexcl: '¡', iquest: '¿', shy: '­',
};

// HTML 4's Latin-1 entities, U+00A0 to U+00FF in order, and the upper-case
// forms browsers also accept for a few.
'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'
  .split(' ').forEach((name, i) => { ENTITIES[name] = String.fromCharCode(0xa0 + i); });
Object.assign(ENTITIES, { AMP: '&', LT: '<', GT: '>', QUOT: '"', COPY: '©', REG: '®' });
/** Names an HTML parser also takes without ";" (the HTML 4 Latin-1 set and amp, lt, gt, quot). */
const LEGACY: Record<string, true> = {};
for (const k of Object.keys(ENTITIES)) if (/^(amp|lt|gt|quot|AMP|LT|GT|QUOT)$/.test(k) || ENTITIES[k].length === 1 && ENTITIES[k].charCodeAt(0) >= 0xa0 && ENTITIES[k].charCodeAt(0) <= 0xff) LEGACY[k] = true;

/**
 * Decode HTML character references (HTML 4's Latin-1 names and some common
 * others). With `legacy`, a Latin-1 name or amp/lt/gt/quot also decodes
 * without its ";" when no letter or digit follows, as jsoup does in text
 * ("&copy 2026").
 */
export function decodeEntities(s: string, legacy = false): string {
  const re = legacy ? /&(#x[0-9a-f]+;?|#\d+;?|[a-z][a-z0-9]*;|[a-z]+(?![a-z0-9]))/gi : /&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi;
  return s.replace(re, (m, raw: string) => {
    const e = raw.endsWith(';') ? raw.slice(0, -1) : raw;
    if (legacy && !raw.endsWith(';') && e[0] !== '#' && !(e in LEGACY)) return m;
    if (e[0] !== '#') return ENTITIES[e] ?? m;
    const cp = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '�';
  });
}
