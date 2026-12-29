// SPDX-License-Identifier: GPL-3.0-or-later

import type { Expr, Node, TemplateAST, MacroParam } from './ast.ts';
import { parse, ExprParser, type ExtensionTagSpec } from './parser.ts';
import { tokenize } from './lexer.ts';
import { TemplateError, TemplateNotFoundError, ExpressionAbort, type RenderWarning } from './errors.ts';
import { replaceLoneSurrogates } from './java.ts';
import {
  isNone,
  Undefined, undef, isUndefined, SafeString, Kwargs, MACRO, LIST_ATTRS, type Callable,
  isTruthy, toStr, toNumber, elEquals, elContains, compare, toList, contains, isDict, dictGet, dictKeys, setOwn, hasOwn,
  builtinMethod, ATTR_FALLBACK, escapeHtml, markSafe, splitKwargs, isString, str, length,
  MapEntry, NULL_LOOP_VALUE, elOrder, coerceNumber, mergeDicts, JDouble, dbl, isNum, isFloat, isJavaBean, beanPropertyName,
} from './runtime.ts';
import { defaultFilters, POSITIONAL_KWARG_FILTERS } from './filters.ts';
import { defaultTests } from './tests.ts';
import { defaultGlobals, isNamespace } from './globals.ts';
import { joinTemplatePath, type Loader } from './loader.ts';
import { datePart, ownZone, strftime } from './dates.ts';
import { ZonedDate } from './runtime.ts';

export type Filter = (value: unknown, args: unknown[], kwargs: Record<string, unknown>, ctx: RenderContext) => unknown;
export type Test = (value: unknown, args: unknown[], ctx: RenderContext) => boolean;

export interface TagCall {
  name: string;
  args: unknown[];
  kwargs: Record<string, unknown>;
  /** The unparsed text after the tag's name, for tags registered with rawArgs. */
  raw?: string;
  /** Render the tag's body (if it has one) in the current scope. */
  body(): string;
  /** The body's parsed nodes, for tags that read their structure (null without a body). */
  nodes: Node[] | null;
  /** Render some nodes (such as part of `nodes`) in the current scope. */
  renderNodes(nodes: Node[]): string;
  ctx: RenderContext;
  line: number;
}

export interface ExtensionTag extends ExtensionTagSpec {
  render(call: TagCall): unknown;
}

export interface EnvironmentOptions {
  loader?: Loader;
  trimBlocks?: boolean;
  lstripBlocks?: boolean;
  autoescape?: boolean;
  /** Throw on the first render warning instead of collecting it. */
  strict?: boolean;
  /** Maximum include/macro recursion depth. */
  maxDepth?: number;
  /**
   * Locale for number and date formatting and for parsing numbers in |int and
   * |float, as a BCP 47 tag ("en-US", "de-DE"). HubSpot uses the portal's or
   * page's language. Default "en-US".
   */
  locale?: string;
  /** Default currency code for format_currency_value. HubSpot uses the portal's currency. Default "USD". */
  currency?: string;
}

export class Scope {
  readonly vars = new Map<string, unknown>();
  readonly parent: Scope | null;
  constructor(parent: Scope | null = null, init?: Record<string, unknown>) {
    this.parent = parent;
    if (init) for (const [k, v] of Object.entries(init)) this.vars.set(k, v);
  }
  /**
   * As in Jinjava's ScopeMap, a none (or undefined) value in an inner scope
   * doesn't hide an outer one: `{% set n = none %}` in a loop leaves the n from
   * outside the loop readable (for_set_none). When only inner scopes hold the
   * name, all with none, it's not `found`, but `value` is that none.
   */
  lookup(name: string): { found: boolean; value: unknown } {
    let value: unknown;
    let seen = false;
    for (let s: Scope | null = this; s; s = s.parent) {
      if (!s.vars.has(name)) continue;
      const v = s.vars.get(name);
      if (!isNone(v) || !s.parent) return { found: true, value: v };
      if (!seen) { value = v; seen = true; }
    }
    return { found: false, value };
  }
  set(name: string, value: unknown): void { this.vars.set(name, value); }
  child(init?: Record<string, unknown>): Scope { return new Scope(this, init); }
  /** All visible variables, inner scopes winning. */
  flatten(): Record<string, unknown> {
    const chain: Scope[] = [];
    for (let s: Scope | null = this; s; s = s.parent) chain.unshift(s);
    const out: Record<string, unknown> = {};
    for (const s of chain) for (const [k, v] of s.vars) out[k] = v;
    return out;
  }
}

/**
 * A global worked out when a template first uses it, once per render, such
 * as a value that depends on which page is rendering. See Environment.addLazyGlobal.
 */
export class LazyGlobal {
  readonly compute: (ctx: RenderContext) => unknown;
  constructor(compute: (ctx: RenderContext) => unknown) { this.compute = compute; }
}

/** Per-render state shared across included/extended templates. */
export class RenderContext {
  readonly env: Environment;
  readonly warnings: RenderWarning[] = [];
  /** Free-form storage for extensions (e.g. collected require_css calls). */
  readonly extras = new Map<string, unknown>();
  blocks = new Map<string, Array<{ node: Extract<Node, { type: 'Block' }>; template: string }>>();
  /**
   * Block chains that have already rendered. Jinjava uses the first definition
   * of a block reached in render order, so code that adds definitions while
   * rendering (HubL's global_partial) needs to know which came too late.
   */
  readonly reachedBlocks = new WeakSet<object>();
  /** The template being rendered: the page, whatever it includes or extends. */
  readonly page: string;
  /** The template being run right now (an include, a parent template, ...). */
  template: string;
  scope: Scope;
  /** The scope holding the variables the render was given (imports and includes without context start fresh scopes). */
  readonly root: Scope;
  private readonly lazy = new Map<string, unknown>();
  autoescape: boolean;
  depth = 0;
  line = 0;
  ifChanged = new WeakMap<object, string>();
  /**
   * The top-level scope of the imported file whose code is running (an
   * `import`/`from` file, or a macro from one), or null for the page's own
   * files. Jinjava tracks this as the import resource path: a macro from
   * another file brings that file's top-level variables with it when called.
   */
  importScope: Scope | null = null;
  /**
   * Printed text that is never rendered again (see Renderer.output), such as
   * the send-time tokens HubSpot defers (`{{deal.amount}}`).
   */
  readonly deferredText = new Set<string>();
  /** The for loops being rendered, innermost last, for break and continue (shared by macros and |render). */
  readonly loops: Array<{ skipRest: boolean; stop: boolean }> = [];

  constructor(env: Environment, template: string, scope: Scope) {
    this.env = env;
    this.page = template;
    this.template = template;
    this.scope = scope;
    this.root = scope;
    this.autoescape = !!env.options.autoescape;
  }

  warn(message: string, line?: number): void {
    const w = { message, template: this.template, line: line ?? this.line };
    if (this.env.options.strict) throw new TemplateError(message, w.line, w.template);
    this.warnings.push(w);
  }

