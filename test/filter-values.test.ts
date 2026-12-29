// SPDX-License-Identifier: GPL-3.0-or-later
//
// How filters, tests and operators treat missing arguments and values of
// other types. Every expected value was recorded on Jinjava and a HubSpot
// portal: see the f_*, t_* and op_* cases in oracle/cases.json.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHublEnvironment, MemoryLoader } from '../src/index.ts';

const details = (expr: string) =>
  createHublEnvironment({ loader: new MemoryLoader({ t: `{{ ${expr} }}` }) }).getTemplate('t').renderWithDetails({});

/** Each row is an expression and what it prints. */
function table(name: string, rows: [string, string][]): void {
  test(name, () => { for (const [expr, want] of rows) assert.equal(details(expr).output, want, expr); });
}

/** Expressions that print nothing, each with a warning that says why. */
function fails(name: string, exprs: [string, RegExp][]): void {
  test(name, () => {
    for (const [expr, why] of exprs) {
      const { output, warnings } = details(expr);
      assert.equal(output, '', expr);
      assert.match(warnings.map((w) => (typeof w === 'string' ? w : w.message)).join('\n'), why, expr);
    }
  });
}

describe('exact decimals', () => {
  table('add', [['0.1|add(0.2)', '0.3'], ['2.5|add(1.5)', '4.0'], ["'2.50'|add(1)", '3.50'], ['7|add(2)', '9'], ['(1|add(2)) == 3', 'true'], ['5|add(none)', '5'], ['0.0000001|add(0)', '1.0E-7']]);
  table('multiply expands a float exactly, but reads its argument as text', [
    ['0.1|multiply(3)', '0.3000000000000000166533453693773481063544750213623046875'],
    ['7|multiply(0.1)', '0.7'], ["2.5|multiply('2.50')", '6.250'], ['(0.1|add(0.2))|multiply(3)', '0.9'], ["'1e5'|multiply(2)", '2E+5'], ["''|multiply(2)", '0'],
  ]);
  table('divide rounds half up to the decimals of the dividend', [['7|divide(2)', '4'], ['(0-7)|divide(2)', '-4'], ['0.5|divide(3)', '0.2'], ["'12.70'|divide(3)", '4.23'], ["7|divide('0.5')", '14']]);
  table('sum takes the start by position and the attribute by name', [['[1,2]|sum(10)', '13'], ["[{'k':2}]|sum('k')", '0'], ["[{'k':2},{'k':1.5}]|sum(attribute='k')", '3.5'], ['[1,2]|sum(start=5)', '3'], ["[1,true,'a']|sum", '1'], ["['1.10','2']|sum", '3.10']]);
  table('abs', [["'-3.50'|abs", '3.50'], ['(0-3.5)|abs', '3.5'], ['none|abs', '']]);
  table('float has 32 bits', [["'3.14159265358'|float", '3.1415927'], ["'3.14'|float * 2", '6.28000020980835'], ['0.1|float == 0.1', 'false'], ['16777217|float', '1.6777216E7'], ['2|float', '2.0']]);
  fails('not a number', [["'x'|add(1)", /isn't a number/], ['true|add(1)', /isn't a number/], ["' 3'|add(1)", /isn't a number/], ['[1]|multiply(2)', /isn't a number/], ['7|divide(0)', /division by zero/], ["'1e999999999'|add(1)", /too many digits/]]);
});

describe('arguments', () => {
  fails('a missing one prints nothing', [["'a'|replace('a')", /replace needs/], ["'a'|cut", /cut needs/], ['5|add', /add needs/], ['[1]|slice', /slice needs/], ['[1]|map', /map needs/], ['[]|select', /select needs/], ['[1]|union', /union needs/], ['nope|default', /default needs/], ['0|plus_time(1)', /plus_time needs/]]);
  fails('an unknown test fails for an empty list too', [["[]|select('nosuch')", /isn't a test/], ["[]|selectattr('a','nosuch')", /isn't a test/]]);
  table('default gives text, but keeps lists and dicts', [['(nope|default(5)) + 1', '51'], ['(nope|default(5)) is number', 'false'], ['(nope|default(5)) * 2', '10'], ['(nope|default([1,2]))|length', '2'], ["(nope|default({'a':1})).a", '1'], ['5|default(1) + 1', '6']]);
  table('none', [["'abc'|replace('b',none)", 'abc'], ["'hello world foo'|truncate(8,true,none)", 'hello wonull'], ['[1,2]|join(none)', '1null2'], ["'hello world foo'|truncate(8.0)", 'hello world foo']]);
  table('wordwrap, indent and trim', [["'a\\nb c d'|wordwrap(3)", 'a\nb\nc d'], ["'one two'|wordwrap(3,true,'<br>')", 'one\ntwo'], ["'a\\nb'|indent('k')", ''], ["'xax'|trim('x')", 'xax']]);
});

