// SPDX-License-Identifier: GPL-3.0-or-later
//
// Behavior found by checking HubSpot's HubL documentation against a real
// portal (the dv_* cases in oracle/cases.json and oracle/hubspot-cases.json).
// Where the documentation and HubSpot disagree, these follow HubSpot.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Environment, createHublEnvironment } from '../src/index.ts';

const env = new Environment();
const r = (tpl: string, ctx: Record<string, unknown> = {}) => env.fromString(tpl).renderWithDetails(ctx);
const out = (tpl: string, ctx: Record<string, unknown> = {}) => r(tpl, ctx).output;

describe('loops', () => {
  test('break and continue', () => {
    assert.equal(out('{% for x in [1,2,3,4] %}{% if x == 2 %}{% continue %}{% endif %}{% if x == 4 %}{% break %}{% endif %}{{ x }}{% endfor %}'), '13');
  });
  test('they skip the rest of the loop body, but the tag around them finishes', () => {
    assert.equal(out('{% for x in [1,2] %}{% if x == 1 %}{% continue %}after{% endif %}[{{ x }}]{% endfor %}'), 'after[2]');
  });
  test('break leaves the innermost loop only', () => {
    assert.equal(out('{% for x in [1,2] %}{% for y in [1,2] %}{% if y == 2 %}{% break %}{% endif %}{{ x }}{{ y }}{% endfor %}{% endfor %}'), '1121');
  });
  test('break outside a loop blanks the page, as on HubSpot', () => {
    const res = r('a{% break %}b');
    assert.equal(res.output, '');
  });
  test('the loop check happens when break renders: in a macro called from a loop, or never reached', () => {
    assert.equal(out('A{% macro m() %}{% break %}{% endmacro %}{% for i in [1,2,3] %}{{ i }}{{ m() }}{% endfor %}B'), 'A1B');
    assert.equal(out('a{% if false %}{% break %}{% continue %}{% endif %}b'), 'ab');
  });
  test('|render inside a loop can break it; without a loop, a macro call or |render fails on its own', () => {
    assert.equal(out("A{% for i in [1,2,3] %}{{ i }}{{ '{% break %}'|render }}{% endfor %}B"), 'A1B');
    assert.equal(out('A{% macro m() %}{% break %}{% endmacro %}{{ m() }}B{% if m() %}Y{% else %}N{% endif %}'), 'ABN');
    assert.equal(out('A{% macro w() %}[{{ caller() }}]{% endmacro %}{% call w() %}{% break %}{% endcall %}B'), 'A[]B');
    assert.equal(out("A{{ '{% break %}'|render }}B"), 'AB');
    assert.equal(out('A{% macro w() %}{% break %}{% endmacro %}{% call w() %}x{% endcall %}B'), 'AB');
    assert.equal(out('A{% set s %}{% break %}{% endset %}B'), '');
  });
  test('for ... else: the else is part of the body, not an empty-list branch', () => {
    assert.equal(out('{% for x in [] %}x{% else %}empty{% endfor %}|{% for x in [1] %}x{% else %}E{% endfor %}'), '|xE');
  });
});

describe('namespace', () => {
  test('set ns.attr changes a namespace', () => {
    assert.equal(out('{% set ns = namespace(n=0) %}{% for x in [1,2] %}{% set ns.n = ns.n + x %}{% endfor %}{{ ns.n }}'), '3');
  });
  test('set d.attr on a plain dict changes nothing, with a warning', () => {
    const res = r("{% set d = {'a': 1} %}{% set d.a = 2 %}{{ d.a }}");
    assert.equal(res.output, '1');
    assert.match(res.warnings[0].message, /only works when "d" is a namespace/);
  });
});