  /**
   * Look a variable up in the current scope, falling back to globals. Global
   * functions are found only when called (`callee`): as in Jinjava, a bare
   * `type` or `range` is an ordinary, undefined variable.
   */
  resolve(name: string, callee = false): unknown {
    const r = this.scope.lookup(name);
    // Functions live apart from variables, so `{% set range = none %}` doesn't hide range().
    if (r.found && !(callee && isNone(r.value))) return r.value;
    if (Object.prototype.hasOwnProperty.call(this.env.globals, name)) {
      const g = this.env.globals[name];
      if (g instanceof LazyGlobal) {
        if (!this.lazy.has(name)) this.lazy.set(name, g.compute(this));
        return this.lazy.get(name);
      }
      if (callee || typeof g !== 'function') return g;
    }
    return r.value === null ? null : undef(name);
  }

  callFilter(name: string, value: unknown, args: unknown[] = [], kwargs: Record<string, unknown> = {}): unknown {
    const f = this.env.filters.get(name);
    if (!f) { this.warn(`Unknown filter "${name}"`); return undef(name); }
    if (POSITIONAL_KWARG_FILTERS.has(name) && f === defaultFilters[name]) {
      const names = Object.keys(kwargs);
      if (names.length) {
        args = [...args, ...Object.values(kwargs)];
        kwargs = {};
      }
    }
    try {
      return f(value, args, kwargs, this);
    } catch (e) {
      throw asExpressionError(e, `Filter "${name}"`);
    }
  }

  callTest(name: string, value: unknown, args: unknown[] = []): boolean {
    const t = this.env.tests.get(name);
    // Jinjava fails the expression on an unknown test, so it renders nothing.
    if (!t) throw new ExpressionAbort(`Unknown test "${name}"`);
    try {
      return t(value, args, this);
    } catch (e) {
      throw asExpressionError(e, `Test "${name}"`);
    }
  }

  /** Parse one expression from source text (`{"a": b|upper}`). Throws TemplateSyntaxError if it isn't one. */
  parseExpression(src: string): Expr {
    const p = new ExprParser(tokenize(src, this.line, this.template), this.line, this.template);
    const e = p.parseExpr();
    p.expectEnd();
    return e;
  }

  /** Evaluate an expression in the current scope, as `{{ }}` would, but keep the value instead of printing it. */
  evalExpression(e: Expr): unknown {
    return new Renderer(this).eval(e);
  }

  /** Render a template string with the current scope (used by the `render` filter and HubL modules). */
  renderString(src: string, name = '<string>', vars?: Record<string, unknown>): string {
    const max = this.env.options.maxDepth ?? 50;
    if (this.depth >= max) throw new ExpressionAbort(`Maximum render depth (${max}) exceeded; is a string rendering itself?`);
    return this.renderAST(this.env.parseString(src, name), name, vars);
  }

  /** Render a parsed template in a child of the current scope, as if it were inlined. */
  renderAST(ast: TemplateAST, name: string, vars?: Record<string, unknown>): string {
    const max = this.env.options.maxDepth ?? 50;
    if (this.depth >= max) throw new ExpressionAbort(`Maximum render depth (${max}) exceeded; does a template render itself?`);
    if (ast.fatal) throw new PageFatal(ast);
    const r = new Renderer(this);
    const prevScope = this.scope;
    const prevTemplate = this.template;
    this.scope = vars ? this.scope.child(vars) : this.scope;
    this.template = name;
    this.depth++;
    try {
      const out: string[] = [];
      r.renderNodes(ast.body, out);
      return out.join('');
    } finally {
      this.depth--;
      this.scope = prevScope;
      this.template = prevTemplate;
    }
  }

  /** Render a named template from the loader in an isolated scope seeded with `vars`. */
  renderTemplate(name: string, vars: Record<string, unknown> = {}, from?: string): string {
    const tpl = this.env.loadAST(name, from ?? this.template);
    const prevScope = this.scope;
    const prevTemplate = this.template;
    const prevBlocks = this.blocks;
    this.scope = new Scope(null, vars);
    this.blocks = new Map();
    try {
      const out: string[] = [];
      new Renderer(this).renderTemplate(tpl, out);
      return out.join('');
    } finally {
      this.scope = prevScope;
      this.template = prevTemplate;
      this.blocks = prevBlocks;
    }
  }
}

/**
 * Turn an unexpected error from a filter or test (a RangeError from a huge
 * width, a stack overflow on cyclic data, ...) into an ExpressionAbort, so the
 * expression renders nothing with a warning instead of the render failing.
 * Errors that are meant to propagate are passed through.
 */
function asExpressionError(e: unknown, what: string): unknown {
  if (e instanceof ExpressionAbort || e instanceof TemplateError || e instanceof PageFatal) return e;
  const msg = e instanceof RangeError && /call stack/.test(e.message)
    ? 'the value is nested too deeply (or contains itself)'
    : String((e as Error)?.message ?? e).split('\n')[0];
  return new ExpressionAbort(`${what} failed: ${msg}`);
}

/**
 * An error Jinjava raises when a tag runs (break or continue outside a loop,
 * a cycle value with unbalanced quotes): an ordinary error to macro calls and
 * filters, so only that call renders nothing, but page-fatal at the top.
 */
class FatalWhenRun extends Error {}

/** Thrown when a template HubSpot can't render at all is reached; see TemplateAST.fatal. */
class PageFatal extends Error {
  readonly ast: TemplateAST;
  constructor(ast: TemplateAST) { super(`Template ${ast.name} has a page-fatal error`); this.ast = ast; }
}


export class Renderer {
  readonly ctx: RenderContext;
  constructor(ctx: RenderContext) { this.ctx = ctx; }

  get scope(): Scope { return this.ctx.scope; }

  withScope<T>(scope: Scope, fn: () => T): T {
    const prev = this.ctx.scope;
    this.ctx.scope = scope;
    try { return fn(); } finally { this.ctx.scope = prev; }
  }

  // ---- templates & inheritance ------------------------------------------

  renderTemplate(ast: TemplateAST, out: string[]): void {
    if (ast.fatal) throw new PageFatal(ast);
    const prevTemplate = this.ctx.template;
    this.ctx.template = ast.name;
    try {
      this.collectBlocks(ast.body, ast.name);
      const ext = ast.body.find((n): n is Extract<Node, { type: 'Extends' }> => n.type === 'Extends');
      if (!ext) { this.renderNodes(ast.body, out); return; }
      // Child template: run top-level code for its side effects (sets, imports), discard output.
      this.renderNodes(ast.body.filter((n) => n.type !== 'Extends'), [], true);
      this.ctx.line = ext.line;
      const parentName = toStr(this.eval(ext.template));
      const parent = this.ctx.env.loadAST(parentName, ast.name);
      this.guardDepth(() => this.renderTemplate(parent, out));
    } finally {
      this.ctx.template = prevTemplate;
    }
  }

