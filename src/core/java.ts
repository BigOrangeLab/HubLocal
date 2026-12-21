// SPDX-License-Identifier: GPL-3.0-or-later
//
// Small emulations of Java behavior that HubL inherits from running on the JVM:
// RE2/J regex syntax and java.util.regex replacement strings, Double.toString,
// and the "?" that lone UTF-16 surrogates become when a page is encoded.

const RE2_UNSUPPORTED = 'RE2 syntax has no';

const hexEscape = (ch: string) => {
  const n = ch.charCodeAt(0);
  if (n >= 0xd800 && n <= 0xdfff) return ch; // half of a surrogate pair: not punctuation
  return n <= 0xff ? '\\x' + n.toString(16).padStart(2, '0') : '\\u' + n.toString(16).padStart(4, '0');
};

/** RE2's ASCII POSIX classes, as the inside of a JavaScript character class. */
const POSIX_CLASSES: Record<string, string> = {
  alnum: '0-9A-Za-z', alpha: 'A-Za-z', ascii: '\\x00-\\x7f', blank: '\\t ', cntrl: '\\x00-\\x1f\\x7f',
  digit: '0-9', graph: '!-~', lower: 'a-z', print: ' -~', punct: '!-\\/:-@\\[-`{-~',
  space: '\\t\\n\\v\\f\\r ', upper: 'A-Z', word: '0-9A-Za-z_', xdigit: '0-9A-Fa-f',
};

/**
 * Translate an RE2 pattern (Jinjava's regex_replace uses Google's RE2/J) to a
 * JavaScript one. Handles inline flags such as (?i) (JavaScript only has scoped
 * modifiers), \Q...\E quoting, \A and \z anchors, (?P<name>...) groups and
 * \pL classes. Throws SyntaxError for what RE2 rejects (backreferences,
 * lookaround, atomic groups, possessive quantifiers, \Z) and for a result that
 * isn't a valid JavaScript regex.
 */
