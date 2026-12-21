import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Environment } from '../src/index.ts';

const env = new Environment();
const r = (src: string, vars: Record<string, unknown> = {}) => env.renderString(src, vars);

describe('string filters', () => {
  test('case', () => assert.equal(r('{{ "hello world"|title }} {{ "hELLO"|capitalize }} {{ "a"|upper }}'), 'Hello World Hello A'));
  test('trim / replace / cut', () => assert.equal(r('{{ "  x  "|trim }}|{{ "aaa"|replace("a", "b", 2) }}|{{ "a-b-c"|cut("-") }}'), 'x|bba|abc'));
  test('none|trim is the text "null" (trim_none)', () => {
    const res = env.fromString('[{{ none|trim }}][{% if nope|trim %}T{% endif %}][{{ none|lower }}]').renderWithDetails({});
    assert.equal(res.output, '[null][T][]');
    assert.match(res.warnings[0].message, /none\|trim gives the text "null"/);
  });
  test('split trims and drops empties like Jinjava', () => assert.equal(r('{{ "a, b,,c"|split(",") }}'), '[a, b, c]'));
  test('truncate', () => {
    assert.equal(r('{{ "The quick brown fox"|truncate(12) }}'), 'The quick ...');
    assert.equal(r('{{ "The quick brown fox"|truncate(12, true) }}'), 'The quick br...');
    assert.equal(r('{{ "Supercalifragilistic"|truncate(5) }}'), 'S...');
    assert.equal(r('{{ "short"|truncate(12) }}'), 'short');
  });
  test('truncatehtml keeps tags balanced', () => assert.equal(r('{{ "<p>Hello <b>big world</b></p>"|truncatehtml(9) }}'), '<p>Hello <b>...</b></p>'));
  test('striptags', () => assert.equal(r('{{ "<p>a  <b>b</b></p>"|striptags }}'), 'a b'));
  test('striptags spaces block tags and <br> as Jsoup does', () => assert.equal(r(`{{ 'a<br>b<p>c</p>d<b>e</b>f<div>g</div><span>h</span><li>i</li>'|striptags }}`), 'a b c def gh i'));
  // Jinjava reads the text as HTML a second time (Jsoup.clean): entities are
  // decoded, an escaped tag is dropped, and & < > come out escaped. HubSpot
  // gives the same (f_striptags_entities, f_striptags_text, f_striptags_unclosed).
  test('striptags knows every HTML5 entity, and markup that is not a tag', () => {
    // f_striptags_html5_entities and f_striptags_markup, as HubSpot gives them.
    const st = (s: string) => r('{{ s|striptags }}', { s });
    assert.equal(st('&rarr; &hearts;&Scaron;&amp;dagger;&#150;'), '→ ♥Š†–');
    assert.equal(st('&ensp;x'), '\u2002x'); // not whitespace to Java
    assert.equal(st('&copy2026 &notit; &rarrx'), '©2026 ¬it; &amp;rarrx');
    assert.equal(st('<!DOCTYPE html><p>x</p><?php y ?></3>z</><![CDATA[q]]>'), 'xz');
    assert.equal(st('<a title="x>y">t</a> u<a'), 't u');
    // f_striptags_nbsp_controls and f_striptags_rawtext, as HubSpot gives them.
    assert.equal(st('a&amp;nbsp;&amp;nbsp;b|a&nbsp;&nbsp;b|n&#0;o|c&#1;d'), 'a\u00a0\u00a0b|a b|no|c&#x1;d');
    assert.equal(st('<script>a</script>b</script>c|<iframe>x</iframe>y|<!--a--!>b-->c'), 'bc|y|b--&gt;c');
    assert.equal(st('<a href=x="y>z">w'), 'z"&gt;w');
  });
  test('striptags decodes entities, drops escaped tags, and escapes & < >', () => {
    assert.equal(r(`{{ '<p>&quot;q&quot; &amp; x&nbsp;y &rsquo; &lt;i&gt;gone&lt;/i&gt;</p>'|striptags }}`), '"q" &amp; x y ’ gone');
    assert.equal(r(`{{ 'a < b'|striptags }}|{{ '&amp;lt;b&amp;gt;'|striptags }}|{{ '<script>x</script>t'|striptags }}|{{ 'a <!-- open'|striptags }}`), 'a &lt; b|&lt;b&gt;|t|a');
  });
  test('wordcount', () => assert.equal(r('{{ "one two  three"|wordcount }}'), '3'));
  test('format', () => assert.equal(r('{{ "%s is %d"|format("x", 4) }}'), 'x is 4'));
  test('indent', () => assert.equal(r('{{ "a\nb"|indent(2) }}'), 'a\n  b'));
  test('urlize', () => assert.equal(r('{{ "see https://x.io now"|urlize }}'), 'see <a href="https://x.io">https://x.io</a> now'));
  test('regex_replace', () => assert.equal(r('{{ "a1b22"|regex_replace("[0-9]+", "#") }}'), 'a#b#'));
});