  collectBlocks(nodes: Node[], template: string): void {
    for (const n of nodes) {
      if (n.type === 'Block') {
        const chain = this.ctx.blocks.get(n.name) ?? [];
        chain.push({ node: n, template });
        this.ctx.blocks.set(n.name, chain);
        this.collectBlocks(n.body, template);
      } else if (n.type === 'If') {
        for (const b of n.branches) this.collectBlocks(b.body, template);
        if (n.else) this.collectBlocks(n.else, template);
      } else if (n.type === 'For' || n.type === 'Autoescape' || n.type === 'IfChanged') {
        this.collectBlocks(n.body, template);
      }
    }
  }

  renderBlock(name: string, level: number, out: string[]): void {
    const chain = this.ctx.blocks.get(name);
    if (!chain || level >= chain.length) return;
    this.ctx.reachedBlocks.add(chain);
    const { node, template } = chain[level];
    const prevTemplate = this.ctx.template;
    this.ctx.template = template;
    const scope = this.scope.child({
      super: () => {
        const o: string[] = [];
        this.renderBlock(name, level + 1, o);
        return new SafeString(o.join(''));
      },
    });
    try {
      this.withScope(scope, () => this.renderNodes(node.body, out));
    } finally {
      this.ctx.template = prevTemplate;
    }
  }

  guardDepth<T>(fn: () => T): T {
    const max = this.ctx.env.options.maxDepth ?? 50;
    if (this.ctx.depth >= max) throw new TemplateError(`Maximum render depth (${max}) exceeded; is a template including itself?`, this.ctx.line, this.ctx.template);
    this.ctx.depth++;
    try { return fn(); } finally { this.ctx.depth--; }
  }

  // ---- statements -------------------------------------------------------

  renderNodes(nodes: Node[], out: string[], discard = false): void {
    for (const n of nodes) {
      if (discard && n.type !== 'Set' && n.type !== 'SetBlock' && n.type !== 'Macro' && n.type !== 'Import' && n.type !== 'FromImport' && n.type !== 'Do') continue;
      this.renderNode(n, out);
    }
  }

  renderToString(nodes: Node[]): string {
    const out: string[] = [];
    this.renderNodes(nodes, out);
    return out.join('');
  }

  /**
   * Print a value. `image` is the source of the `{{ ... }}` being printed: as
   * in Jinjava (nested interpretation), text that contains `{{` or `{%` is
   * rendered again as HubL, in the current scope, unless it is that same
   * source. Autoescaping applies afterwards.
   */
  output(value: unknown, out: string[], image?: string): void {
    const safe = value instanceof SafeString;
    let s = safe ? (value as SafeString).value : toStr(value);
    if (image !== undefined && s !== image && (s.includes('{{') || s.includes('{%')) && !this.ctx.deferredText.has(s)) s = this.renderNested(s);
    out.push(safe || !this.ctx.autoescape ? s : escapeHtml(s));
  }

  /** Render text printed by `{{ }}` again. If it can't be rendered, it is printed as it is, as Jinjava does. */
  renderNested(s: string): string {
    const ctx = this.ctx;
    const line = ctx.line;
    const from = ctx.warnings.length;
    try {
      return ctx.renderAST(ctx.env.parseString(s, ctx.template), ctx.template);
    } catch (e) {
      if (e instanceof PageFatal || (ctx.env.options.strict && e instanceof TemplateError)) throw e;
      ctx.warn(`The printed value contains "{{" or "{%", so HubL rendered it again, and that failed (${(e as Error).message}); it is printed as it is`, line);
      return s;
    } finally {
      // Warnings from the printed text point at the {{ }} that printed it.
      for (const w of ctx.warnings.slice(from)) w.line = line;
      ctx.line = line;
    }
  }

  renderNode(n: Node, out: string[]): void {
    if ('line' in n) this.ctx.line = n.line;
    try {
      this.renderNodeInner(n, out);
    } catch (e) {
      if (!(e instanceof ExpressionAbort)) throw e;
      this.ctx.warn(e.message);
    }
  }

