import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Environment, MemoryLoader, TemplateSyntaxError } from '../src/index.ts';

const env = new Environment();
const r = (src: string, vars: Record<string, unknown> = {}) => env.renderString(src, vars);

describe('output and literals', () => {
  test('text passes through', () => assert.equal(r('hello'), 'hello'));
  test('variables', () => assert.equal(r('Hi {{ name }}!', { name: 'Ada' }), 'Hi Ada!'));
  test('undefined renders empty', () => assert.equal(r('[{{ nope }}][{{ nope.deeper.still }}]'), '[][]'));
  test('booleans render lowercase like Jinjava', () => assert.equal(r('{{ true }} {{ 1 == 2 }}'), 'true false'));
  test('none renders empty', () => assert.equal(r('[{{ none }}]'), '[]'));
  test('lists and dicts render Java-style, as in Jinjava', () => {
    assert.equal(r("{{ [1, 'a', true, none] }}"), '[1, a, true, null]');
    assert.equal(r("{{ {'a': 1, 'b': [2]} }}"), '{a=1, b=[2]}');
  });
  test('floats keep their type', () => assert.equal(r('{{ 1.0 }} {{ 4 / 2 }} {{ 2 * 2 }} {{ 2 * 1.5 }} {{ [1.0] }}'), '1.0 2.0 4 3.0 [1.0]'));
  test('leading minus in output is dropped (Jinjava quirk) with a warning', () => {
    const res = env.fromString('{{ -7 }}|{{ (0 - 7) }}').renderWithDetails();
    assert.equal(res.output, '7|-7');
    assert.match(res.warnings[0].message, /leading "-"/);
  });
  test('bare identifier dict keys are strings', () => assert.equal(r('{% set d = {name: "x"} %}{{ d.name }}'), 'x'));
  test('string escapes', () => assert.equal(r('{{ "a\\"b" }}'), 'a"b'));
  test('comments vanish', () => assert.equal(r('a{# hidden #}b'), 'ab'));
  test('raw', () => assert.equal(r('{% raw %}{{ x }}{% endraw %}'), '{{ x }}'));
});

describe('whitespace control', () => {
  test('dash trims', () => assert.equal(r('a  {%- if true -%}  b  {%- endif -%}  c'), 'abc'));
  test('output trims', () => assert.equal(r('a {{- "b" -}} c'), 'abc'));
  test('trimBlocks/lstripBlocks', () => {
    const e = new Environment({ trimBlocks: true, lstripBlocks: true });
    assert.equal(e.renderString('<ul>\n  {% for x in [1,2] %}\n  <li>{{ x }}</li>\n  {% endfor %}\n</ul>'), '<ul>\n  <li>1</li>\n  <li>2</li>\n</ul>');
  });
});

