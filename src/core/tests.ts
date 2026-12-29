// SPDX-License-Identifier: GPL-3.0-or-later
//
// Expression tests: `{% if x is defined %}`. Names follow Jinjava, which
// includes the Jinja2 set plus a few extras (truthy, containing, ...).

import type { Test } from './environment.ts';
import {
  isUndefined, isTruthy, isDict, isString, str, toNumber, elEquals, elContains, toList, 
  isNum, isFloat, isNone, toStr, elOrder,
} from './runtime.ts';
import { ExpressionAbort } from './errors.ts';

const num = (v: unknown) => toNumber(v);

/** Jinjava's comparison tests fail the expression when the value to compare with is missing. */
const one = (name: string, fn: (v: unknown, o: unknown) => boolean): Test => (v, args) => {
  if (!args.length) throw new ExpressionAbort(`The "${name}" test needs a value to compare with, as in "x is ${name} 2"`);
  return fn(v, args[0]);
};

/** `x is in y`: unlike the `in` operator, y must be a list. */
function isIn(name: string, v: unknown, args: unknown[]): boolean {
  if (!args.length) return false;
  if (!Array.isArray(args[0]) && !(args[0] instanceof Set)) throw new ExpressionAbort(`The "${name}" test only looks in a list on HubSpot; for text or a dict use the operator, as in x in y`);
  return elContains(args[0], v);
}

/** The string_ tests: a value marked |safe fails them, since Jinjava casts it to a String. */
const textTest = (name: string, fn: (s: string, x: string) => boolean): Test => one(name, (v, x) => {
  if (isNone(x)) return false;
  if (typeof v !== 'string') throw new ExpressionAbort(`The "${name}" test fails on HubSpot for text marked |safe; test the text before |safe`);
  return fn(v, toStr(x));
});

export const defaultTests: Record<string, Test> = {
  // Jinjava treats a null value the same as a missing one.
  defined: (v) => !isUndefined(v) && v !== null,
  undefined: (v) => isUndefined(v) || v === null,
  // Jinjava has no undefined: a missing variable or key is null, so it is none.
  none: (v) => v === null || isUndefined(v),
  // A JDouble is a Java Double that happens to be whole (4 / 2): a float, not an integer.
  number: (v) => isNum(v),
  integer: (v) => typeof v === 'number' && Number.isInteger(v),
  float: (v) => isFloat(v),
  boolean: (v) => typeof v === 'boolean',
  true: (v) => v === true,
  false: (v) => v === false,
  string: (v) => isString(v),
  // Only lists: a string or a dict isn't iterable to Jinjava (f_test_iterable).
  sequence: (v) => Array.isArray(v) || v instanceof Set,
  iterable: (v) => Array.isArray(v) || v instanceof Set,
  // StringUtils.isAllLowerCase: every character is a lower-case letter, so 'ab cd' and '' aren't lower.
  lower: (v) => typeof v === 'string' && /^\p{Ll}+$/u.test(v),
  upper: (v) => isString(v) && /^\p{Lu}+$/u.test(str(v)),
  mapping: (v) => isDict(v) || v instanceof Map,
  // Jinjava's odd/even only accept numbers ('3' is odd is false), and use intValue() (3.5 is odd).
  odd: (v) => isNum(v) && Math.abs(Math.trunc(num(v)) % 2) === 1,
  even: (v) => isNum(v) && Math.trunc(num(v)) % 2 === 0,
  // Jinjava checks the value first: 'a' is divisibleby is false, with no error.
  divisibleby: (v, args, ctx) => isNum(v) && Number.isInteger(num(v)) && one('divisibleby', (x, n) => {
    if (isNone(n)) return false;
    if (!isNum(n) || !Number.isInteger(num(n)) || num(n) === 0) throw new ExpressionAbort('The "divisibleby" test needs a whole number other than 0');
    return num(x) % num(n) === 0;
  })(v, args, ctx),
  sameas: one('sameas', (v, o) => v === o || (v === null && o === null)),
  equalto: one('equalto', (v, o) => elEquals(v, o)),
  eq: one('eq', (v, o) => elEquals(v, o)),
  '==': one('==', (v, o) => elEquals(v, o)),
  ne: one('ne', (v, o) => !elEquals(v, o)),
  '!=': one('!=', (v, o) => !elEquals(v, o)),
  ...Object.fromEntries(([['lt', '<'], ['lessthan', '<'], ['<', '<'], ['le', '<='], ['<=', '<='], ['gt', '>'], ['greaterthan', '>'], ['>', '>'], ['ge', '>='], ['>=', '>=']] as const)
    .map(([name, op]) => [name, one(name, (v, o) => elOrder(op, v, o))])),
  in: (v, args) => isIn('in', v, args),
  within: (v, args) => isIn('within', v, args),
  containing: (v, args) => args.length > 0 && elContains(v, args[0]),
  containingall: (v, args) => !isNone(v) && !isNone(args[0]) && toList(args[0]).every((x) => elContains(v, x)),
  string_containing: (v, args, ctx) => isString(v) && textTest('string_containing', (s, x) => s.includes(x))(v, args, ctx),
  string_startingwith: (v, args, ctx) => isString(v) && textTest('string_startingwith', (s, x) => s.startsWith(x))(v, args, ctx),
  truthy: (v) => isTruthy(v),
};