describe('tests', () => {
  test('an unknown test in an if makes the test false: the else renders', () => {
    assert.equal(out('a{% if 1 is lte 2 %}Y{% else %}N{% endif %}b'), 'aNb');
  });
  test('divisibleby looks at the value before the argument', () => {
    assert.equal(out("{{ 'a' is divisibleby }}|{{ 3.5 is divisibleby }}|{{ 6 is divisibleby 3 }}|{{ 6.0 is divisibleby 3 }}"), 'false|false|true|true');
  });
  test('a comparison test with nothing to compare with fails the expression', () => {
    const res = r("[{{ [1,2,3]|reject('equalto', value=2)|list }}]");
    assert.equal(res.output, '[]');
    assert.match(res.warnings[0].message, /needs a value to compare with/);
  });
  test('true and false are tests', () => assert.equal(out("{{ true is true }} {{ 1 is true }} {{ false is false }} {{ 'false' is false }}"), 'true false true false'));
  test('an unknown test renders nothing, with a warning', () => {
    const res = r('[{{ 1 is lte 2 }}][{{ 1 is le 2 }}]');
    assert.equal(res.output, '[][true]');
    assert.match(res.warnings[0].message, /Unknown test "lte"/);
  });
});

describe('filters', () => {
  test('keyword names are ignored by the older filters: values go in by position', () => {
    assert.equal(out("{{ 'The quick brown fox'|truncate(number_of_characters=12) }}|{{ 'The quick brown fox'|truncate(12, breakword=true) }}"), 'The quick ...|The quick br...');
    assert.equal(out("{{ 2.5|round(0, rounding_method='floor') }} {{ 2.5|round(0, method='floor') }}"), '2 2');
    assert.equal(out("[{{ [{'n':2},{'n':1}]|sort(attribute='n')|map(attribute='n')|join(',') }}][{{ [{'n':2},{'n':1}]|join(attribute='n') }}]"), '[2,1][{n=2}n{n=1}]');
  });
  test("truncate's second argument is killwords, read as Java reads a boolean", () => {
    assert.equal(out("{{ 'hello world'|truncate(5, '~') }}|{{ 'hello world'|truncate(5, 'yes') }}|{{ 'hello world'|truncate(5, false, '~') }}"), 'h...|hello...|h~');
  });
  test('default takes default_value and truthy, and no other names', () => {
    const res = r("[{{ ''|default('x', true) }}][{{ ''|default('x', truthy=true) }}][{{ ''|default('x', boolean=true) }}]");
    assert.equal(res.output, '[x][x][]');
    assert.match(res.warnings[0].message, /no argument named "boolean"/);
  });
  test('map reads an attribute when the name is not a filter', () => {
    assert.equal(out("{{ ['a','b']|map('upper')|join(',') }}|{{ [{'t':'x'}]|map('t')|join(',') }}"), 'A,B|x');
  });
  test('list wraps a dict or a number', () => assert.equal(out("{{ {'a': 1}|list }} {{ 5|list }} {{ 'ab'|list }}"), '[{a=1}] [5] [a, b]'));
  test('escape_js is not escapejs', () => {
    assert.equal(out('{{ s|escape_js }}', { s: 'a\'b"c\\d/e<f>g&h\ni-é \u0001' }), 'a\\x27b\\x22c\\\\d\\/e<f>g\\x26h\\ni\\-é\\u2028\\x01');
    assert.equal(out('{{ s|escapejs }}', { s: "It's" }), 'It\\u0027s');
  });
  test('regex_replace uses RE2 syntax', () => {
    assert.equal(out("{{ 'ab'|regex_replace('(?P<n>a)', '[${n}]') }} {{ 'ab'|regex_replace('(?<n>a)', '[${n}]') }} {{ 'Ab'|regex_replace('\\\\p{Lu}', 'x') }} {{ 'Ab'|regex_replace('\\\\pL', 'x') }}"), '[a]b [a]b xb xx');
    const res = r("[{{ 'aa'|regex_replace('(a)\\\\1', 'x') }}][{{ 'ab'|regex_replace('a(?=b)', 'x') }}][{{ 'aa'|regex_replace('a++', 'x') }}][{{ 'ab'|regex_replace('b\\\\Z', 'x') }}][{{ 'ab'|regex_replace('(?>a)', 'x') }}]");
    assert.equal(res.output, '[][][][][]');
    assert.equal(res.warnings.length, 5);
    assert.match(res.warnings[0].message, /RE2 syntax has no backreferences/);
    // Escaped punctuation still works once \p turns on JavaScript's unicode mode; POSIX classes are translated.
    assert.equal(out("{{ 'ab-c'|regex_replace('\\\\pL\\\\-', 'X') }}|{{ 'a-bé'|regex_replace('\\\\Qa-b\\\\E\\\\pL', 'X') }}"), 'aXc|X');
    assert.equal(out("{{ 'abc1'|regex_replace('[[:alpha:]]','X') }}|{{ 'a b-c'|regex_replace('[[:punct:][:space:]]','_') }}"), 'XXX1|a_b_c');
    // Octal escapes are RE2 syntax, not backreferences.
    assert.equal(out("{{ 'a'|regex_replace('\\\\141', 'x') }}"), 'x');
  });
  test('plus_time takes halfdays, not half_days', () => {
    const res = r("[{{ 0|plus_time(1, 'halfdays')|unixtimestamp }}][{{ 0|plus_time(1, 'half_days')|unixtimestamp }}]");
    assert.equal(res.output, '[43200000][]');
  });
});