describe('expressions', () => {
  test('arithmetic', () => assert.equal(r('{{ 1 + 2 * 3 }} {{ 7 // 2 }} {{ 7 % 3 }} {{ 2 ** 3 }} {{ 7 / 2 }}'), '7 3 1 8 3.5'));
  test('floor division and Java remainder', () => assert.equal(r('{{ x // 2 }} {{ x % 3 }}', { x: -7 }), '-4 -1'));
  test('concat', () => assert.equal(r('{{ "a" ~ 1 ~ none }}'), 'a1'));
  test('string plus concatenates, even with numbers', () => assert.equal(r('{{ "a" + "b" }} {{ "1" + 1 }}'), 'ab 11'));
  test('list plus', () => assert.equal(r('{{ [1] + [2] }}'), '[1, 2]'));
  test('comparisons', () => assert.equal(r('{{ 1 < 2 }} {{ 1 == "1" }} {{ "b" > "a" }}'), 'true true true'));
  test('chained comparisons are an error, as on HubSpot', () => {
    const res = env.fromString('[{{ 1 < 2 < 3 }}]').renderWithDetails();
    assert.equal(res.output, '[]');
    assert.match(res.warnings[0].message, /Chained comparisons/);
  });
  test('a test straight after a filter is a syntax error, as on HubSpot (#120)', () => {
    const res = env.fromString('{% set u = "https://x" %}[{% if u|lower is string_startingwith "https" %}y{% else %}n{% endif %}][{{ u|lower is string }}][{{ (u|lower) is string }}][{{ u is string }}]').renderWithDetails();
    assert.equal(res.output, '[n][][true][true]');
    assert.equal(res.warnings.length, 2);
    assert.match(res.warnings[0].message, /A test can't follow a filter/);
  });
  test('a bad macro default is empty and the other defaults still work, as in Jinjava', () => {
    const res = env.fromString('A{% macro m(a="x"|lower is string, b=[1, 2]|length) %}[{{ a }}][{{ b }}]{% endmacro %}{{ m() }}B{% macro n(a=1 < 2 < 3) %}[{{ a }}]{% endmacro %}{{ n() }}C').renderWithDetails();
    assert.equal(res.output, 'A[][2]B[]C');
    assert.equal(res.warnings.length, 2);
  });
  // Jinjava reads cycle values as text or variable names, never expressions
  // (cycle_values_* and cycle_unbalanced* oracle cases, on Jinjava and a portal).
  test('cycle values are text or variable names', () => {
    assert.equal(r('{% for i in [1,2,3] %}[{% cycle 1<2<3,"b" %}]{% endfor %}'), '[1<2<3][b][1<2<3]');
    assert.equal(r("{% set x = 'X' %}{% set d = {'k': 'K'} %}{% for i in range(5) %}[{% cycle x,d.k,d.nope,nope,'q\\'s' %}]{% endfor %}"), "[X][K][d.nope][nope][q's]");
    assert.equal(r("{% set l = ['a','b'] %}{% for i in range(3) %}[{% cycle l %}]{% endfor %}[{% cycle 'solo' %}][{% cycle ,'a', %}]"), '[a][b][a][solo][a]');
    assert.equal(r("{% cycle x,'b',3 as c %}{{ c }}|{{ c[2] is string }}", { x: 'X' }), '[X, b, 3]|true');
  });
  test('cycle: quotes inside, list indexes, and autoescape', () => {
    assert.equal(r(`{% for i in [1,2,3] %}[{% cycle 'a'b'c',"q\\"r",'d\\'' %}]{% endfor %}`), `['a'b'c'][q"r][d']`);
    assert.equal(r("{% set l = ['a','b'] %}{% for i in [1,2,3] %}[{% cycle l.0,l.1,l.5 %}]{% endfor %}"), '[a][b][l.5]');
    // A tag's output: autoescape leaves it alone.
    assert.equal(r("{% autoescape %}{% for i in [1,2] %}[{% cycle s,'<b>' %}]{% endfor %}{% endautoescape %}", { s: '<i>' }), '[<i>][<b>]');
  });
  test('a cycle value with unbalanced quotes blanks the page, but only when it runs', () => {
    const fatal = env.fromString('A{% for i in [1,2] %}{% cycle "x"|lower,"b" %}{% endfor %}B').renderWithDetails();
    assert.equal(fatal.output, '');
    assert.match(fatal.warnings[0].message, /unbalanced quotes.*renders nothing at all/);
    assert.equal(r('A{% if false %}{% cycle "x"|lower,"b" %}{% endif %}B'), 'AB');
    // Inside a macro, only that call renders nothing.
    assert.equal(r('A{% macro m() %}{% cycle "x"|y,"b" %}{% endmacro %}[{{ m() }}]B'), 'A[]B');
    // A list of anything but strings fails too (none prints "null").
    assert.equal(r('A{% set m = [1, 2] %}{% for i in [1,2] %}{% cycle m %}{% endfor %}B'), '');
    assert.equal(r("{% set m = ['a', none] %}{% for i in [1,2] %}[{% cycle m %}]{% endfor %}"), '[a][null]');
    // One value that names something other than a list fails too.
    assert.equal(r("A{% set s = 'abc' %}{% for i in [1,2] %}{% cycle s %}{% endfor %}B"), '');
  });
  test('not binds tighter than == (JUEL)', () => assert.equal(r('{{ not "a" == "b" }} {{ not 1 in [2] }} {{ not [1]|length }}'), 'false false false'));
  test('in / not in', () => assert.equal(r('{{ 2 in [1,2] }} {{ "z" not in "abc" }} {{ "k" in {"k": 1} }}'), 'true true true'));
  test('or returns an operand, and returns a boolean', () => assert.equal(r('{{ none or "fallback" }} {{ "x" and "y" }}'), 'fallback true'));
  test('JUEL operators', () => assert.equal(r('{{ !false }} {{ true && false }} {{ false || true }} {{ 1 eq 1 }}'), 'true false true true'));
  test('inline if', () => assert.equal(r('{{ "y" if x else "n" }}|{{ "y" if x }}|', { x: false }), 'n||'));
  test('ternary', () => assert.equal(r('{{ x ? "y" : "n" }}', { x: 1 }), 'y'));
  test('subscripts and slices', () => {
    assert.equal(r('{{ l[0] }} {{ l[-1] }} {{ l[1:] }} {{ l[:2] }} {{ "hello"[1:3] }}', { l: [1, 2, 3] }), '1 3 [2, 3] [1, 2] el');
    assert.equal(r('[{{ l[::-1] }}]', { l: [1] }), '[]');
  });
  test('subscript with string key', () => assert.equal(r('{{ d["a-b"] }}', { d: { 'a-b': 1 } }), '1'));
  test('unary minus with filter', () => assert.equal(r('{{ -3|abs }}'), '3'));
});

describe('tags', () => {
  test('if / elif / else', () => {
    const t = '{% if n > 1 %}big{% elif n == 1 %}one{% else %}none{% endif %}';
    assert.equal(r(t, { n: 5 }), 'big');
    assert.equal(r(t, { n: 1 }), 'one');
    assert.equal(r(t, { n: 0 }), 'none');
  });
  test('unless', () => assert.equal(r('{% unless x %}no{% endunless %}'), 'no'));
  test('for with loop vars', () => {
    assert.equal(r('{% for x in l %}{{ loop.index }}{{ x }}{% if not loop.last %},{% endif %}{% endfor %}', { l: ['a', 'b'] }), '1a,2b');
  });
  test('for has no else: the else tag is ignored inside the body', () => {
    assert.equal(r('{% for x in [] %}x{% else %}E{% endfor %}'), '');
    assert.equal(r('{% for x in [1] %}x{% else %}E{% endfor %}'), 'xE');
  });
  test('for over dict items and unpacking', () => {
    assert.equal(r('{% for k, v in d.items() %}{{ k }}={{ v }};{% endfor %}', { d: { a: 1, b: 2 } }), 'a=1;b=2;');
    assert.equal(r('{% for e in d.items() %}{{ e.key }}:{{ e.value }}|{{ e }};{% endfor %}', { d: { a: 1 } }), 'a:1|a=1;');
    assert.equal(r('{% for a, b in [[1, 2], [3, 4]] %}{{ a }}{{ b }};{% endfor %}'), '12;34;');
  });
  test('for over a dict iterates values; over a string, once', () => {
    assert.equal(r('{% for v in d %}{{ v }};{% endfor %}', { d: { a: 1, b: 2 } }), '1;2;');
    assert.equal(r('{% for c in "ab" %}[{{ c }}]{% endfor %}'), '[ab]');
  });
  test('for ... if is not a filter on HubSpot (it is an inline if)', () => assert.equal(r('{% for x in range(6) if x is even %}{{ x }}{% endfor %}'), ''));
  test('loop.cycle', () => assert.equal(r('{% for x in range(3) %}{{ loop.cycle("a","b") }}{% endfor %}'), 'aba'));
  test('cycle tag', () => assert.equal(r("{% for x in range(3) %}{% cycle 'odd','even' %}{% endfor %}"), 'oddevenodd'));
  test('set in loop does not leak', () => assert.equal(r('{% set c = 0 %}{% for x in [1,2] %}{% set c = c + x %}{% endfor %}{{ c }}'), '0'));
  test('do with append works across loop', () => assert.equal(r('{% set l = [] %}{% for x in [1,2] %}{% do l.append(x) %}{% endfor %}{{ l }}'), '[1, 2]'));
  test('dict update', () => assert.equal(r('{% set d = {} %}{% do d.update({"a": 1}) %}{{ d.a }}'), '1'));
  test('multi-set needs a matching tuple', () => {
    assert.equal(r('{% set a, b = 1, 2 %}{{ a }}{{ b }}'), '12');
    assert.equal(r('{% set a, b = [1, 2] %}{{ a }}{{ b }}'), '');
  });
  test('block set with filter', () => assert.equal(r('{% set x | upper %}hi{% endset %}{{ x }}'), 'HI'));
  test('filter and with blocks are not HubL: tags ignored, body rendered', () => {
    const res = env.fromString('{% filter upper %}abc{% endfilter %}{% with a = 1 %}[{{ a }}]{% endwith %}').renderWithDetails();
    assert.equal(res.output, 'abc[]');
    assert.equal(res.warnings.length, 4);
  });
  test('none is not defined, as in Jinjava', () => {
    assert.equal(r('{% set x = none %}[{{ x is defined }}][{{ d.k is defined }}][{{ d.k is undefined }}][{{ d.k is none }}]', { d: { k: null } }), '[false][false][true][true]');
  });
  test('ifchanged watches a variable', () => assert.equal(r('{% for x in [1,1,2] %}{% ifchanged x %}{{ x }}{% endifchanged %}{% endfor %}'), '12'));
  test('errors HubSpot treats as page-fatal render nothing at all, with a warning', () => {
    for (const src of ['before{% set a, b = [1, 2] %}after', 'before{% for x in [1] %}{% ifchanged %}{{ x }}{% endifchanged %}{% endfor %}after']) {
      const res = env.fromString(src).renderWithDetails();
      assert.equal(res.output, '');
      assert.equal(res.warnings.length, 1);
      assert.match(res.warnings[0].message, /renders nothing at all/);
    }
    assert.equal(r('{% set a, b = 1, 2 %}{{ a }}{{ b }}'), '12');
    const inc = new Environment({ loader: new MemoryLoader({ 'bad.html': '{% set a, b = [1] %}' }) });
    assert.equal(inc.fromString('x{% include "bad.html" %}y').render(), '');
  });
  test('macro with defaults, kwargs and varargs', () => {
    assert.equal(r('{% macro m(a, b="B") %}{{ a }}{{ b }}{{ varargs }}{% endmacro %}{{ m(1) }} {{ m(1, b=2) }} {{ m(1, 2, 3) }}'), '1B[] 12[] 12[3]');
  });
  test('call block', () => {
    assert.equal(r('{% macro wrap(t) %}<{{ t }}>{{ caller() }}</{{ t }}>{% endmacro %}{% call wrap("b") %}hi{% endcall %}'), '<b>hi</b>');
  });
  test('call block with caller args is not HubL', () => {
    assert.equal(r('{% macro each(l) %}{% for x in l %}{{ caller(x) }}{% endfor %}{% endmacro %}{% call(i) each([1,2]) %}[{{ i }}]{% endcall %}'), '');
  });
  test('recursive macro', () => {
    assert.equal(r('{% macro f(n) %}{{ n }}{% if n > 0 %}{{ f(n - 1) }}{% endif %}{% endmacro %}{{ f(3) }}'), '3210');
  });
  test('autoescape', () => assert.equal(r('{% autoescape %}{{ x }}{{ x|safe }}{% endautoescape %}', { x: '<b>' }), '&lt;b&gt;<b>'));
  test('unknown tag warns but renders the rest', () => {
    const res = env.fromString('a{% frobnicate 1 %}b').renderWithDetails();
    assert.equal(res.output, 'ab');
    assert.match(res.warnings[0].message, /Unknown tag "frobnicate"/);
  });
  test('syntax errors are thrown with a line number', () => {
    assert.throws(() => r('\n\n{% if %}'), (e: unknown) => e instanceof TemplateSyntaxError && e.line === 3);
    assert.throws(() => r('{% for x in y %}'), /Unclosed "for"/);
  });
});

// Jinjava runs a macro in a child of the scope it's called from. A macro from
// another file also brings that file's top-level variables (checked with
// Jinjava 2.8.3; the same-file cases are macro_scope_* in oracle/cases.json).
describe('macro scope', () => {
  const loader = new MemoryLoader({
    'lib.html': "{% macro m() %}[{{ x }}|{{ module.heading }}|{{ d }}]{% endmacro %}{% set d = 'D' %}",
    'lib2.html': "{% set d = 'D2' %}{% macro h() %}<{{ d }}|{{ x }}>{% endmacro %}{% macro m() %}{% set x = 'inner' %}{{ h() }}|{{ d }}{% endmacro %}"
      + "{% macro w() %}({{ caller() }}){% endmacro %}{% set top = x %}{% macro t() %}{{ top }}{% endmacro %}",
    'inc.html': '{% macro im() %}[{{ x }}]{% endmacro %}',
  });
  const menv = new Environment({ loader });
  const mr = (src: string) => menv.fromString(src).render();

  test('an imported macro sees the caller\'s variables', () => {
    assert.equal(mr("{% set x = 5 %}{% set module = {'heading': 'H'} %}{% from 'lib.html' import m %}{{ m() }}"), '[5|H|D]');
    assert.equal(mr("{% set x = 5 %}{% import 'lib.html' as L %}{{ L.m() }}"), '[5||D]');
  });
  test('a loop variable at the call wins', () => {
    assert.equal(mr("{% from 'lib.html' import m %}{% set x = 6 %}{% for x in [7] %}{{ m() }}{% endfor %}"), '[7||D]');
  });
  test('the macro file\'s own variables win over the caller\'s, and don\'t leak', () => {
    assert.equal(mr("{% set d = 'C' %}{% from 'lib.html' import m %}{{ m() }}{{ d }}"), '[||D]C');
  });
  test('macros from the same file call each other in the calling macro\'s scope', () => {
    assert.equal(mr("{% set x = 1 %}{% from 'lib2.html' import m %}{{ m() }}[{{ x }}]"), '<D2|inner>|D2[1]');
  });
  test('a call block body sees the page\'s variables', () => {
    assert.equal(mr("{% set x = 1 %}{% from 'lib2.html' import w %}{% set y = 'Y' %}{% call w() %}{{ y }}{{ x }}{% endcall %}"), '(Y1)');
  });
  test('an imported file\'s top-level code reads the importer\'s variables', () => {
    assert.equal(mr("{% set x = 9 %}{% from 'lib2.html' import t %}{{ t() }}"), '9');
  });
  // Jinjava's ImportTag.integrateChild: with no "as", the file's macros and
  // variables go into the importer's context, and its output is dropped (#93).
  test('a bare import puts the file\'s macros and variables in the current scope', () => {
    assert.equal(mr("{% set x = 5 %}{% import 'lib.html' %}{{ m() }}{{ d }}"), '[5||D]D');
    assert.equal(mr("{% set d = 'C' %}{% import 'lib.html' %}{{ d }}"), 'D');
    assert.equal(mr("{% import 'lib2.html' with context %}{{ h() }}"), '<D2|>');
    // Inside a loop, the values last until the loop ends, as a set there would.
    assert.equal(mr("{% set d = 'C' %}{% for i in [1] %}{% import 'lib.html' %}{{ d }}{% endfor %}{{ d }}"), 'DC');
    const env = new Environment({ loader: new MemoryLoader({
      'vars.css': "body { color: red; }\n{% set brand = '#336699' %}",
      'main.css': "{% import './vars.css' %}\na { color: {{ brand }}; }",
    }) });
    const res = env.getTemplate('main.css').renderWithDetails();
    assert.equal(res.output, '\na { color: #336699; }');
    assert.deepEqual(res.warnings, []);
  });
  test('a bare import of a missing file warns and renders the rest', () => {
    const res = menv.fromString("a{% import 'nope.html' %}b").renderWithDetails();
    assert.equal(res.output, 'ab');
    assert.match(res.warnings[0].message, /Template not found: "nope\.html"/);
  });
  test('a macro from an include follows the call site', () => {
    assert.equal(mr("{% set x = 3 %}{% include 'inc.html' %}{{ im() }}{% for x in [4] %}{{ im() }}{% endfor %}"), '[3][4]');
  });
  test('a parameter given no value lets the caller\'s variable show through', () => {
    assert.equal(mr("{% set a = 'out' %}{% macro m(a) %}[{{ a }}]{% endmacro %}{{ m('in') }}{{ m() }}"), '[in][out]');
  });
});

describe('tests', () => {
  test('defined / none / number', () => assert.equal(r('{{ x is defined }} {{ y is not defined }} {{ none is none }} {{ 3 is number }}', { x: 1 }), 'true true true true'));
  test('divisibleby without parens', () => assert.equal(r('{{ 9 is divisibleby 3 }}'), 'true'));
  test('string_containing', () => assert.equal(r('{{ "hello" is string_containing "ell" }}'), 'true'));
});

describe('templates', () => {
  const loader = new MemoryLoader({
    'base.html': '<title>{% block title %}Default{% endblock %}</title>{% block body %}{% endblock %}',
    'mid.html': '{% extends "base.html" %}{% block title %}Mid - {{ super() }}{% endblock %}',
    'page.html': '{% extends "./mid.html" %}{% set who = "page" %}{% block body %}Hi {{ who }}{% endblock %}',
    'partials/header.html': '<h1>{{ heading }}</h1>{% include "./sub.html" %}',
    'partials/sub.html': '<sub>{{ heading|lower }}</sub>',
    'partials/bare.html': '{% include "sub.html" %}',
    'partials/setter.html': '{% set leaked = "yes" %}',
    'sub.html': 'root-sub',
    'macros.html': '{% macro btn(label) %}<button>{{ label }}</button>{% endmacro %}{% set version = 2 %}',
    'uses.html': '{% import "macros.html" as m %}{% from "macros.html" import btn as b, version %}{{ m.btn("A") }}{{ b("B") }}v{{ version }}',
  });
  const tenv = new Environment({ loader });

  test('three-level inheritance with super()', () => {
    assert.equal(tenv.getTemplate('page.html').render(), '<title>Mid - Default</title>Hi page');
  });
  test('include with relative paths', () => {
    assert.equal(tenv.fromString('{% include "partials/header.html" %}').render({ heading: 'HELLO' }), '<h1>HELLO</h1><sub>hello</sub>');
  });
  test('import and from-import', () => {
    assert.equal(tenv.getTemplate('uses.html').render(), '<button>A</button><button>B</button>v2');
  });
  test('missing include leaves a comment and warns, as on HubSpot', () => {
    const res = tenv.fromString('a{% include "nope.html" %}b').renderWithDetails();
    assert.equal(res.output, "a<!-- Missing Template at Path: 'nope.html' -->b");
    assert.equal(res.warnings.length, 1);
    const rel = tenv.fromString('{% include "./x/nope.html" %}', 'dir/page.html').render();
    assert.equal(rel, "<!-- Missing Template at Path: 'dir/x/nope.html' -->");
    assert.equal(tenv.fromString('a{% include "nope.html" ignore missing %}b').render(), 'ab');
  });
  test('bare include paths start at the root, not next to the template', () => {
    assert.equal(tenv.fromString('{% include "partials/bare.html" %}').render(), 'root-sub');
    assert.equal(tenv.fromString('{% include "/partials/sub.html" %}').render({ heading: 'X' }), '<sub>x</sub>');
  });
  test('set inside an include is visible to the caller', () => {
    assert.equal(tenv.fromString('{% include "partials/setter.html" %}[{{ leaked }}]').render(), '[yes]');
    assert.equal(tenv.fromString('{% include "partials/setter.html" without context %}[{{ leaked }}]').render(), '[]');
  });
});