  renderNodeInner(n: Node, out: string[]): void {
    switch (n.type) {
      case 'Text': out.push(n.value); return;

      case 'Output':
        if (n.warn) this.ctx.warn(n.warn);
        this.output(this.eval(n.expr), out, n.image);
        return;

      case 'If': {
        for (const [i, b] of n.branches.entries()) {
          // A test that fails counts as false, so later branches and the else still run (as in Jinjava).
          // unless negates its own test afterwards, so a failing test runs the unless body.
          let ok = false;
          try { ok = isTruthy(this.eval(b.test)); } catch (err) {
            if (!(err instanceof ExpressionAbort)) throw err;
            this.ctx.warn(err.message);
          }
          if (i === 0 && n.unless) ok = !ok;
          if (ok) { this.renderNodes(b.body, out); return; }
        }
        if (n.else) this.renderNodes(n.else, out);
        return;
      }

      case 'For': return this.renderFor(n, out);

      case 'Set': {
        const value = this.eval(n.value);
        if (n.targets.length === 1) { this.assign(n.targets[0], value); return; }
        const items = toList(value);
        n.targets.forEach((t, i) => this.assign(t, i < items.length ? items[i] : undef(t)));
        return;
      }

      case 'Break':
      case 'Continue': {
        const loop = this.ctx.loops[this.ctx.loops.length - 1];
        // Jinjava checks for an enclosing loop when the tag renders. Without one, the
        // error fails the macro call or |render it's in, or else the whole page.
        if (!loop) throw new FatalWhenRun(`"${n.type.toLowerCase()}" is only allowed inside a for loop`);
        loop.skipRest = true;
        if (n.type === 'Break') loop.stop = true;
        return;
      }

      case 'SetBlock': {
        let value: unknown = this.renderToString(n.body);
        if (n.filters) value = this.withScope(this.scope.child({ __block__: value }), () => this.eval(n.filters!));
        this.assign(n.target, value);
        return;
      }

      case 'Macro': this.scope.set(n.name, this.makeMacro(n.name, n.params, n.body, this.scope)); return;

      case 'CallBlock': {
        if (n.call.type !== 'Call') { this.eval(n.call); return; }
        const caller = this.makeMacro('caller', [], n.body, this.scope);
        const call = n.call;
        const fn = this.eval(call.callee);
        if (typeof fn !== 'function') { this.ctx.warn(`"call" target is not a macro`); return; }
        const args = call.args.map((a) => this.eval(a));
        const kwargs: Record<string, unknown> = {};
        for (const [k, v] of call.kwargs) setOwn(kwargs, k, this.eval(v));
        kwargs.caller = caller;
        // Jinjava renders {% call %} as an expression, so an error inside the macro fails only this call.
        let result: unknown;
        try { result = fn(...args, new Kwargs(kwargs)); } catch (err) {
          if (err instanceof TemplateError || err instanceof ExpressionAbort || err instanceof PageFatal) throw err;
          this.ctx.warn(`Error calling "${call.callee.type === 'Name' ? call.callee.name : 'function'}": ${(err as Error).message}`);
          return;
        }
        this.output(result, out);
        return;
      }

      case 'Include': {
        const name = this.eval(n.template);
        const names = Array.isArray(name) ? name.map(toStr) : [toStr(name)];
        let ast: TemplateAST | null = null;
        for (const nm of names) {
          try { ast = this.ctx.env.loadAST(nm, this.ctx.template); break; } catch (e) {
            if (!(e instanceof TemplateNotFoundError)) throw e;
          }
        }
        if (!ast) {
          if (!n.ignoreMissing) {
            // HubSpot leaves a comment in the page where the include would be.
            const path = joinTemplatePath(names[0], this.ctx.template)[0];
            // The path can come from data, so it mustn't be able to close the comment.
            const shown = /[<>]|--/.test(path) ? escapeHtml(path).replace(/--/g, '-&#45;') : path;
            out.push(`<!-- Missing Template at Path: '${shown}' -->`);
            this.ctx.warn(`Template not found: "${names.join('", "')}" (resolved to "${path}"). Bare paths start at the root; use "./" for a path relative to this template.`);
          }
          return;
        }
        // An include shares the caller's scope, so its {% set %}s are visible afterwards.
        const scope = n.withContext ? this.scope : new Scope();
        const prevBlocks = this.ctx.blocks;
        this.ctx.blocks = new Map();
        try {
          this.guardDepth(() => this.withScope(scope, () => this.renderTemplate(ast!, out)));
        } finally {
          this.ctx.blocks = prevBlocks;
        }
        return;
      }

      case 'Import': {
        const mod = this.importTemplate(toStr(this.eval(n.template)));
        if (!mod) return;
        // A bare {% import 'file' %} adds the file's macros and top-level
        // variables to the current scope, as Jinjava's ImportTag does.
        if (n.alias === null) for (const [k, v] of Object.entries(mod)) this.scope.set(k, v);
        else this.scope.set(n.alias, mod);
        return;
      }

      case 'FromImport': {
        const mod = this.importTemplate(toStr(this.eval(n.template)));
        if (!mod) return;
        for (const [name, alias] of n.names) {
          if (Object.prototype.hasOwnProperty.call(mod, name)) this.scope.set(alias, mod[name]);
          else { this.ctx.warn(`"${name}" is not defined in imported template`); this.scope.set(alias, undef(name)); }
        }
        return;
      }

      case 'Extends':
        // Only meaningful at the top level; handled in renderTemplate.
        return;

      case 'Block': this.renderBlock(n.name, 0, out); return;

      case 'Do': this.eval(n.expr); return;

      case 'Cycle': {
        const loop = this.ctx.resolve('loop') as { index0?: number } | Undefined;
        const idx = loop && !(loop instanceof Undefined) && typeof loop.index0 === 'number' ? loop.index0 : 0;
        // `cycle ... as c` stores the values as text, as Jinjava does, and prints nothing.
        if (n.alias !== null) { this.scope.set(n.alias, n.items.map((it) => this.cycleText(it))); return; }
        if (n.items.length === 1) {
          // One value: a variable holding a list to cycle through, or else text.
          const found = this.cycleLookup(n.items[0]);
          if (found === null) { out.push(this.cycleText(n.items[0])); return; }
          if (!Array.isArray(found) || !found.length) throw new FatalWhenRun(`"cycle ${n.items[0]}": with one value, cycle wants a list to go through, and ${n.items[0]} ${Array.isArray(found) ? 'is empty' : 'isn\'t a list'}`);
          // Jinjava takes the item as a Java String: none prints "null", and
          // anything else that isn't a plain string fails (cycle_values_list_items).
          const item = found[idx % found.length];
          if (item === null || isUndefined(item)) { out.push('null'); return; }
          if (typeof item !== 'string') throw new FatalWhenRun(`"cycle ${n.items[0]}": the list must hold strings, and item ${idx % found.length} is ${toStr(item)}`);
          out.push(item);
          return;
        }
        if (!n.items.length) throw new FatalWhenRun('"cycle" has no values');
        // Every value is read, as Jinjava does, so a bad one fails even when it isn't the one printed.
        const vals = n.items.map((it) => this.cycleText(it));
        // A tag's output, so autoescape doesn't touch it (cycle_values_autoescape).
        out.push(vals[idx % vals.length]);
        return;
      }

      case 'Autoescape': {
        const prev = this.ctx.autoescape;
        this.ctx.autoescape = n.enabled ? isTruthy(this.eval(n.enabled)) : true;
        try { this.renderNodes(n.body, out); } finally { this.ctx.autoescape = prev; }
        return;
      }

      case 'IfChanged': {
        if (n.expr.type === 'Error') { this.eval(n.expr); return; }
        const key = JSON.stringify(toStr(this.eval(n.expr)));
        if (this.ctx.ifChanged.get(n) !== key) { this.ctx.ifChanged.set(n, key); this.renderNodes(n.body, out); }
        return;
      }

      case 'Extension': {
        const tag = this.ctx.env.tags.get(n.tag);
        if (!tag) { this.ctx.warn(`Unknown tag "${n.tag}"`); return; }
        const args = n.args.map((a) => this.eval(a));
        const kwargs: Record<string, unknown> = {};
        for (const [k, v] of n.kwargs) setOwn(kwargs, k, this.eval(v));
        const body = n.body;
        const result = tag.render({
          name: n.tag, args, kwargs, raw: n.raw, ctx: this.ctx, line: n.line,
          body: () => (body ? this.renderToString(body) : ''),
          nodes: body,
          renderNodes: (nodes) => this.renderToString(nodes),
        });
        if (result !== undefined && result !== null) out.push(result instanceof SafeString ? result.value : toStr(result));
        return;
      }
    }
  }