export function re2Regex(pattern: string): RegExp {
  let out = '';
  // For each open group: how many extra ")" an inline flag inside it added.
  const closers: number[] = [0];
  let inClass = false;
  // Where the current character class starts in `out`, whether it's negated,
  // and the negated POSIX classes ([:^alpha:]) found in it.
  let classStart = 0;
  let classNegated = false;
  let negPosix: string[] = [];
  let unicode = false;
  let afterQuantifier = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    const quantified = afterQuantifier;
    afterQuantifier = false;
    if (c === '\\') {
      const n = pattern[i + 1];
      if (n === undefined) throw new SyntaxError('the pattern ends with a lone backslash');
      if (/[1-9]/.test(n) && !/\d/.test(pattern[i + 2] ?? '')) throw new SyntaxError(`${RE2_UNSUPPORTED} backreferences (\\${n})`);
      if (n === 'Z' || n === 'G') throw new SyntaxError(`${RE2_UNSUPPORTED} \\${n}; use \\z for the end of the text`);
      if (n === 'p' || n === 'P') {
        // \pL or \p{Greek}: JavaScript needs braces, and Script= for script names.
        const m = /^\{\^?([A-Za-z_]+)\}|^([A-Za-z])/.exec(pattern.slice(i + 2));
        if (!m) throw new SyntaxError('bad \\p class');
        const neg = n === 'P' !== pattern.slice(i + 2).startsWith('{^');
        const name = m[1] ?? m[2];
        const prop = name === 'Any' ? 'Any' : name.length <= 2 ? name : `Script=${name}`;
        out += (neg ? '\\P{' : '\\p{') + prop + '}';
        unicode = true;
        i += 1 + m[0].length;
        continue;
      }
      if (n === 'Q') {
        const end = pattern.indexOf('\\E', i + 2);
        const lit = pattern.slice(i + 2, end === -1 ? undefined : end);
        out += lit.replace(/[\\^$.*+?()[\]{}|\/-]/g, hexEscape);
        i = end === -1 ? pattern.length : end + 1;
        continue;
      }
      if (!inClass && n === 'A') { out += '(?<![\\s\\S])'; i++; continue; }
      if (!inClass && n === 'z') { out += '(?![\\s\\S])'; i++; continue; }
      // Escaped punctuation (\-, \#): JavaScript's unicode mode rejects some of it, so write it as \xNN.
      out += /[a-zA-Z0-9]/.test(n) ? c + n : hexEscape(n);
      i++;
      continue;
    }
    if (inClass) {
      if (c === '[' && pattern[i + 1] === ':') {
        // RE2's POSIX classes, such as [[:alpha:]], are only valid inside brackets.
        const m = /^\[:(\^?)([a-z]+):\]/.exec(pattern.slice(i));
        if (m && POSIX_CLASSES[m[2]] === undefined) throw new SyntaxError(`[:${m[2]}:] is not a POSIX class`);
        if (m) {
          if (m[1]) negPosix.push(POSIX_CLASSES[m[2]]);
          else out += POSIX_CLASSES[m[2]];
          i += m[0].length - 1;
          continue;
        }
      }
      if (c === ']') {
        inClass = false;
        if (negPosix.length) {
          // JavaScript (without the v flag) can't nest a negated class, so build
          // the set from whole classes. Native [^...] classes keep (?i) case
          // folding the way RE2 applies it to a negated class.
          const body = out.slice(classStart + (classNegated ? 2 : 1));
          const negs = negPosix.map((r) => `[^${r}]`);
          out = out.slice(0, classStart) + (classNegated
            // not (body or not A or not B) = A and B and not body
            ? `(?:${negPosix.map((r) => `(?=[${r}])`).join('')}${body ? `(?![${body}])` : ''}[\\s\\S])`
            : `(?:${[...(body ? [`[${body}]`] : []), ...negs].join('|')})`);
          negPosix = [];
          // Outside ASCII, a negated class must match whole code points, as in RE2.
          unicode = true;
          continue;
        }
      }
      out += c;
      continue;
    }
    if (c === '[') {
      inClass = true;
      classStart = out.length;
      classNegated = pattern[i + 1] === '^';
      out += c;
      if (pattern[i + 1] === '^') { out += '^'; i++; }
      if (pattern[i + 1] === ']') { out += '\\]'; i++; }
      continue;
    }
    if (c === '+' && quantified) throw new SyntaxError(`${RE2_UNSUPPORTED} possessive quantifiers`);
    if (c === '*' || c === '+' || c === '?' || (c === '}' && /\{\d+(?:,\d*)?$/.test(pattern.slice(0, i)))) afterQuantifier = true;
    if (c === '(') {
      if (/^\(\?(?:[=!>]|<[=!])/.test(pattern.slice(i))) throw new SyntaxError(`${RE2_UNSUPPORTED} lookahead, lookbehind or atomic groups`);
      if (pattern.startsWith('(?P<', i)) { closers.push(0); out += '(?<'; i += 3; continue; }
      const flags = /^\(\?([a-zA-Z]*)(?:-([a-zA-Z]*))?([:)])/.exec(pattern.slice(i));
      if (flags && (flags[1] || flags[2] !== undefined)) {
        const keep = (f = '') => [...new Set(f.replace(/[^ims]/g, ''))].join('');
        const on = keep(flags[1]);
        const off = keep(flags[2]).replace(new RegExp(`[${on || '_'}]`, 'g'), '');
        const head = on || off ? `(?${on}${off ? '-' + off : ''}:` : '(?:';
        i += flags[0].length - 1;
        if (flags[3] === ':') { out += head; closers.push(0); continue; }
        // (?i) on its own applies to the rest of the enclosing group.
        out += head;
        closers[closers.length - 1]++;
        continue;
      }
      closers.push(0);
      out += c;
      continue;
    }
    if (c === ')') {
      out += ')'.repeat(closers.pop() ?? 0) + ')';
      if (!closers.length) closers.push(0);
      continue;
    }
    out += c;
  }
  out += ')'.repeat(closers[0] ?? 0);
  return new RegExp(out, unicode ? 'gu' : 'g');
}

/**
 * Matcher.replaceAll's replacement syntax: $1, $12 (as many digits as name an
 * existing group), ${name}, and \x for a literal x. Returns a replacer for
 * String.prototype.replace. Throws Error for a reference to a missing group.
 */
export function javaReplacement(repl: string, re: RegExp): (...args: unknown[]) => string {
  const groupCount = (new RegExp(re.source + '|', re.flags.replace('g', '')).exec('') ?? ['']).length - 1;
  type Part = string | number | { name: string };
  const parts: Part[] = [];
  let lit = '';
  for (let i = 0; i < repl.length; i++) {
    const c = repl[i];
    if (c === '\\') {
      if (i + 1 >= repl.length) throw new Error('character to be escaped is missing');
      lit += repl[++i];
      continue;
    }
    if (c !== '$') { lit += c; continue; }
    if (lit) { parts.push(lit); lit = ''; }
    if (repl[i + 1] === '{') {
      const end = repl.indexOf('}', i + 2);
      const name = end === -1 ? '' : repl.slice(i + 2, end);
      if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name)) throw new Error('named capturing group is missing trailing \'}\' or has a bad name');
      parts.push({ name });
      i = end;
      continue;
    }
    const d = repl.charCodeAt(i + 1) - 48;
    if (!(d >= 0 && d <= 9)) throw new Error('Illegal group reference');
    let ref = d;
    i++;
    while (i + 1 < repl.length) {
      const next = repl.charCodeAt(i + 1) - 48;
      if (!(next >= 0 && next <= 9) || ref * 10 + next > groupCount) break;
      ref = ref * 10 + next;
      i++;
    }
    if (ref > groupCount) throw new Error(`No group ${ref}`);
    parts.push(ref);
  }
  if (lit) parts.push(lit);
  return (...args: unknown[]) => {
    const last = args[args.length - 1];
    const named = typeof last === 'object' && last !== null ? last as Record<string, string | undefined> : undefined;
    let s = '';
    for (const p of parts) {
      if (typeof p === 'string') s += p;
      else if (typeof p === 'number') s += (args[p] as string | undefined) ?? '';
      else {
        if (!named || !(p.name in named)) throw new Error(`No group with name {${p.name}}`);
        s += named[p.name] ?? '';
      }
    }
    return s;
  };
}

/**
 * Double.toString: plain decimals from 10^-3 up to 10^7, scientific notation
 * ("1.0E20", "1.5E-4") outside that range, always with a fractional part.
 * The digits are the shortest that round-trip, as in Java 19 and later.
 */
export function javaDouble(n: number): string {
  if (Number.isNaN(n)) return 'NaN';
  if (!Number.isFinite(n)) return n > 0 ? 'Infinity' : '-Infinity';
  if (n === 0) return Object.is(n, -0) ? '-0.0' : '0.0';
  const abs = Math.abs(n);
  if (abs >= 1e-3 && abs < 1e7) {
    const s = String(n);
    return /[.e]/.test(s) ? s : s + '.0';
  }
  const [mant, exp] = n.toExponential().split('e');
  return `${mant.includes('.') ? mant : mant + '.0'}E${Number(exp)}`;
}

/** What a page encoder writes for an unpaired UTF-16 surrogate: "?". */
export function replaceLoneSurrogates(s: string): string {
  return s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '?');
}
