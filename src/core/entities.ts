// SPDX-License-Identifier: GPL-3.0-or-later
//
// HTML character references, as an HTML parser decodes them in text.

import { HTML5_ENTITIES, HTML5_LEGACY } from './entities-html5.ts';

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
// What jsoup decodes &#128; to &#159; as: the Windows-1252 characters.
const WIN1252 = [0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178];

function codePoint(cp: number, win1252: boolean): string {
  if (cp === 0 && win1252) return '\0'; // jsoup keeps it; striptags then drops it
  if (!(cp > 0 && cp <= 0x10ffff) || (cp >= 0xd800 && cp <= 0xdfff)) return '\ufffd';
  return String.fromCodePoint(win1252 && cp >= 0x80 && cp <= 0x9f ? WIN1252[cp - 0x80] : cp);
}

/**
 * Decode HTML character references.
 *
 * By default: numeric references, and HTML 4's Latin-1 names and some common
 * others, each ending in ";".
 *
 * With `legacy`, as HubSpot's jsoup (Jinjava's HTML parser) decodes text
 * (f_striptags_html5_entities): every HTML5 name; a Latin-1 name or
 * amp/lt/gt/quot also without its ";" ("&copy 2026"), even before more
 * letters; &#128; to &#159; as Windows-1252 characters (&#150; is "–"). A
 * name jsoup doesn't know stays as written.
 */
export function decodeEntities(s: string, legacy = false): string {
  if (legacy) {
    return s.replace(/&(?:#(?:x([0-9a-f]+)|(\d+));?|([a-z]+\d*)(;?))/gi, (m, hex: string, dec: string, name: string, semi: string) => {
      if (name === undefined) return codePoint(hex !== undefined ? parseInt(hex, 16) : parseInt(dec, 10), true);
      if (semi === ';' && HTML5_ENTITIES.has(name)) return HTML5_ENTITIES.get(name)!;
      // Otherwise the longest name that works without ";" at the start, as
      // HubSpot's jsoup does (&copy2026 is "©2026", &notit; is "¬it;"); the
      // jsoup in open-source Jinjava 2.8.3 leaves these as written.
      for (let k = Math.min(name.length, 6); k > 1; k--) { // no legacy name is longer than 6
        const head = name.slice(0, k);
        if (HTML5_LEGACY.has(head)) return HTML5_ENTITIES.get(head)! + m.slice(1 + k);
      }
      return m;
    });
  }
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e: string) => {
    if (e[0] !== '#') return ENTITIES[e] ?? m;
    return codePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10), false);
  });
}