  renderFor(n: Extract<Node, { type: 'For' }>, out: string[]): void {
    // Jinjava iterates dict values, and treats a string as a single item.
    const items = toList(this.eval(n.iter));
    if (!items.length || !n.targets.length) return;

    // One scope for the whole loop, as Jinjava's ForTag has: a variable set in
    // one pass is still there in the next, and gone after the loop (for_set_*).
    const scope = this.scope.child();
    const bind = (item: unknown) => {
      // HubSpot gives a none item a stand-in when the name already has a value
      // (from the last pass, or from outside the loop). See NullLoopValue.
      const none = (t: string) => {
        if (isNone(scope.lookup(t).value)) return null;
        this.ctx.warn(`A none item in this loop isn't none to HubSpot: "${t}" prints "null" and counts as true there, because "${t}" already had a value. Drop the empty items first: |reject('none')`);
        return NULL_LOOP_VALUE;
      };
      if (n.targets.length === 1) { scope.set(n.targets[0], isNone(item) ? none(n.targets[0]) : item); return; }
      if (isNone(item)) { for (const t of n.targets) scope.set(t, none(t)); return; }
      const parts = item instanceof MapEntry ? [item.key, item.value] : Array.isArray(item) ? item : null;
      if (!parts) {
        // Jinjava leaves the names as they are, so they keep the last pass's values (for_unpack_scalar).
        this.ctx.warn(`Cannot unpack ${typeName(item)} into "${n.targets.join(', ')}"; the names keep the values they had`);
        return;
      }
      if (Array.isArray(item) && item.length < n.targets.length) {
        throw new FatalWhenRun(`"for ${n.targets.join(', ')}" got an item with only ${item.length} value${item.length === 1 ? '' : 's'}`);
      }
      n.targets.forEach((t, i) => scope.set(t, i < parts.length ? parts[i] : undef(t)));
    };

    const len = items.length;
    let lastChanged: unknown = Symbol('none');
    // One object too, updated for each pass, so `{% set l = loop %}` stays current.
    const loop: Record<string, unknown> = {};
    scope.set('loop', loop);
    const control = { skipRest: false, stop: false };
    this.ctx.loops.push(control);
    try {
      for (let i = 0; i < len && !control.stop; i++) {
        Object.assign(loop, {
          index: i + 1, index0: i, revindex: len - i, revindex0: len - i - 1,
          first: i === 0, last: i === len - 1, length: len,
          // Jinjava doesn't track nesting: depth is always 1 and there is no loop.parent.
          depth: 1, depth0: 0,
          previtem: i > 0 ? items[i - 1] : undef('previtem'),
          nextitem: i < len - 1 ? items[i + 1] : undef('nextitem'),
          cycle: (...vals: unknown[]) => { const { args } = splitKwargs(vals); return args.length ? args[i % args.length] : ''; },
          changed: (...vals: unknown[]) => {
            const key = JSON.stringify(vals.map(toStr));
            if (key !== lastChanged) { lastChanged = key; return true; }
            return false;
          },
        });
        bind(items[i]);
        // As in Jinjava, break and continue skip the rest of the loop body's own
        // tags; the tag that contains them (an if, say) still finishes.
        control.skipRest = false;
        this.withScope(scope, () => {
          for (const node of n.body) {
            this.renderNode(node, out);
            if (control.skipRest) break;
          }
        });
      }
    } finally { this.ctx.loops.pop(); }
  }

  /**
   * Assign a `set` target. "ns.attr" sets an attribute of a namespace();
   * Jinjava sets anything else under the dotted name, which no template can read.
   */
  assign(target: string, value: unknown): void {
    const dot = target.indexOf('.');
    if (dot > 0) {
      const base = this.scope.lookup(target.slice(0, dot));
      if (base.found && isNamespace(base.value)) { setOwn(base.value as Record<string, unknown>, target.slice(dot + 1), value); return; }
      this.ctx.warn(`"set ${target}" only works when "${target.slice(0, dot)}" is a namespace(); nothing was changed`);
    }
    this.scope.set(target, value);
  }

  /**
   * A macro, run as Jinjava's MacroFunction runs it. The body runs in a child
   * of the scope the macro is *called* from, so it sees the caller's variables
   * (a loop variable, `module` inside a module, ...). A macro from another file
   * (`import`/`from`) also brings that file's top-level variables, which win
   * over the caller's. Then come the parameters; one with no value and no
   * default isn't set, so a caller's variable of that name shows through.
   */
  makeMacro(name: string, params: MacroParam[], body: Node[], defScope: Scope): Callable {
    const defImport = this.ctx.importScope;
    const fn: Callable = (...raw: unknown[]) => {
      const { args, kwargs } = splitKwargs(raw);
      const scope = this.scope.child();
      const prevImport = this.ctx.importScope;
      if (defImport !== prevImport) {
        for (const [k, v] of defScope.vars) {
          const seen = this.scope.lookup(k);
          if (!(seen.found && seen.value === v)) scope.set(k, v);
        }
        if (defImport) this.ctx.importScope = defImport;
      }
      try {
        const extraKw: Record<string, unknown> = { ...kwargs };
        params.forEach((p, i) => {
          if (i < args.length) scope.set(p.name, args[i]);
          else if (Object.prototype.hasOwnProperty.call(kwargs, p.name)) scope.set(p.name, kwargs[p.name]);
          else if (p.default) scope.set(p.name, this.withScope(scope, () => this.eval(p.default!)));
          delete extraKw[p.name];
        });
        if ('caller' in extraKw) { scope.set('caller', extraKw.caller); delete extraKw.caller; }
        scope.set('varargs', args.slice(params.length));
        scope.set('kwargs', extraKw);
        const prevBlocks = this.ctx.blocks;
        return this.guardDepth(() => this.withScope(scope, () => {
          // A plain string, as in Jinjava: inside {% autoescape %}, {{ m() }}
          // and {{ caller() }} are escaped (ae_macro_output, ae_caller_and_set).
          try { return this.renderToString(body); } finally { this.ctx.blocks = prevBlocks; }
        }));
      } finally {
        this.ctx.importScope = prevImport;
      }
    };
    fn[MACRO] = true;
    Object.defineProperty(fn, 'name', { value: name });
    return fn;
  }

  importTemplate(name: string): Record<string, unknown> | null {
    let ast: TemplateAST;
    try { ast = this.ctx.env.loadAST(name, this.ctx.template); } catch (e) {
      if (e instanceof TemplateNotFoundError) { this.ctx.warn(`Template not found: "${name}"`); return null; }
      throw e;
    }
    // The imported file's code can read the importer's variables; what it sets
    // stays in its own scope, which is what the import hands back.
    const scope = this.scope.child();
    const prevBlocks = this.ctx.blocks;
    const prevImport = this.ctx.importScope;
    this.ctx.blocks = new Map();
    this.ctx.importScope = scope;
    try {
      this.guardDepth(() => this.withScope(scope, () => this.renderTemplate(ast, [])));
    } finally {
      this.ctx.blocks = prevBlocks;
      this.ctx.importScope = prevImport;
    }
    return Object.fromEntries(scope.vars);
  }

  // ---- expressions ------------------------------------------------------