describe('values of other types', () => {
  table('come back unchanged', [['7|reverse', '7'], ["{'a':1}|reverse", '{a=1}'], ['7|dictsort', '7'], ['7|md5', '7'], ["none|sort|default('d')", 'd']]);
  fails('or fail', [["7|regex_replace('7','8')", /only takes text/], ['7|fromjson', /only takes text/], ["'{bad'|fromjson", /valid JSON/], ["[3,'b']|sort", /can't sort/], ["'100%'|urldecode", /valid escape/], ['0|root', /above 0/]]);
  table('bool, filesizeformat, divisible, wordcount', [['7|bool', 'false'], ['1|bool', 'true'], ["'y'|bool", 'true'], ['999.9|filesizeformat', '999 Bytes'], ["'8'|divisible(4)", 'false'], ['"it\'s a well-known fact"|wordcount', '6']]);
  table('groupby groups by text', [["[{'a':1},{'a':'1'},{'a':2}]|groupby('a')|length", '2'], ["([{}]|groupby('a')|first).grouper", 'null']]);
  table('2 and 2.0 are different items', [['[2,4/2]|unique', '[2, 2.0]'], ['[4/2]|intersect([2])', '[]']]);
  table('dictsort gives pairs with key and value', [["{'b':2,'a':1}|dictsort", '[a=1, b=2]'], ["({'b':2}|dictsort|first).key", 'b']]);
});

describe('filters by name', () => {
  table('b64encode and b64decode', [["'héllo'|b64encode", 'aMOpbGxv'], ["'aGVsbG8='|b64decode", 'hello'], ["'aé'|b64encode('ISO-8859-1')", 'Yek='], ["[{'k':1}]|b64encode", 'W3snayc6IDF9IF0=']]);
  table('ipv4 and ipv6', [["'1.2.3.4'|ipv4", 'true'], ["'1.2.3.4'|ipv6", 'false'], ["'::1'|ipv6", 'true'], ["['1.2.3.4','::1','x']|ipv6", '[::1]']]);
  fails('not on HubSpot', [["'a'|sha256", /isn't a filter on HubSpot/], ["'a'|base64encode", /use b64encode/], ["'YQ=='|base64decode", /use b64decode/]]);
});

describe('tests', () => {
  table('iterable, lower, upper', [["'ab' is iterable", 'false'], ['{} is iterable', 'false'], ['[] is iterable', 'true'], ["'ab cd' is lower", 'false'], ["'abc' is lower", 'true'], ["'AB1' is upper", 'false']]);
  table('symbols', [['2 is == 2', 'true'], ['2 is != 3', 'true'], ['3 is >= 3', 'true'], ['2 is < 1', 'false']]);
  table('order', [["'10' is gt 9", 'true'], ['none is lt 1', 'false'], ["'12.7' is gt 2.0", 'true']]);
  fails('that fail', [["'a' is in 'abc'", /only looks in a list/], ['[1] is gt [0]', /Cannot order/], ["'12.7' is gt 2", /whole number/], ["8 is divisibleby 'k'", /whole number/], ['[1] is list', /list/], ['none is null', /is none/]]);
});

describe('text marked safe', () => {
  table('filters keep the mark but never add it', [["('ab'|safe|striptags) + 1", ''], ["('ab'|safe|tojson) == ('ab'|safe|tojson)", 'false'], ["('ab'|escape) + 1", 'ab1'], ["({'a':1}|xmlattr) + 1", ' a="1"1'], ["('ab'|sanitize_html) + 1", 'ab1'], ["('ab'|render) + 1", 'ab1']]);
  table("isn't a string", [["('1'|safe) == 1", ''], ["('1'|safe) * 2", ''], ["('1'|safe)|int + 1", '2'], ["[('b'|safe),('a'|safe)]|sort", '[b, a]'], ["[('a'|safe),'a']|unique", '[a, a]']]);
  fails('escape_json is no filter', [["'a'|escape_json", /use escapejson/]]);
});

describe('operators', () => {
  table('+ appends to a list', [['[1] + 2', '[1, 2]'], ["[1] + 'a'", '[1, a]'], ['[1] + none', '[1, null]'], ["'a' + none", 'anull']]);
  table('dict + dict has HashMap order', [["{'k':1,'a':'Z'} + {'k':2}", '{a=Z, k=2}']]);
  table('division by zero', [['7 / 0', 'Infinity'], ['0 / 0', 'NaN'], ['7 // 0', ''], ['7.0 % 0', 'NaN']]);
  table('in tries each type in turn, and stops matching none after another item', [["'a' in [0,'a']", 'true'], ["'1' in [1.5,1]", 'true'], ['none in [3,none]', 'false'], ['none in [none,3]', 'true'], ["'a' in ('ab'|safe)", 'false']]);
  table('text marked safe is only equal to plain text', [["('a'|safe) == ('a'|safe)", 'false'], ["('a'|safe) == 'a'", 'true']]);
  test('a dict with two keys in parentheses is a list of one', () => {
    const { output, warnings } = details("({'b':2,'a':1})");
    assert.equal(output, '[{b=2, a=1}]');
    assert.equal(warnings.length, 1);
    assert.equal(details("({'b':2}).b").output, '2');
  });
});
