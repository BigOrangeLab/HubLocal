// SPDX-License-Identifier: GPL-3.0-or-later
//
// Behavior checked against open-source Jinjava and a HubSpot portal (see the
// fx_* cases in oracle/cases.json). These tests pin it without either.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Environment } from '../src/index.ts';

const env = new Environment();
const r = (tpl: string, ctx: Record<string, unknown> = {}) => env.fromString(tpl).renderWithDetails(ctx);
const out = (tpl: string, ctx: Record<string, unknown> = {}) => r(tpl, ctx).output;
const D = Date.UTC(2026, 0, 2, 15, 4, 5);

describe('numbers', () => {
  test('a whole float is a float, not an integer', () => {
    assert.equal(out('{{ (4/2) is float }} {{ (4/2) is integer }} {{ (4/2) is number }} {{ 2 is float }}'), 'true false true false');
  });
  test('odd and even only accept numbers', () => assert.equal(out("{{ '3' is odd }} {{ 3 is odd }} {{ 2.0 is even }}"), 'false true true'));
  test('doubles print like Java', () => {
    assert.equal(out('{{ 100000000000000000000.0 }} {{ 1.5 * 10000000 }} {{ 0.0001 }} {{ 0.001 }} {{ 12345678.9 }}'), '1.0E20 1.5E7 1.0E-4 0.001 1.23456789E7');
  });
  test('integer powers saturate at the long range', () => assert.equal(out('{{ 2 ** 70 }}|{{ (0-2) ** 65 }}'), '9223372036854775807|-9223372036854775808'));
  test('strings in arithmetic are read strictly', () => {
    assert.equal(out("{{ '5' * 2 }} {{ '2.5' * 2 }} {{ '5' > 3 }} {{ '1e2' * 1 }}"), '10 5.0 true 100.0');
    const bad = r("[{{ '1,000' * 2 }}][{{ ' 5' * 2 }}][{{ 'abc' > 5 }}]");
    assert.equal(bad.output, '[][][]');
    assert.equal(bad.warnings.length, 3);
    assert.match(bad.warnings[0].message, /Cannot use "1,000" as a number/);
  });
  test('int has no base argument', () => {
    const res = r("{{ 'ff'|int(0, 16) }} {{ '12'|int(0, 16) }}");
    assert.equal(res.output, '0 12');
    assert.match(res.warnings[0].message, /ignores the base/);
  });
  test('unary minus applies after filters', () => assert.equal(out("{% set x = -2|abs %}{{ x }} {{ (-'ab'|length) }}"), '-2 -2'));
});