  eval(e: Expr): unknown {
    switch (e.type) {
      case 'Literal': return e.value;
      case 'Name': return this.ctx.resolve(e.name);
      case 'List': return e.items.map((x) => this.eval(x));
      case 'Tuple':
        if (e.accidental) this.ctx.warn('A dict with two or more keys inside parentheses makes HubL read them as a tuple: the result is a list with one item, not the value. Set the dict to a variable first');
        return e.items.map((x) => this.eval(x));
      case 'Dict': {
        const d: Record<string, unknown> = {};
        for (const [k, v] of e.entries) setOwn(d, toStr(this.eval(k)), this.eval(v));
        return d;
      }
      case 'Attr': return this.getAttr(this.eval(e.object), e.name, false);
      case 'Item': return this.getItem(this.eval(e.object), this.eval(e.index));
      case 'Slice': return this.slice(this.eval(e.object), e.start && this.eval(e.start), e.stop && this.eval(e.stop), e.step && this.eval(e.step));
      case 'Call': return this.call(e);
      case 'Filter': {
        const value = this.eval(e.value);
        const args = e.args.map((a) => this.eval(a));
        const kwargs: Record<string, unknown> = {};
        for (const [k, v] of e.kwargs) setOwn(kwargs, k, this.eval(v));
        return this.ctx.callFilter(e.name, value, args, kwargs);
      }
      case 'Test': {
        const r = this.ctx.callTest(e.name, this.eval(e.value), e.args.map((a) => this.eval(a)));
        return e.negated ? !r : r;
      }
      case 'Unary': {
        const v = this.eval(e.operand);
        if (e.op === 'not') return !isTruthy(v);
        const num = toNumber(v);
        if (Number.isNaN(num)) { this.ctx.warn(`Cannot apply unary "${e.op}" to non-number`); return undef(''); }
        const r = e.op === '-' ? -num : num;
        return isFloat(v) ? dbl(r) : r;
      }
      case 'Error':
        this.ctx.warn(e.message);
        return undef('');
      case 'Binary': return this.binary(e);
      case 'Compare': {
        let left = this.eval(e.first);
        for (const [op, rx] of e.ops) {
          const right = this.eval(rx);
          if ((op === '==' || op === '!=') && ((typeof left === 'boolean' && isNum(right)) || (typeof right === 'boolean' && isNum(left)))) {
            this.ctx.warn(`Cannot compare a boolean with a number`);
            return undef('');
          }
          let ok: boolean;
          switch (op) {
            case '==': case '!=':
              if (left !== right && left instanceof SafeString && right instanceof SafeString) this.ctx.warn(`Two values marked |safe are never equal on HubSpot, so "${op}" is ${op === '!='}; compare them before |safe`);
              ok = elEquals(left, right) === (op === '=='); break;
            case '<': case '<=': case '>': case '>=': ok = elOrder(op, left, right); break;
            case 'in':
              if (right instanceof SafeString) this.ctx.warn('Nothing is "in" text marked |safe on HubSpot; look in the text before |safe');
              ok = elContains(right, left); break;
            case 'notin': ok = !elContains(right, left); break;
            default: ok = false;
          }
          if (!ok) return false;
          left = right;
        }
        return true;
      }
      case 'Cond': {
        if (isTruthy(this.eval(e.test))) return this.eval(e.then);
        return e.else ? this.eval(e.else) : undef('');
      }
    }
  }

  binary(e: Extract<Expr, { type: 'Binary' }>): unknown {
    // Jinjava: `or` returns the first truthy operand, `and` returns a boolean.
    if (e.op === 'and') return isTruthy(this.eval(e.left)) && isTruthy(this.eval(e.right));
    if (e.op === 'or') { const l = this.eval(e.left); return isTruthy(l) ? l : this.eval(e.right); }
    const l = this.eval(e.left);
    const r = this.eval(e.right);
    if (e.op === '~') return toStr(l) + toStr(r);
    if (e.op === '+') {
      // A list takes whatever is added to it: [1] + 2 is [1, 2], and [1] + none is [1, null].
      if (Array.isArray(l)) return Array.isArray(r) ? [...l, ...r] : [...l, isUndefined(r) ? null : r];
      if (isDict(l) && isDict(r)) return mergeDicts(l, r);
      // Any string operand means concatenation: '1' + 1 is "11".
      // Text marked |safe isn't a String to Java, so it needs a plain string on the other side.
      if (typeof l === 'string' || typeof r === 'string') {
        if (isNone(l) || isNone(r)) this.ctx.warn('Adding a none (or undefined) value to text with "+" prints "null" on HubSpot; use ~ to join them, which leaves it out');
        const text = (v: unknown) => (isNone(v) ? 'null' : toStr(v));
        return text(l) + text(r);
      }
      if (isString(l) || isString(r)) {
        this.ctx.warn(`Cannot apply "+" to text marked |safe and ${isString(l) && isString(r) ? 'other text marked |safe' : 'a value that isn\'t text'}: HubSpot renders nothing. Join them with ~`);
        return undef('');
      }
    }
    // Jinjava's ** and // reject string operands outright.
    if ((e.op === '**' || e.op === '//') && (isString(l) || isString(r) || isNone(l) || isNone(r))) {
      this.ctx.warn(`Unsupported operand type(s) for "${e.op}": ${typeName(l)} and ${typeName(r)}`);
      return undef('');
    }
    // Strings in arithmetic are read as numbers the strict Java way ('5' * 2 is 10; '1,000' * 2 fails).
    if (l instanceof SafeString || r instanceof SafeString) {
      this.ctx.warn(`Cannot apply "${e.op}" to text marked |safe: HubSpot can't read it as a number. Convert it first with |int or |float`);
      return undef('');
    }
    if (isNone(l) && isNone(r)) return 0;
    const lc = isString(l) ? coerceNumber(l) : l;
    const rc = isString(r) ? coerceNumber(r) : r;
    const a = isUndefined(lc) || lc === null ? 0 : toNumber(lc);
    const b = isUndefined(rc) || rc === null ? 0 : toNumber(rc);
    if (Number.isNaN(a) || Number.isNaN(b) || typeof l === 'boolean' || typeof r === 'boolean') {
      this.ctx.warn(`Cannot apply "${e.op}" to ${typeName(l)} and ${typeName(r)}`);
      return undef('');
    }
    const float = isFloat(lc) || isFloat(rc);
    const wrap = (x: number) => (float ? dbl(x) : x);
    switch (e.op) {
      case '+': return wrap(a + b);
      case '-': return wrap(a - b);
      case '*': return wrap(a * b);
      case '/': if (b === 0) this.ctx.warn('Division by zero: HubSpot prints Infinity or NaN for this'); return dbl(a / b);
      case '//': if (b === 0 && !float) { this.ctx.warn('Division by zero'); return undef(''); } return wrap(Math.floor(a / b));
      // Java remainder: the sign follows the dividend (-7 % 3 is -1).
      case '%': if (b === 0 && !float) { this.ctx.warn('Modulo by zero'); return undef(''); } return wrap(a % b);
      // Jinjava casts a whole-number power to a long: it truncates (2 ** -1 is 0) and saturates at Long.MAX_VALUE.
      case '**': return float ? dbl(a ** b) : Math.max(Math.min(Math.trunc(a ** b), 2 ** 63 - 1), -(2 ** 63));
    }
    return undef('');
  }