describe('escaping', () => {
  test('escape / safe', () => assert.equal(r('{{ "<a>"|escape }}'), '&lt;a&gt;'));
  // Unlike Jinja2, a value marked safe is escaped too, and escaping twice
  // escapes twice (the f_escape_safe oracle case, on Jinjava and a portal).
  test('escape escapes safe values, and escapes again', () =>
    assert.equal(r('{{ "<b>"|safe|escape }}|{{ "<b>"|safe|e }}|{{ "<b>"|escape|escape }}'), '&lt;b&gt;|&lt;b&gt;|&amp;lt;b&amp;gt;'));
  // escape marks its result safe only when the value was, and macro and
  // caller() output is plain text, so autoescape escapes them (ae_* oracle
  // cases; Jinjava and HubSpot agree).
  test('truncatehtml, escape_html and escape_attr keep safe only when the value had it', () => {
    // ae_html_filters (Jinjava and HubSpot); ae_escape_html_attr and f_escape_attr_chars (HubSpot).
    assert.equal(r("{% autoescape %}[{{ '<i>xyzxyz</i>'|truncatehtml(3) }}][{{ '<i>xyzxyz</i>'|safe|truncatehtml(3) }}]{% endautoescape %}"), '[&lt;i&gt;...&lt;/i&gt;][<i>...</i>]');
    assert.equal(r("{% autoescape %}[{{ '<b>'|escape_html }}][{{ '<b>'|escape_attr }}]{% endautoescape %}"), '[&amp;lt;b&amp;gt;][&amp;lt;b&gt;]');
    assert.equal(r(`{{ '<b> & "q" \\'s\\' >'|escape_attr }}`), '&lt;b> &amp; &#34;q&#34; &#39;s&#39; >');
  });
  // Jinjava never registers its CloseHtmlFilter: on HubSpot closehtml prints nothing (f_closehtml).
  test('closehtml prints nothing, with a warning', () => {
    const res = env.fromString("[{{ '<b>x'|closehtml }}]").renderWithDetails();
    assert.equal(res.output, '[]');
    assert.match(res.warnings[0].message, /isn't a filter on HubSpot/);
  });
  test('autoescape escapes |escape on plain text, and macro output', () => {
    assert.equal(r("{% autoescape %}[{{ '<b>'|escape }}][{{ '<b>'|forceescape }}][{{ '<b>'|safe|escape }}]{% endautoescape %}"), '[&amp;lt;b&amp;gt;][&amp;lt;b&amp;gt;][&lt;b&gt;]');
    assert.equal(r("{% macro m() %}<i>x</i>{% endmacro %}{% autoescape %}[{{ m() }}][{{ m()|safe }}]{% endautoescape %}[{{ m() }}]"), '[&lt;i&gt;x&lt;/i&gt;][<i>x</i>][<i>x</i>]');
    assert.equal(r("{% macro w() %}<p>{{ caller() }}</p>{% endmacro %}{% autoescape %}{% call w() %}<u>{% endcall %}{% endautoescape %}"), '&lt;p&gt;&amp;lt;u&amp;gt;&lt;/p&gt;');
  });
  test('urlencode (Java URLEncoder rules)', () => assert.equal(r('{{ "a b&c/d"|urlencode }} {{ {"q": "x y"}|urlencode }}'), 'a+b%26c%2Fd q=x+y'));
  // As a portal renders it (the escape_url_* cases in oracle/hubspot-cases.json).
  test('escape_url normalises an http(s) URL as a URL parser does, with & as &amp;', () =>
    assert.equal(r(`{{ "https://www.example.com/a/b?x=1&y=2#f"|escape_url }}|{{ "http://example.com"|escape_url }}|{{ "HTTPS://EXAMPLE.COM/A"|escape_url }}|{{ "https:/x"|escape_url }}|{{ "https://example.com/a b"|escape_url }}|{{ "https://example.com/it's"|escape_url }}|{{ "https://example.com/?q=<b>"|escape_url }}`),
      "https://www.example.com/a/b?x=1&amp;y=2#f|http://example.com/|https://example.com/A|https://x/|https://example.com/a%20b|https://example.com/it's|https://example.com/?q=%3Cb%3E"));
  test('escape_url keeps a /, # or ? path as written, mailto (unless it has a space) and tel (without spaces)', () =>
    assert.equal(r('{{ "/a b"|escape_url }}|{{ "#x"|escape_url }}|{{ "?q=1&r=2"|escape_url }}|{{ "//example.com/x"|escape_url }}|{{ "MAILTO:A@EXAMPLE.COM"|escape_url }}|{{ "mailto:a b@example.com"|escape_url }}|{{ "tel:+1 555"|escape_url }}'),
      '/a b|#x|?q=1&amp;r=2|//example.com/x|MAILTO:A@EXAMPLE.COM||tel:+1555'));
  test('escape_url can\'t end an attribute: quotes and angle brackets are encoded in every form', () =>
    assert.equal(r(`{{ 'tel:1"><b>x'|escape_url }}|{{ 'mailto:a"><b>@x'|escape_url }}|{{ '/p"q<r>'|escape_url }}`), 'tel:1%22%3E%3Cb%3Ex|mailto:a%22%3E%3Cb%3E@x|/p%22q%3Cr%3E'));
  test('escape_url gives nothing for anything else', () =>
    assert.equal(r('[{{ "page.html"|escape_url }}][{{ "./x"|escape_url }}][{{ "javascript:alert(1)"|escape_url }}][{{ "ftp://example.com/x"|escape_url }}][{{ 12|escape_url }}][{{ none|escape_url }}][{{ "not a url"|escape_url }}]'),
      '[][][][][][][]'));
  test('xmlattr (Jinjava joins with newlines and keeps nulls)', () => assert.equal(r('<a{{ {"href": "/x", "skip": none}|xmlattr }}>'), '<a href="/x"\nskip="">'));
  test('xmlattr reads its argument as Java does', () => assert.equal(r("<a{{ {'x': 1}|xmlattr('no') }}>|<a{{ {'x': 1}|xmlattr('yes') }}>"), '<ax="1">|<a x="1">'));
  test('tojson / fromjson', () => assert.equal(r('{{ {"a": [1, "b"]}|tojson }} {{ (\'{"x": 2}\'|fromjson).x }}'), '{"a":[1,"b"]} 2'));
});

describe('numbers', () => {
  test('int / float', () => assert.equal(r('{{ "42"|int }} {{ "x"|int(7) }} {{ "1.5"|float + 1 }}'), '42 7 2.5'));
  test('round', () => assert.equal(r('{{ 2.5|round }} {{ 3.14159|round(2) }} {{ 2.1|round(0, "ceil") }}'), '3 3.14 3'));
  test('round keeps the requested scale, like a BigDecimal', () => assert.equal(r('{{ 9.5|round(2) }} {{ 0|round(2) }} {{ 9.5|round(2) + 1 }}'), '9.50 0.00 10.5'));
  test('HubL math filters', () => assert.equal(r('{{ 5|add(3) }} {{ 4|multiply(2.5) }} {{ 9|divide(3) }} {{ 5|divide(2) }} {{ 10|divisible(5) }}'), '8 10.0 3 3 true'));
  test('filesizeformat', () => assert.equal(r('{{ 1500|filesizeformat }} {{ 2048|filesizeformat(true) }}'), '1.5 KB 2.0 KiB'));
  test('format_number', () => assert.equal(r('{{ 1234567.891|format_number }}'), '1,234,567.891'));
  test('format_number: a precision that isn\'t a whole number makes the filter fail (fn_bad_precision_*)', () => {
    for (const p of ['"x"', '1.0', 'none', 'nosuch', '99999999999']) {
      const res = env.fromString(`[{{ "1.5"|format_number("en-US", ${p}) }}]`).renderWithDetails({});
      assert.equal(res.output, '[]', p);
      assert.match(res.warnings[0].message, /must be an integer/, p);
    }
    assert.equal(r('[{{ "1.25"|format_number("en-US", "+1") }}][{{ "abc"|format_number("en-US", "x") }}][{{ "1.25"|format_number("en-US", "1"|safe) }}]'), '[1.2][abc][1.2]');
  });
  test('format_currency_value reads keyword arguments only, as on HubSpot', () => {
    assert.equal(r('{{ 1234.5|format_currency_value }}'), '$1,234.50');
    assert.equal(r('{{ 1234.5|format_currency_value(locale="de-DE", currency="EUR", maxDecimalDigits=1) }}'), '1.234,5\u00a0€');
    const res = env.fromString('{{ 1234.5|format_currency_value("de-DE", "EUR") }}').renderWithDetails();
    assert.equal(res.output, '$1,234.50');
    assert.match(res.warnings[0].message, /ignores positional arguments/);
  });
});

describe('sequences', () => {
  const people = [{ n: 'b', age: 30, team: 'x' }, { n: 'a', age: 20, team: 'y' }, { n: 'c', age: 40, team: 'x' }];
  test('length / first / last', () => assert.equal(r('{{ l|length }} {{ l|first }} {{ l|last }}', { l: [1, 2, 3] }), '3 1 3'));
  test('join with attribute', () => assert.equal(r('{{ p|join(", ", "n") }}', { p: people }), 'b, a, c'));
  test('sort by attribute', () => assert.equal(r('{{ p|sort(false, false, "age")|map(attribute="n")|join }}', { p: people }), 'abc'));
  test('sort reverse', () => assert.equal(r('{{ [3,1,2]|sort(true) }}'), '[3, 2, 1]'));
  test('sort: a none item, or an item without the attribute, renders nothing and warns', () => {
    const res = env.fromString("[{{ [3, none, 1]|sort|join(',') }}][{{ [none]|sort|length }}][{{ [{'n':1},{}]|sort(false, false, 'n')|length }}]").renderWithDetails({});
    assert.equal(res.output, '[][1][]');
    assert.match(res.warnings[0].message, /contains a none item/);
    assert.match(res.warnings[1].message, /no value for "n"/);
    assert.equal(r("{{ [3, none, 1]|reject('none')|sort|join(',') }}"), '1,3');
  });
  test('sort leaves dicts and lists in input order, as Jinjava does', () => {
    // Jinjava only compares two Comparable values; maps and lists count as equal.
    assert.equal(r("{{ [{'n':2},{'n':3},{'n':1}]|sort|map(attribute='n')|join(',') }}"), '2,3,1');
    assert.equal(r("{{ [{'n':2},{'n':3},{'n':1}]|sort(true)|map(attribute='n')|join(',') }}"), '2,3,1');
    assert.equal(r('{{ [[2],[3],[1]]|sort|join(",") }}'), '[2],[3],[1]');
    assert.equal(r("{% set d = {'b':1,'a':2} %}{{ d.items()|sort|join(',') }}"), 'b=1,a=2');
    // Sorting by an attribute still compares the attribute's values.
    assert.equal(r("{{ [{'n':2},{'n':1}]|sort(false, false, 'n')|map(attribute='n')|join(',') }}"), '1,2');
  });
  test('selectattr / rejectattr', () => {
    assert.equal(r('{{ p|selectattr("team", "equalto", "x")|map(attribute="n")|join }}', { p: people }), 'bc');
    assert.equal(r('{{ p|rejectattr("age", "gt", 25)|map(attribute="n")|join }}', { p: people }), 'a');
  });
  test('select / reject with tests', () => assert.equal(r('{{ range(6)|select("odd")|list }} {{ range(4)|reject("even")|list }}'), '[1, 3, 5] [1, 3]'));
  test('map with filter', () => assert.equal(r('{{ ["a","b"]|map("upper")|join }}'), 'AB'));
  test('groupby', () => assert.equal(r('{% for g in p|groupby("team") %}{{ g.grouper }}:{{ g.list|length }};{% endfor %}', { p: people }), 'x:2;y:1;'));
  test('batch pads with null; slice makes chunks of N (Jinjava)', () => assert.equal(r('{{ range(5)|batch(2) }} {{ range(5)|slice(2) }}'), '[[0, 1], [2, 3], [4, null]] [[0, 1], [2, 3], [4]]'));
  test('unique / sum', () => assert.equal(r('{{ [1,2,2,3]|unique }} {{ [1,2,3]|sum }} {{ [1.5, 2.5]|sum }}'), '[1, 2, 3] 6 4.0'));
  test('set operations', () => assert.equal(r('{{ [1,2]|union([2,3]) }} {{ [1,2]|intersect([2,3]) }} {{ [1,2]|difference([2,3]) }} {{ [1,2]|symmetric_difference([2,3]) }}'), '[1, 2, 3] [2] [1] [1, 3]'));
  test('dictsort', () => assert.equal(r('{% for k, v in {"b": 1, "a": 2}|dictsort %}{{ k }}{% endfor %}'), 'ab'));
  test('sort(reverse=true) keeps tied items in input order (#118)', () => {
    const rows = [{ id: 1, d: 'b' }, { id: 2, d: 'b' }, { id: 3, d: 'a' }, { id: 4, d: 'b' }];
    assert.equal(r('{% for x in rows|sort(true, false, "d") %}{{ x.id }}{% endfor %}', { rows }), '1243');
    assert.equal(r('{% for x in rows|sort(false, false, "d") %}{{ x.id }}{% endfor %}', { rows }), '3124');
  });
  test('dictsort has no reverse argument, as in Jinjava; by is case-insensitive', () => {
    const res = env.fromString('{% for k, v in {"b": 1, "a": 1, "c": 0}|dictsort(false, "VALUE", true) %}{{ k }}{% endfor %}').renderWithDetails({});
    assert.equal(res.output, 'cba');
    assert.match(res.warnings[0].message, /dictsort has no reverse argument/);
  });
  test('reverse', () => assert.equal(r('{{ "abc"|reverse }} {{ [1,2]|reverse }}'), 'cba [2, 1]'));
});

describe('data filters', () => {
  test('default', () => assert.equal(r('{{ x|default("d") }} {{ ""|default("d") }} {{ ""|default("d", true) }}'), 'd  d'));
  test('pprint', () => assert.equal(r('{{ "x"|pprint }} {{ 3|pprint }}'), '(String: x) (Long: 3)'));
  test('md5', () => assert.equal(r('{{ "hello"|md5 }}'), '5d41402abc4b2a76b9719d911017c592'));
  test('render', () => assert.equal(r('{{ "{{ 1 + 1 }}"|render }}'), '2'));
  test('unknown filter warns and renders nothing', () => {
    const res = env.fromString('[{{ "x"|nope }}]').renderWithDetails();
    assert.equal(res.output, '[]');
    assert.match(res.warnings[0].message, /Unknown filter/);
  });
});

describe('dates', () => {
  const ts = Date.UTC(2026, 11, 3, 17, 5, 9); // Thu 3 Dec 2026 17:05:09 UTC
  test('datetimeformat (strftime)', () => assert.equal(r('{{ t|datetimeformat("%Y-%m-%d %H:%M:%S %a %B") }}', { t: ts }), '2026-12-03 17:05:09 Thu December'));
  test('datetimeformat: a year past 9999 gets a "+", as Java\'s yyyy prints it', () => assert.equal(r('{{ t|datetimeformat("%Y-%m-%d") }}', { t: 8640000000000000 }), '+275760-09-13'));
  test('datetimeformat with timezone', () => assert.equal(r('{{ t|datetimeformat("%H:%M %z", "America/New_York") }}', { t: ts }), '12:05 -0500'));
  test('format_date styles', () => {
    assert.equal(r('{{ t|format_date }}', { t: ts }), 'Dec 3, 2026');
    assert.equal(r('{{ t|format_date("long") }}', { t: ts }), 'December 3, 2026');
    assert.equal(r('{{ t|format_date("yyyy/MM/dd EEEE") }}', { t: ts }), '2026/12/03 Thursday');
  });
  test('format_time', () => assert.equal(r('{{ t|format_time("h:mm a") }}', { t: ts }), '5:05 PM'));
  test('unixtimestamp and plus_time', () => assert.equal(r('{{ t|plus_time(1, "days")|unixtimestamp - t }}', { t: ts }), '86400000'));
  test('strtotime', () => assert.equal(r('{{ "2026-12-03 10:00 +0000"|strtotime("yyyy-MM-dd HH:mm Z")|unixtimestamp }}'), String(Date.UTC(2026, 11, 3, 10))));
  test('strtotime without a zone fails like HubSpot', () => {
    const res = env.fromString('[{{ "2026-12-03"|strtotime("yyyy-MM-dd")|unixtimestamp }}]').renderWithDetails();
    assert.equal(res.output, '[]');
    assert.match(res.warnings[0].message, /no timezone/);
  });
  test('between_times', () => assert.equal(r('{{ a|between_times(b, "days") }}', { a: ts, b: ts + 3 * 86400000 }), '3'));
});

describe('locale', () => {
  const de = new Environment({ locale: 'de-DE', currency: 'EUR' });
  const d = (src: string, vars: Record<string, unknown> = {}) => de.renderString(src, vars);
  test('int and float parse with the locale, like Java NumberFormat', () => {
    assert.equal(r('{{ "1,234.5"|float }} {{ "3.9"|int }} {{ "1.5x"|float(7) }}'), '1234.5 3 7.0');
    assert.equal(d('{{ "1.5"|float }} {{ "1,5"|float }} {{ "1.234,5"|float }} {{ "3.9"|int }}'), '15.0 1.5 1234.5 39');
  });
  test('numbers, currency and dates default to the locale', () => {
    assert.equal(d('{{ 1234.5|format_number }}|{{ 1234.5|format_number("en-US") }}|{{ 1234.5|format_currency_value }}'), '1.234,5|1,234.5|1.234,50\u00a0€');
    assert.equal(d('{{ t|format_date("long") }}|{{ t|datetimeformat("%B") }}|{{ t|format_date("long", "UTC", "en-US") }}', { t: 1796317509000 }), '3. Dezember 2026|Dezember|December 3, 2026');
  });
  test('with no time zone given, "z" prints Z (ZoneOffset.UTC)', () => {
    assert.equal(r('{{ t|format_datetime("HH:mm z") }}|{{ t|format_datetime("HH:mm z", "UTC") }}', { t: 1796317509000 }), '17:05 Z|17:05 UTC');
  });
});

describe('escaping as HubSpot does it', () => {
  test('escapejs escapes HTML-significant characters and non-ASCII', () => {
    assert.equal(r(`{{ "<a href='x'>&é" |escapejs }}`), '\\u003Ca href=\\u0027x\\u0027\\u003E\\u0026\\u00E9');
    assert.equal(r('{{ "😀"|escapejs }}'), '\\uD83D\\uDE00');
  });
  test('escapejson escapes slashes and non-ASCII only', () => assert.equal(r(`{{ "<a>/é'"|escapejson }}`), "<a>\\/\\u00E9'"));
  test('truncatehtml puts top-level blocks on their own lines', () => {
    assert.equal(r('{{ "<p>Hello</p><p>World again</p>"|truncatehtml(8) }}'), '<p>Hello</p>\n<p>...</p>');
  });
});

describe('date attributes', () => {
  test('parts and strftime, in UTC; weekday() doesn\'t exist (date_attributes)', async () => {
    const { createHublEnvironment } = await import('../src/index.ts');
    const env = createHublEnvironment();
    const tpl = '{% set d = "2026-03-05T10:20:30Z"|strtotime("yyyy-MM-dd\'T\'HH:mm:ssX") %}{{ d.year }}|{{ d.month }}|{{ d.monthValue }}|{{ d.day }}|{{ d.hour }}|{{ d.minute }}|{{ d.second }}|{{ d.microsecond }}|{{ d.strftime("%Y/%m/%d %H") }}|{{ d.weekday() }}';
    assert.equal(env.fromString(tpl).render({}), '2026|3|3|5|10|20|30|0|2026/03/05 10|');
  });
  test('microsecond is the milliseconds, as in Jinjava (date_attributes_ms); an invalid date has no parts', async () => {
    const { createHublEnvironment } = await import('../src/index.ts');
    const env = createHublEnvironment();
    assert.equal(env.fromString('{% set d = "2026-03-05T10:20:30.123Z"|strtotime("yyyy-MM-dd\'T\'HH:mm:ss.SSSX") %}{{ d.microsecond }}').render({}), '123');
    assert.equal(env.fromString('[{{ d.year }}]').render({ d: new Date(NaN) }), '[]');
  });
});

test('round: none gives nothing; a value that is not a number fails the expression', () => {
  const env2 = new Environment();
  const out = env2.fromString("[{{ none|round(2) }}|{{ true|round }}|{{ 'abc'|round(2) }}|{{ ' 3 '|round }}|{{ x|round }}|{{ '12.345'|round(2) }}]").renderWithDetails({ x: Infinity });
  assert.equal(out.output, '[|||||12.35]');
  assert.equal(out.warnings.length, 4);
});