describe('strtodate and strtotime', () => {
  test('strtodate parses a date alone, at midnight UTC, as a function or a filter', () => {
    assert.equal(out("{{ strtodate('2025-12-01', 'yyyy-MM-dd') }}|{{ strtodate('2025-12-01 10:30', 'yyyy-MM-dd HH:mm') }}|{{ '2025-12-01'|strtodate('yyyy-MM-dd')|unixtimestamp }}"),
      `2025-12-01 00:00:00|2025-12-01 00:00:00|${Date.UTC(2025, 11, 1)}`);
  });
  test('%- drops one letter from the pattern, as Jinjava does', () => {
    assert.equal(out("{{ 'Mar 05 2024'|strtodate('%-B %d %Y') }}|{{ '5/3/2024'|strtodate('%-d/%-m/%Y') }}"), '2024-03-05 00:00:00|2024-03-05 00:00:00');
  });
  test('strftime formats work too', () => {
    assert.equal(out("{{ strtodate('01/12/2025', '%d/%m/%Y') }}|{{ strtotime('2025-12-01T10:30Z', '%Y-%m-%dT%H:%M%z')|unixtimestamp }}"), `2025-12-01 00:00:00|${Date.UTC(2025, 11, 1, 10, 30)}`);
  });
  test('a date that does not match renders nothing, with a warning', () => {
    const res = r("before[{{ strtodate('nope', 'yyyy-MM-dd') }}]after");
    assert.equal(res.output, 'before[]after');
    assert.match(res.warnings[0].message, /could not match "nope"/);
  });
  test('the strtotime function still needs a time of day and a zone', () => {
    const res = r("[{{ strtotime('2025-12-01', 'yyyy-MM-dd') }}]");
    assert.equal(res.output, '[]');
    assert.match(res.warnings[0].message, /use strtodate/);
  });
});

describe('today and cycle', () => {
  test("today() is midnight UTC, whatever the portal's zone; a zone argument changes that", () => {
    const now = new Date();
    assert.equal(out('{{ today()|unixtimestamp }}'), String(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())));
    assert.equal(out("{{ (today()|unixtimestamp) % 86400000 }}|{{ today()|format_datetime('HH:mm') }}"), '0|00:00');
    assert.equal(out("{{ today('America/New_York')|format_datetime('HH:mm', 'America/New_York') }}"), '00:00');
    const bad = r("[{{ today('Mars/Base') }}]");
    assert.equal(bad.output, '[]');
    assert.match(bad.warnings[0].message, /invalid timezone/);
  });
  test('cycle values must not have spaces between them: a space blanks the page', () => {
    assert.equal(out("{% for x in range(3) %}{% cycle 'o','e' %}{% endfor %}"), 'oeo');
    // `as c` stores the whole list and prints nothing, as in Jinjava.
    assert.equal(out("{% for x in range(3) %}{% cycle 'o','e' as c %}{{ c }}{% endfor %}"), '[o, e][o, e][o, e]');
    assert.equal(out("before{% for x in range(3) %}{% cycle 'o', 'e' %}{% endfor %}"), '');
  });
});

describe('HubSpot tags', () => {
  test('flip renders nothing', () => {
    const res = createHublEnvironment().fromString('before{% flip %}<div>1</div>{% endflip %}after').renderWithDetails({});
    assert.equal(res.output, 'beforeafter');
    assert.match(res.warnings[0].message, /flip/);
  });
});