  /**
   * A cycle value's variable, as Jinjava's retraceVariable finds it: a name,
   * then attributes or list indexes after dots (d.k, l.0). null when it isn't
   * there or is none.
   */
  cycleLookup(raw: string): unknown {
    const [name, ...chain] = raw.split('.');
    let v: unknown = this.ctx.resolve(name);
    for (const part of chain) {
      if (isNone(v)) return null;
      v = Array.isArray(v) && /^\d+$/.test(part) ? (Number(part) < v.length ? v[Number(part)] : null) : this.getAttr(v, part);
    }
    return isNone(v) ? null : v;
  }

  /**
   * A cycle value as text (Jinjava's resolveString): quoted text without its
   * quotes, else the variable's value, else the value as written. A value
   * that opens a quote it doesn't close fails, and blanks the page.
   */
  cycleText(raw: string): string {
    if (!raw.trim()) return '';
    const q = raw[0];
    if (q === '"' || q === "'") {
      if (!raw.endsWith(q)) throw new FatalWhenRun(`"cycle" value ${raw} has unbalanced quotes (Unbalanced quotes)`);
      // Jinjava's isExpressionQuoted: the same quote unescaped inside ('a'b'c'),
      // or a lone quote, leaves the value as written.
      if (raw.length === 1 || /^(?:[^\\]|\\.)*$/s.test(raw.slice(1, -1)) === false || raw.slice(1, -1).replace(/\\./gs, '').includes(q)) return raw.trim();
      return raw.slice(1, -1).replace(/\\"/g, '"').replace(/\\'/g, "'").replace(/\\\\/g, '\\');
    }
    const v = this.cycleLookup(raw);
    return v === null ? raw : toStr(v);
  }

  /** `forCall` is true when the attribute is about to be called, e.g. `list.append(x)`. */
  getAttr(obj: unknown, name: string, forCall = false): unknown {
    if (isUndefined(obj) || obj === null) return undef(name);
    if (isJavaBean(obj)) name = beanPropertyName(name);
    // A method call beats a key of the same name: {"items": 1}.items() is the
    // method, as in Jinjava (f_dict_method_vs_key).
    if (forCall && (obj instanceof Map || isDict(obj))) {
      const m = builtinMethod(obj, name);
      if (m) return m;
    }
    if (obj instanceof Map) {
      if (obj.has(name)) return obj.get(name);
    } else if (isDict(obj)) {
      // Only a dict's own keys: inherited members (__proto__, constructor,
      // toString, ...) must never be reachable, let alone mutable, from a template.
      if (hasOwn(obj as object, name)) {
        const v = (obj as Record<string, unknown>)[name];
        if (typeof v === 'function' && !(v as Callable)[MACRO]) return (v as Function).bind(obj);
        return v;
      }
    }
    if (Array.isArray(obj)) {
      const extra = (obj as { [LIST_ATTRS]?: Record<string, unknown> })[LIST_ATTRS];
      if (extra && hasOwn(extra, name)) return extra[name];
    }
    const fallback = (obj as { [ATTR_FALLBACK]?: unknown })[ATTR_FALLBACK];
    if (typeof fallback === 'function') return fallback(name);
    const m = builtinMethod(obj, name);
    if (m) {
      if (forCall) return m;
      // A method referenced without calling it (e.g. "abc".length) doesn't resolve in Jinjava.
      this.ctx.warn(`Cannot resolve property "${name}" on ${typeName(obj)}; did you mean ${name}()?`);
      return undef(name);
    }
    if (obj instanceof MapEntry && (name === 'key' || name === 'value')) return obj[name];
    if (obj instanceof Date) {
      const v = dateAttr(obj, name, forCall);
      if (v !== undefined) return v;
    }
    // Missing dict keys are silent; a missing property on anything else is a Jinjava warning.
    if (!isDict(obj) && !(obj instanceof Map)) this.ctx.warn(`Cannot resolve property "${name}" on ${typeName(obj)}`);
    return undef(name);
  }

  getItem(obj: unknown, key: unknown): unknown {
    if (isUndefined(obj) || obj === null) return undef(toStr(key));
    if (isString(obj) && !Number.isNaN(toNumber(key))) {
      // Jinjava can't index a string; slicing works.
      this.ctx.warn(`Cannot resolve property "${toStr(key)}" on a string; HubL can't index strings, so use a slice such as s[${toStr(key)}:${Math.trunc(toNumber(key)) + 1}]`);
      return undef(toStr(key));
    }
    if (Array.isArray(obj)) {
      const seq = obj;
      let i = toNumber(key);
      if (Number.isNaN(i)) return this.getAttr(obj, toStr(key));
      i = Math.trunc(i);
      if (i < 0) i += seq.length;
      return i >= 0 && i < seq.length ? seq[i] : undef(toStr(key));
    }
    return this.getAttr(obj, toStr(key));
  }

  slice(obj: unknown, start: unknown, stop: unknown, step: unknown): unknown {
    const isStr = isString(obj);
    // Strings slice by UTF-16 code unit, as in Java ("😀"[0:1] is half an emoji, printed as "?").
    const seq = isStr ? str(obj).split('') : toList(obj);
    const n = seq.length;
    const st = isUndefined(step) || step === null ? 1 : toNumber(step);
    if (st === 0) { this.ctx.warn('Slice step cannot be zero'); return isStr ? '' : []; }
    const norm = (v: unknown, def: number) => {
      if (isUndefined(v) || v === null) return def;
      let x = Math.trunc(toNumber(v));
      if (x < 0) x += n;
      return st > 0 ? Math.min(Math.max(x, 0), n) : Math.min(Math.max(x, -1), n - 1);
    };
    const a = norm(start, st > 0 ? 0 : n - 1);
    const b = norm(stop, st > 0 ? n : -1);
    const out: unknown[] = [];
    if (st > 0) for (let i = a; i < b; i += st) out.push(seq[i]);
    else for (let i = a; i > b; i += st) out.push(seq[i]);
    return isStr ? out.join('') : out;
  }

  call(e: Extract<Expr, { type: 'Call' }>): unknown {
    const fn = e.callee.type === 'Attr' ? this.getAttr(this.eval(e.callee.object), e.callee.name, true)
      : e.callee.type === 'Name' ? this.ctx.resolve(e.callee.name, true) : this.eval(e.callee);
    const args = e.args.map((a) => this.eval(a));
    const kwargs: Record<string, unknown> = {};
    for (const [k, v] of e.kwargs) setOwn(kwargs, k, this.eval(v));
    if (typeof fn !== 'function') {
      const label = e.callee.type === 'Name' ? e.callee.name : e.callee.type === 'Attr' ? e.callee.name : 'expression';
      this.ctx.warn(`"${label}" is not callable`);
      return undef(label);
    }
    if (e.kwargs.length) args.push(new Kwargs(kwargs));
    try {
      return (fn as (...a: unknown[]) => unknown).call(this.ctx, ...args);
    } catch (err) {
      if (err instanceof TemplateError || err instanceof ExpressionAbort || err instanceof PageFatal) throw err;
      this.ctx.warn(`Error calling "${e.callee.type === 'Name' ? e.callee.name : 'function'}": ${(err as Error).message}`);
      return undef('');
    }
  }
}