describe('strings', () => {
  test('replace with an empty search string changes nothing', () => assert.equal(out("{{ 'abc'|replace('', '-') }}"), 'abc'));
  test('strings can be sliced but not indexed', () => {
    const res = r("[{{ 'abc'[1] }}][{{ 'abc'[1:] }}]");
    assert.equal(res.output, '[][bc]');
    assert.match(res.warnings[0].message, /can't index strings/);
  });
  test('UTF-16 code units, with half a surrogate pair written as "?"', () => {
    assert.equal(out('{{ s[0:2] }}|{{ s[0:1] }}|{{ s|reverse }}|{{ s|list|length }}|{{ s|truncate(2) }}', { s: '😀abc' }), '😀|?|cba??|5|?...');
  });
  test('Unicode identifiers', () => assert.equal(out('{% set café = 1 %}{% set 名前 = 2 %}{{ café }}{{ 名前 }}'), '12'));
});

describe('regex_replace', () => {
  test('Java syntax: inline flags, $0, \\$, greedy group numbers', () => {
    assert.equal(out("{{ 'Hello'|regex_replace('(?i)h', 'J') }}"), 'Jello');
    assert.equal(out("{{ 'AbA'|regex_replace('(?i)a(?-i)b', 'x') }}"), 'xA');
    assert.equal(out("{{ 'abc'|regex_replace('b', '[$0]') }}"), 'a[b]c');
    assert.equal(out("{{ 'a-b'|regex_replace('-', '\\\\$') }}"), 'a$b');
    assert.equal(out("{{ 'ab'|regex_replace('(a)(b)', '$2$1$12') }}"), 'baa2');
    assert.equal(out("{{ 'a.b'|regex_replace('\\\\Q.\\\\E', '!') }}"), 'a!b');
  });
  test('an invalid pattern or replacement renders nothing, with a warning', () => {
    const res = r("[{{ 'abc'|regex_replace('(', 'x') }}][{{ 'abc'|regex_replace('b', '$3') }}]");
    assert.equal(res.output, '[][]');
    assert.match(res.warnings[0].message, /isn't a valid regular expression/);
    assert.match(res.warnings[1].message, /No group 3/);
  });
});

describe('truncatehtml', () => {
  test('entities count as one character and are written back escaped', () => {
    assert.equal(out("{{ '<p>a &amp; b &amp; c d e</p>'|truncatehtml(5) }}"), '<p>a &amp;...</p>');
  });
  test('a "<" that starts no tag is text', () => {
    assert.equal(out("{{ 'a < b and c'|truncatehtml(7) }}|{{ 'x < y <i>zz</i>'|truncatehtml(20) }}"), 'a &lt; b...|x &lt; y <i>zz</i>');
  });
  test('untruncated HTML is re-serialized too', () => {
    assert.equal(out("{{ '<div>a &amp; b</div><p>c</p>'|truncatehtml(100) }}"), '<div>a &amp; b</div>\n<p>c</p>');
  });
});

describe('ipaddr', () => {
  test('validity, functions and lists', () => {
    assert.equal(out("{{ '192.168.0.1'|ipaddr }} {{ '::1'|ipaddr }} {{ '1.2.3'|ipaddr }} [{{ '1.2.3.4'|ipaddr('ipv6') }}]"), 'true true false []');
    assert.equal(out("{{ '192.168.1.5/24'|ipaddr('network') }} {{ '192.168.1.5/24'|ipaddr('netmask') }} {{ '192.168.1.5/24'|ipaddr('broadcast') }} {{ '192.168.1.5/24'|ipaddr('gateway') }} {{ '192.168.1.5/24'|ipaddr('prefix') }}"),
      '192.168.1.0 255.255.255.0 192.168.1.255 192.168.1.1 24');
    assert.equal(out("{{ '192.168.1.5'|ipaddr('private') }} {{ '8.8.8.8'|ipaddr('public') }} {{ ['1.2.3.4', 'x', '::1']|ipaddr }}"), 'true true [1.2.3.4, ::1]');
    assert.equal(out("{{ '2001:db8::1/32'|ipaddr('network') }} {{ '2001:db8::1/32'|ipaddr('broadcast') }}"), '2001:db8:: 2001:db8:ffff:ffff:ffff:ffff:ffff:ffff');
  });
});

describe('dates', () => {
  test('plus_time clamps the day and takes ChronoUnit names only', () => {
    assert.equal(out("{{ d|plus_time(1, 'months')|datetimeformat('%Y-%m-%d') }} {{ l|plus_time(1, 'years')|datetimeformat('%Y-%m-%d') }}", { d: Date.UTC(2026, 0, 31), l: Date.UTC(2024, 1, 29) }), '2026-02-28 2025-02-28');
    assert.equal(out("{{ d|plus_time(2, 'halfdays')|unixtimestamp }}", { d: 0 }), String(86400000));
    const res = r("[{{ d|plus_time(1, 'day') }}][{{ d|plus_time(1.5, 'days') }}]", { d: 0 });
    assert.equal(res.output, '[][]');
    assert.match(res.warnings[0].message, /isn't a time unit/);
    assert.match(res.warnings[1].message, /whole number/);
  });
  test('Java pattern letters', () => {
    const f = (p: string, ctx: Record<string, unknown> = { d: D }) => out(`{{ d|format_date("${p}") }}`, ctx);
    assert.equal(f("h 'o''clock' a"), "3 o'clock PM");
    assert.equal(out("{{ d|format_date('YYYY ww') }} {{ e|format_date('YYYY ww') }}", { d: D, e: Date.UTC(2026, 11, 31) }), '2026 01 2027 01');
    assert.equal(f('Q QQ QQQ QQQQ'), '1 01 Q1 1st quarter');
    assert.equal(f('MMMMM EEEEE'), 'J F');
    assert.equal(f('e ee eee eeee'), '6 06 Fri Friday');
    assert.equal(out("{{ d|format_datetime('zzzz', 'America/New_York') }}|{{ d|format_datetime('ZZZZ ZZZZZ O', 'Asia/Kolkata') }}", { d: D }), 'Eastern Standard Time|GMT+05:30 +05:30 GMT+5:30');
  });
  test('the week starts on the locale\'s first day', () => {
    const de = new Environment({ locale: 'de-DE' });
    assert.equal(de.fromString("{{ d|format_date('e') }}").render({ d: D }), '5');
  });
  test('an unknown time zone renders nothing, with a warning', () => {
    const res = r("[{{ 0|datetimeformat('%H', 'Mars/Base') }}][{{ 0|format_datetime('HH', 'UTC+2') }}]");
    assert.equal(res.output, '[][02]');
    assert.match(res.warnings[0].message, /Invalid time zone "Mars\/Base"/);
  });
  test('strtotime: zones, adjacent fields, and Java\'s checks', () => {
    const t = (s: string, p: string) => out(`[{{ '${s}'|strtotime('${p}')|unixtimestamp }}]`);
    const ms = String(Date.UTC(2026, 0, 2, 15, 4));
    assert.equal(t('20260102 1504 +0000', 'yyyyMMdd HHmm Z'), `[${ms}]`);
    assert.equal(t('2026-01-02 15:04 UTC', 'yyyy-MM-dd HH:mm z'), `[${ms}]`);
    assert.equal(t('2026-01-02 15:04 Europe/Paris', 'yyyy-MM-dd HH:mm VV'), `[${Date.UTC(2026, 0, 2, 14, 4)}]`);
    assert.equal(t('2026-01-02 15:04 GMT+2', 'yyyy-MM-dd HH:mm O'), `[${Date.UTC(2026, 0, 2, 13, 4)}]`);
    assert.equal(t('2026-01-02 15:04 +02', 'yyyy-MM-dd HH:mm X'), `[${Date.UTC(2026, 0, 2, 13, 4)}]`);
    assert.equal(t('0026-01-02 15:04 +0000', 'yyyy-MM-dd HH:mm Z'), '[-61346537760000]');
    assert.equal(t('2026-02-30 15:04 +0000', 'yyyy-MM-dd HH:mm Z'), `[${Date.UTC(2026, 1, 28, 15, 4)}]`);
    // No time of day, or a field out of range: Java can't build a ZonedDateTime.
    assert.equal(t('2026-01-02 +0000', 'yyyy-MM-dd Z'), '[]');
    assert.equal(t('2026-13-02 15:04 +0000', 'yyyy-MM-dd HH:mm Z'), '[]');
    assert.equal(t('2026-01-02 25:04 +0000', 'yyyy-MM-dd HH:mm Z'), '[]');
  });
});

describe('macros', () => {
  test('macros may call themselves, as on HubSpot', () => {
    assert.equal(out('{% macro f(n) %}{% if n > 0 %}{{ n }}{{ f(n - 1) }}{% endif %}{% endmacro %}{{ f(3) }}'), '321');
  });
});

describe('review fixes', () => {
  test('an empty string is 0 in comparisons and arithmetic', () => {
    assert.equal(out("{% set lim = '' %}{% if lim > 0 %}y{% else %}n{% endif %}|{% set s = '' %}{{ s * 2 }}|{{ s < 1 }}"), 'n|0|true');
  });
  test('an if test that fails counts as false: later branches still run', () => {
    const res = r("{% set lim = 'abc' %}{% if lim > 0 %}y{% elif true %}e{% else %}n{% endif %}");
    assert.equal(res.output, 'e');
    assert.match(res.warnings[0].message, /as a number/);
  });
  test('a whole-number power truncates; ** and // reject strings', () => {
    assert.equal(out('{{ 2 ** (0-1) }}|{{ 7 ** (0-2) }}|{{ 2.0 ** (0-1) }}'), '0|0|0.5');
    const res = r("[{{ '2' ** 2 }}][{{ '7' // 2 }}]");
    assert.equal(res.output, '[][]');
    assert.equal(res.warnings.length, 2);
  });
  test('odd and even truncate first', () => assert.equal(out('{{ 3.5 is odd }}|{{ 2.5 is even }}|{{ 4 is even }}'), 'true|true|true'));
});

describe('equality and membership (es_* and tv_* cases)', () => {
  test('== converts by type: "" is 0, numeric strings match numbers', () => {
    assert.equal(out('{{ "" == 0 }}|{{ 0 == "" }}|{{ "" != 0 }}|{{ "" == 0.0 }}|{{ "0" == 0 }}|{{ "1" == 1.0 }}|{{ " 1 " == 1.0 }}'), 'true|true|false|true|true|true|true');
    assert.equal(out('{% if s == 0 %}y{% else %}n{% endif %}', { s: '' }), 'y');
  });
  test('== with a string that is not a number aborts the expression', () => {
    const res = r('[{{ "abc" == 0 }}][{{ "1.5" == 1 }}][{{ " 1" == 1 }}]');
    assert.equal(res.output, '[][][]');
    assert.equal(res.warnings.length, 3);
    assert.match(res.warnings[0].message, /Cannot compare "abc" with a whole number/);
  });
  test('== with a boolean compares truthiness; lists compare without coercion', () => {
    assert.equal(out('{{ "" == false }}|{{ "abc" == false }}|{{ "abc" == true }}|{{ "false" == false }}|{{ "" == none }}'), 'true|false|true|true|false');
    assert.equal(out('{{ [1] == [1.0] }}|{{ [1] == ["1"] }}|{{ [1] == "[1]" }}'), 'false|false|true');
    assert.equal(out('{{ "" is equalto 0 }}|{{ "a" is ne "a" }}'), 'true|false');
  });
  test('in converts the value to each item\'s type', () => {
    assert.equal(out('{{ "" in [0] }}|{{ 0 in [""] }}|{{ "1" in [1] }}|{{ 1 in ["1"] }}|{{ "1.0" in [1] }}|{{ "x" in [0] }}'), 'true|false|true|true|false|false');
    assert.equal(out('{{ "a" in [0, "a"] }}|{{ "1" in [1.5, 1] }}|{{ 1.5 in [1] }}|{{ none in [0] }}|{{ 2 in [] }}'), 'true|true|true|true|false');
    assert.equal(out('{{ "1" is in [1] }}|{{ [1] is containing "1" }}'), 'true|true');
  });
  test('the string "false" is falsy, in any case', () => {
    assert.equal(out('{% if "false" %}y{% else %}n{% endif %}{% if "FALSE"|safe %}y{% else %}n{% endif %}{% if "false " %}y{% else %}n{% endif %}'), 'nny');
    assert.equal(out('{{ not "false" }}|{{ "false" or "x" }}|{{ ["a","false"]|select("truthy")|list }}|{{ "false"|default("d", true) }}'), 'true|x|[a]|d');
  });
});

describe('template follow-ups (fu_* cases)', () => {
  test('unless with a failing test runs its body', () => {
    const res = r('A{% unless "abc" > 0 %}u{% else %}e{% endunless %}B|{% unless 1 > 0 %}u{% else %}e{% endunless %}');
    assert.equal(res.output, 'AuB|e');
    assert.equal(res.warnings.length, 1);
  });
  test('indent indents blank lines too', () => {
    assert.equal(out('{{ "a\\n\\nb"|indent(2) }}|{{ "a\\n"|indent(2, true) }}'), 'a\n  \n  b|  a\n  ');
  });
  test('list methods compare without converting types', () => {
    assert.equal(out('{{ [1].index("1") }}|{{ [1,"1"].count(1) }}|{{ [1].contains("1") }}|{{ [1.0].contains(1) }}|{{ [1].contains(1) }}'), '-1|1|false|false|true');
    assert.equal(out('{% set l = [1, "1"] %}{% do l.remove("1") %}{{ l }}'), '[1]');
  });
  test('whole numbers out of long range and Java hex floats', () => {
    const res = r('[{{ "99999999999999999999" == 1 }}]|{{ "0x1p3" == 8.0 }}|{{ "0x1.8p1" == 3.0 }}|{{ "9223372036854775807" == 1 }}');
    assert.equal(res.output, '[]|true|true|false');
    assert.equal(res.warnings.length, 1);
  });
  test('more equality and membership paths', () => {
    const res = r('[{{ "abc" is ne 0 }}][{{ "abc" != 0 }}]');
    assert.equal(res.output, '[][]');
    assert.equal(res.warnings.length, 2);
    assert.equal(out('{{ [1, "a"] is containingall ["1", "a"] }}|{{ "1" in {1: "a"} }}|{{ ("1"|escape) == 1 }}'), 'true|true|true');
  });
});

describe('round as BigDecimal (nf_* cases)', () => {
  test('negative precision rounds to tens and prints like BigDecimal', () => {
    assert.equal(out('{{ 1234.5678|round(-2) }}|{{ 1234.5678|round(-1, "floor") }}|{{ 1250|round(-2) }}'), '1.2E+3|1.23E+3|1.3E+3');
  });
  test('tiny and huge results print like BigDecimal', () => {
    assert.equal(out('{{ 1e-10|round(12) }}|{{ 0.0000001|round(10) }}|{{ 1e-5|round(3) }}'), '1.00E-10|1.000E-7|0.000');
    assert.equal(out('{{ 1.5e30|round(1) }}'), '1500000000000000000000000000000.0');
  });
  test('zero coefficients, string input and rounding twice', () => {
    assert.equal(out('{{ 0|round(-2) }}|{{ 0|round(7) }}|{{ 0|round(2) }}|{{ "1.5"|round }}|{{ "1e3"|round(-2) }}|{{ 9.5|round(2)|round(1) }}'), '0E+2|0E-7|0.00|2|1.0E+3|9.5');
  });
  test('a huge exponent fails fast instead of building the number', () => {
    const start = Date.now();
    const res = r('[{{ "1e99999999"|round }}]|{{ "1e-99999999"|round(2) }}|{{ "1e-99999999"|round(2, "ceil") }}|{{ "-1e-99999999"|round(2, "floor") }}');
    assert.equal(res.output, '[]|0.00|0.01|-0.01');
    assert.equal(res.warnings.length, 1);
    assert.ok(Date.now() - start < 1000);
  });
  test('rounding modes', () => {
    assert.equal(out('{{ 2.675|round(2) }}|{{ (0-2.5)|round }}|{{ 1.21|round(1, "ceil") }}|{{ (0-1.21)|round(1, "ceil") }}|{{ (0-1.21)|round(1, "floor") }}'), '2.68|-3|1.3|-1.2|-1.3');
  });
});

describe('review follow-ups', () => {
  test('unless negates only its own test, not the elif branches', () => {
    assert.equal(out('{% unless true %}u{% elif true %}e{% endunless %}|{% unless "abc" > 0 %}u{% elif true %}e{% endunless %}'), 'e|u');
  });
  test('long bounds and signs', () => {
    const res = r('{{ "-9223372036854775808" == 1 }}|{{ "+5" == 5 }}|[{{ "+9223372036854775808" == 1 }}]');
    assert.equal(res.output, 'false|true|[]');
    assert.equal(res.warnings.length, 1);
  });
  test('hex floats at the edges of the double range', () => {
    assert.equal(out('{{ "0x1000000p-1080" == 0.0 }}'), 'false');
  });
});

describe('datetimeformat codes (dt_* cases)', () => {
  const t = 1796317509000; // Thursday 2026-12-03 17:05:09 UTC
  const f = (fmt: string, locale?: string) => out(`{{ t|datetimeformat('${fmt}'${locale ? `, 'UTC', '${locale}'` : ''}) }}`, { t });
  test('codes map to Java patterns', () => {
    assert.equal(f('%e|%k|%l|%h|%f|%U|%W|%j'), '3|17|5|05|000000|49|49|337');
  });
  test('%- drops the pattern\'s first letter', () => {
    assert.equal(f('[%-e][%-y][%-b][%-a][%-p][%-z][%-f][%-h][%-%]'), '[][2026][12][Thu][][][00000][5][%]');
  });
  test('%c, %x and %X are localized', () => {
    assert.equal(f('%c|%x|%X'), 'Dec 3, 2026, 5:05:09\u202fPM|12/3/26|5:05:09\u202fPM'); // a narrow no-break space before PM, as in Java 20+
    assert.equal(f('%c', 'sr-Cyrl-ME'), '3. 12. 2026. 17:05:09');
  });
  test('%w counts from the locale\'s first day of the week', () => {
    assert.equal(f('%w') + f('%w', 'sr-Cyrl-ME'), '54');
  });
  test('%OB is the standalone month; %O% is an unknown code', () => {
    assert.equal(f('%OB|%-OB'), 'December|Dec');
    const res = r("[{{ t|datetimeformat('%O%') }}]", { t });
    assert.equal(res.output, '[]');
    assert.equal(res.warnings.length, 1);
  });
  test('Java patterns and styles; invalid patterns render nothing', () => {
    assert.equal(out(`{{ t|datetimeformat("yyyy-MM-dd HH:mm|EEEE 'at' h a") }}`, { t }), '2026-12-03 17:05|Thursday at 5 PM');
    assert.equal(f('long'), 'December 3, 2026, 5:05:09\u202fPM UTC');
    assert.equal(f('long', 'sr-Cyrl-ME'), '3. децембар 2026. 17:05:09 UTC');
    // Java 21's own long/full separators (not Intl's "at", "alle", "klo" or the medium one).
    assert.equal(f('long', 'it-IT') + '|' + f('long', 'pt-BR') + '|' + f('long', 'fi-FI'), '3 dicembre 2026 17:05:09 UTC|3 de dezembro de 2026 17:05:09 UTC|3. joulukuuta 2026 17.05.09 UTC');
    assert.equal(out("{{ t|format_datetime('long') }}", { t }), 'December 3, 2026, 5:05:09\u202fPM Z');
    const res = r("[{{ t|datetimeformat('hello') }}][{{ t|datetimeformat('ddd') }}][{{ t|format_date('MMMM d at h') }}]", { t });
    assert.equal(res.output, '[][][]');
    assert.equal(res.warnings.length, 3);
    assert.match(res.warnings[0].message, /unknown pattern letter "l"/);
  });
  test('an unknown code renders nothing and warns; a lone % is literal', () => {
    const res = r("[{{ t|datetimeformat('%q') }}][{{ t|datetimeformat('%D') }}][{{ t|datetimeformat('%O') }}][{{ t|datetimeformat('100%') }}]", { t });
    assert.equal(res.output, '[][][][100%]');
    assert.equal(res.warnings.length, 3);
    assert.match(res.warnings[0].message, /unknown format code "%q"/);
  });
});

describe('negated POSIX classes (rx_posix_neg* cases)', () => {
  test('match the complement, whole code points, and fold case like RE2', () => {
    assert.equal(out('{{ "ab1-c"|regex_replace("[[:^alpha:]]", "_") }}|{{ "a1 b2"|regex_replace("[[:^digit:] ]", "") }}|{{ "a1b2"|regex_replace("[^[:^digit:]]", "#") }}'), 'ab__c|12|a#b#');
    assert.equal(out('{{ "a😀b"|regex_replace("[[:^alpha:]]", "_") }}'), 'a_b');
    assert.equal(out('{{ "aB1"|regex_replace("(?i)[[:^lower:]]", "_") }}|{{ "aB1"|regex_replace("[[:^lower:]]+", "_") }}'), 'aB_|a_');
  });
});

describe('format_number (fn_* cases)', () => {
  test('keyword arguments are read by position', () => {
    assert.equal(out('{{ 1234.567|format_number(x="de-DE") }}|{{ 1234.567|format_number(decimal_precision=1) }}|{{ 1234.567|format_number("en-US", decimal_precision=1) }}'), '1.234,567|1,234.567|1,234.6');
  });
  test('a value with no leading number warns and is returned as is', () => {
    const res = r('[{{ "abc"|format_number }}][{{ none|format_number }}]');
    assert.equal(res.output, '[abc][]');
    assert.equal(res.warnings.length, 2);
  });
  test('only the leading number is read, with grouping commas and an upper-case exponent', () => {
    assert.equal(out('[{{ "12abc"|format_number("en-US") }}][{{ "1e3"|format_number("en-US") }}][{{ "1E3"|format_number("en-US") }}][{{ ",5"|format_number("en-US") }}][{{ "1,234.50"|format_number("en-US") }}][{{ "-0.00"|format_number("en-US") }}]'), '[12][1][1,000][5][1,234.5][0]');
  });
  test('booleans and lists warn and are returned as is', () => {
    const res = r('[{{ true|format_number }}][{{ [1]|format_number }}]');
    assert.equal(res.output, '[true][[1]]');
    assert.equal(res.warnings.length, 2);
  });
  test('decimals follow the input, capped by the precision and rounded half to even', () => {
    assert.equal(out('[{{ 1.23456|format_number("en-US") }}][{{ "1.25"|format_number("en-US", 1) }}][{{ "1.35"|format_number("en-US", 1) }}][{{ 1e20|format_number("en-US") }}]'), '[1.23456][1.2][1.4][100,000,000,000,000,000,000]');
  });
  test('an ill-formed tag such as de_DE is the root locale', () => {
    assert.equal(out('[{{ 1234.5|format_number("de_DE") }}][{{ 1234.5|format_number("de-DE") }}]'), '[1,234.5][1.234,5]');
  });
});

describe('datetimeformat locales (dl_* cases)', () => {
  const t = 1796317509000;
  test('a tag Java can\'t read ("de_DE", "@@bad") is the root locale, without a warning', () => {
    const res = r("[{{ t|datetimeformat('%A|%B|%x|%X|%w', 'UTC', 'de_DE') }}][{{ t|datetimeformat('%c', 'UTC', '@@bad') }}]", { t });
    assert.equal(res.output, '[Thu|Dec|2026-12-03|17:05:09|5][2026 Dec 3 17:05:09]');
    assert.equal(res.warnings.length, 0);
  });
  test('regional long-style separators (pt-PT differs from pt-BR)', () => {
    assert.equal(out("{{ t|datetimeformat('long', 'UTC', 'pt-PT') }}", { t }), '3 de dezembro de 2026, 17:05:09 UTC');
  });
  test('a bare language has Sunday-first weeks, as in Java', () => {
    assert.equal(out("{{ t|datetimeformat('%w %U', 'UTC', 'fr') }}|{{ t|datetimeformat('%w %U', 'UTC', 'fr-FR') }}", { t }), '5 49|4 49');
  });
});

describe('none and tojson (none_missing, tojson_sorted_keys)', () => {
  test('a missing variable or key is none, as in Jinjava', () => {
    assert.equal(out('{% set d = {"a": 1} %}[{{ d.x is none }}][{{ nope is none }}][{{ d.x is defined }}][{{ nope.y is none }}]'), '[true][true][false][true]');
  });
  test('tojson sorts dict keys at every level, as HubSpot does', () => {
    assert.equal(out('{{ {"b": 1, "a": {"d": 1, "c": 2} }|tojson }}'), '{"a":{"c":2,"d":1},"b":1}');
    assert.equal(out('{{ {"9": 1, "10": 2, "a": [none]}|tojson }}'), '{"10":2,"9":1,"a":[null]}');
  });
});