function isNumericLike(v: unknown): boolean {
  return typeof v === 'number' || (isString(v) && str(v).trim() !== '' && !Number.isNaN(Number(str(v))));
}

function typeName(v: unknown): string {
  if (isUndefined(v)) return 'undefined';
  if (v === null) return 'none';
  if (Array.isArray(v)) return 'list';
  if (isDict(v)) return 'dict';
  if (isString(v)) return 'string';
  if (v instanceof JDouble) return 'number';
  return typeof v;
}

export interface RenderResult {
  output: string;
  warnings: RenderWarning[];
  /** Data that extensions stored during the render (e.g. collected CSS/JS). */
  extras: Map<string, unknown>;
}

export class Template {
  readonly env: Environment;
  readonly ast: TemplateAST;
  constructor(env: Environment, ast: TemplateAST) {
    this.env = env;
    this.ast = ast;
  }

  render(vars: Record<string, unknown> = {}): string {
    return this.renderWithDetails(vars).output;
  }

  renderWithDetails(vars: Record<string, unknown> = {}, setup?: (ctx: RenderContext) => void): RenderResult {
    const ctx = new RenderContext(this.env, this.ast.name, new Scope(null, vars));
    setup?.(ctx);
    const out: string[] = [];
    try {
      new Renderer(ctx).renderTemplate(this.ast, out);
    } catch (e) {
      if (e instanceof FatalWhenRun) {
        ctx.warn(`${e.message}. HubSpot renders nothing at all for a page with this error`);
        return { output: '', warnings: ctx.warnings, extras: ctx.extras };
      }
      if (!(e instanceof PageFatal)) throw e;
      // HubSpot serves an empty page for these, so we render nothing too.
      for (const f of e.ast.fatal ?? []) {
        ctx.template = e.ast.name;
        ctx.warn(`${f.message}. HubSpot renders nothing at all for a page with this error`, f.line);
      }
      return { output: '', warnings: ctx.warnings, extras: ctx.extras };
    }
    let output = out.join('');
    for (const finish of this.env.finishers) output = finish(output, ctx);
    // Java strings are UTF-16; half of a surrogate pair is written to the page as "?".
    return { output: replaceLoneSurrogates(output), warnings: ctx.warnings, extras: ctx.extras };
  }
}

export class Environment {
  readonly options: EnvironmentOptions;
  readonly filters = new Map<string, Filter>();
  readonly tests = new Map<string, Test>();
  readonly tags = new Map<string, ExtensionTag>();
  /** Run on a page's finished output, in order (for content that depends on the whole page). */
  readonly finishers: Array<(output: string, ctx: RenderContext) => string> = [];
  /** Run on each template as it's parsed, in order (see addTemplateTransform). */
  readonly templateTransforms: Array<(ast: TemplateAST, from: 'file' | 'string') => TemplateAST> = [];
  globals: Record<string, unknown> = {};
  loader?: Loader;
  private cache = new Map<string, TemplateAST>();

  constructor(options: EnvironmentOptions = {}) {
    this.options = options;
    this.loader = options.loader;
    for (const [k, v] of Object.entries(defaultFilters)) this.filters.set(k, v);
    for (const [k, v] of Object.entries(defaultTests)) this.tests.set(k, v);
    Object.assign(this.globals, defaultGlobals);
  }

  addFilter(name: string, f: Filter): this { this.filters.set(name, f); return this; }
  addTest(name: string, t: Test): this { this.tests.set(name, t); return this; }
  addGlobal(name: string, v: unknown): this { this.globals[name] = v; return this; }
  /** A global computed from the render context the first time a render uses it. */
  addLazyGlobal(name: string, compute: (ctx: RenderContext) => unknown): this { this.globals[name] = new LazyGlobal(compute); return this; }
  addFinisher(fn: (output: string, ctx: RenderContext) => string): this { this.finishers.push(fn); return this; }
  addTag(name: string, tag: ExtensionTag): this { this.tags.set(name, tag); this.cache.clear(); return this; }
  /** Change each template's AST after parsing, for a page, an include, an extended or imported template alike. */
  /** `from` says whether the template came from a file (the loader) or a string (fromString, |render, a printed value rendered again). */
  addTemplateTransform(fn: (ast: TemplateAST, from: 'file' | 'string') => TemplateAST): this { this.templateTransforms.push(fn); this.cache.clear(); return this; }

  private transform<T extends TemplateAST>(ast: T, from: 'file' | 'string'): T {
    let out: TemplateAST = ast;
    for (const fn of this.templateTransforms) out = fn(out, from);
    return out as T;
  }

  private parseOpts() {
    const extensionTags = new Map<string, ExtensionTagSpec>();
    for (const [k, v] of this.tags) extensionTags.set(k, { hasBody: v.hasBody, rawArgs: v.rawArgs });
    return { trimBlocks: this.options.trimBlocks, lstripBlocks: this.options.lstripBlocks, extensionTags };
  }

  parseString(src: string, name = '<string>'): TemplateAST {
    return this.transform(parse(src, name, this.parseOpts()), 'string');
  }

  fromString(src: string, name = '<string>'): Template {
    return new Template(this, this.parseString(src, name));
  }

  renderString(src: string, vars: Record<string, unknown> = {}): string {
    return this.fromString(src).render(vars);
  }

  loadAST(name: string, from?: string): TemplateAST {
    if (!this.loader) throw new TemplateNotFoundError(`No loader configured; cannot load "${name}"`);
    const resolved = this.loader.resolve(name, from);
    if (!resolved) throw new TemplateNotFoundError(`Template not found: "${name}"`, undefined, from);
    const cached = this.cache.get(resolved.name);
    if (cached && (!resolved.mtime || (cached as TemplateAST & { mtime?: number }).mtime === resolved.mtime)) return cached;
    const ast = this.transform(parse(resolved.load(), resolved.name, this.parseOpts()) as TemplateAST & { mtime?: number }, 'file');
    ast.mtime = resolved.mtime;
    this.cache.set(resolved.name, ast);
    return ast;
  }

  getTemplate(name: string, from?: string): Template {
    return new Template(this, this.loadAST(name, from));
  }

  clearCache(): void { this.cache.clear(); }
}

export { markSafe, length };

/** A date's strftime() method, and its parts (see datePart). */
function dateAttr(d: Date, name: string, forCall: boolean): unknown {
  if (Number.isNaN(d.getTime())) return undefined;
  if (name === 'strftime' && forCall) {
    if (d instanceof ZonedDate && d.java) {
      return function (this: RenderContext) {
        this.warn('today() is a ZonedDateTime, which has no strftime(); HubSpot won\'t save a template that calls it. Use |datetimeformat("%Y-%m-%d") instead');
        return undefined;
      };
    }
    return (fmt: unknown) => strftime(d, toStr(fmt ?? ''), ownZone(d));
  }
  return datePart(d, name);
}
