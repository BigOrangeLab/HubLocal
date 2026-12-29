// SPDX-License-Identifier: GPL-3.0-or-later

import type { Expr, Node, MacroParam, TemplateAST } from './ast.ts';
import { lex, type ExprToken, type Segment, type LexOptions } from './lexer.ts';
import { TemplateSyntaxError } from './errors.ts';
import { dbl } from './runtime.ts';

export interface ExtensionTagSpec {
  /** true if the tag wraps a body closed by `end_<name>` or `end<name>`. */
  hasBody: boolean;
  /**
   * true to skip expression parsing and hand the tag the raw text after its
   * name (TagCall.raw), for tags whose arguments aren't HubL expressions.
   */
  rawArgs?: boolean;
}

export interface ParseOptions extends LexOptions {
  extensionTags?: Map<string, ExtensionTagSpec>;
}

// Names that end an expression instead of being consumed by it.
const RESERVED = new Set(['and', 'or', 'not', 'in', 'is', 'if', 'else', 'elif', 'as', 'import', 'with', 'without', 'context', 'recursive', 'ignore', 'missing']);

/** Expression parser over a token list from one tag/output. */
export class ExprParser {
  toks: ExprToken[];
  i = 0;
  line: number;
  template?: string;

  constructor(toks: ExprToken[], line: number, template?: string) {
    this.toks = toks;
    this.line = line;
    this.template = template;
  }

  err(msg: string): never {
    throw new TemplateSyntaxError(msg, this.line, this.template);
  }

  /** The lexer marks a character it couldn't read with an error token; reaching it is a syntax error. */
  private check(t: ExprToken | undefined): ExprToken | undefined {
    if (t && t.type === 'error') this.err(t.value);
    return t;
  }
  peek(offset = 0): ExprToken | undefined { return this.check(this.toks[this.i + offset]); }
  atEnd(): boolean { return this.i >= this.toks.length; }
  next(): ExprToken {
    const t = this.check(this.toks[this.i++]);
    if (!t) this.err('Unexpected end of expression');
    return t;
  }
  isOp(v: string, offset = 0): boolean { const t = this.peek(offset); return !!t && t.type === 'op' && t.value === v; }
  isName(v?: string, offset = 0): boolean { const t = this.peek(offset); return !!t && t.type === 'name' && (v === undefined || t.value === v); }
  skipOp(v: string): boolean { if (this.isOp(v)) { this.i++; return true; } return false; }
  skipName(v: string): boolean { if (this.isName(v)) { this.i++; return true; } return false; }
  expectOp(v: string): void { if (!this.skipOp(v)) this.err(`Expected "${v}"${this.peek() ? ` but found "${this.peek()!.value}"` : ''}`); }
  expectName(v?: string): string {
    const t = this.peek();
    if (!t || t.type !== 'name' || (v !== undefined && t.value !== v)) this.err(`Expected ${v ? `"${v}"` : 'a name'}${t ? ` but found "${t.value}"` : ''}`);
    this.i++;
    return t.value;
  }
  expectEnd(): void { if (!this.atEnd()) this.err(`Unexpected "${this.peek()!.value}"`); }

  /**
   * Whether Jinjava reads the parentheses just opened as a tuple. It looks
   * ahead for a comma outside nested ( ) and [ ], but doesn't count { }, so a
   * dict with two keys makes one too: ({'a': 1, 'b': 2}) is a list of one dict.
   */
  looksLikeTuple(): boolean {
    let depth = 0;
    for (let i = this.i; i < this.toks.length; i++) {
      const t = this.toks[i];
      if (t.type !== 'op') continue;
      if (t.value === '(' || t.value === '[') depth++;
      else if (depth === 0 && t.value === ')') return false;
      else if (depth > 0 && (t.value === ')' || t.value === ']')) depth--;
      else if (depth === 0 && t.value === ',') return true;
    }
    return false;
  }

  /** Full expression including an unparenthesised tuple: `a, b`. */
  parseTupleOrExpr(): Expr {
    const first = this.parseExpr();
    if (!this.isOp(',')) return first;
    const items = [first];
    while (this.skipOp(',')) {
      if (this.atEnd()) break;
      items.push(this.parseExpr());
    }
    return { type: 'Tuple', items };
  }

  parseExpr(): Expr {
    return this.parseConditional();
  }

  parseConditional(): Expr {
    let expr = this.parseOr();
    for (;;) {
      if (this.skipName('if')) {
        const test = this.parseOr();
        const elseExpr = this.skipName('else') ? this.parseConditional() : null;
        expr = { type: 'Cond', test, then: expr, else: elseExpr };
      } else if (this.skipOp('?')) {
        // JUEL-style ternary, which Jinjava also accepts
        const then = this.parseConditional();
        this.expectOp(':');
        const elseExpr = this.parseConditional();
        expr = { type: 'Cond', test: expr, then, else: elseExpr };
      } else return expr;
    }
  }

  parseOr(): Expr {
    let left = this.parseAnd();
    while (this.skipName('or') || this.skipOp('||')) left = { type: 'Binary', op: 'or', left, right: this.parseAnd() };
    return left;
  }

  parseAnd(): Expr {
    let left = this.parseNot();
    while (this.skipName('and') || this.skipOp('&&')) left = { type: 'Binary', op: 'and', left, right: this.parseNot() };
    return left;
  }

  parseNot(): Expr {
    // In Jinjava `not` is a unary operator (as in JUEL), so `not a == b`
    // means `(not a) == b`. It is handled in parseUnary.
    return this.parseCompare();
  }

  parseCompare(): Expr {
    const first = this.parseConcat();
    const ops: Array<[string, Expr]> = [];
    for (;;) {
      const t = this.peek();
      if (!t) break;
      if (t.type === 'op' && ['==', '!=', '<', '>', '<=', '>='].includes(t.value)) {
        this.i++;
        ops.push([t.value, this.parseConcat()]);
      } else if (t.type === 'name' && ['eq', 'ne', 'lt', 'gt', 'le', 'ge'].includes(t.value) && this.peek(1) && !this.isOp(')', 1)) {
        // JUEL word operators
        this.i++;
        const map: Record<string, string> = { eq: '==', ne: '!=', lt: '<', gt: '>', le: '<=', ge: '>=' };
        ops.push([map[t.value], this.parseConcat()]);
      } else if (this.isName('in')) {
        this.i++;
        ops.push(['in', this.parseConcat()]);
      } else if (this.isName('not') && this.isName('in', 1)) {
        this.i += 2;
        ops.push(['notin', this.parseConcat()]);
      } else break;
    }
    if (ops.length > 1) this.err('Chained comparisons (a < b < c) are not supported by HubL; use "and"');
    return ops.length ? { type: 'Compare', first, ops } : first;
  }

  parseConcat(): Expr {
    let left = this.parseAdd();
    while (this.skipOp('~')) left = { type: 'Binary', op: '~', left, right: this.parseAdd() };
    return left;
  }

  parseAdd(): Expr {
    let left = this.parseMul();
    for (;;) {
      if (this.isOp('+') || this.isOp('-')) {
        const op = this.next().value;
        left = { type: 'Binary', op, left, right: this.parseMul() };
      } else return left;
    }
  }

  parseMul(): Expr {
    let left = this.parsePow();
    for (;;) {
      if (this.isOp('*') || this.isOp('/') || this.isOp('//') || this.isOp('%')) {
        const op = this.next().value;
        left = { type: 'Binary', op, left, right: this.parsePow() };
      } else if (this.isName('div') || this.isName('mod')) {
        const op = this.next().value === 'div' ? '/' : '%';
        left = { type: 'Binary', op, left, right: this.parsePow() };
      } else return left;
    }
  }

  parsePow(): Expr {
    let left = this.parseUnary();
    while (this.skipOp('**')) left = { type: 'Binary', op: '**', left, right: this.parseUnary() };
    return left;
  }

  parseUnary(withFilters = true): Expr {
    let expr: Expr;
    if (this.isName('not') || this.isOp('!')) {
      this.i++;
      return { type: 'Unary', op: 'not', operand: this.parseUnary(true) };
    }
    if (this.isOp('-') || this.isOp('+')) {
      // Filters bind tighter than unary minus in Jinjava: -2|abs is -(2|abs), which is -2.
      const op = this.next().value as '-' | '+';
      return { type: 'Unary', op, operand: this.parseUnary(true) };
    } else {
      expr = this.parsePostfix(this.parsePrimary());
    }
    return withFilters ? this.parseFilters(expr) : expr;
  }

  parseFilters(expr: Expr): Expr {
    let filtered = false;
    for (;;) {
      if (this.skipOp('|')) {
        const name = this.expectName();
        const { args, kwargs } = this.isOp('(') ? this.parseCallArgs() : { args: [], kwargs: [] };
        expr = { type: 'Filter', value: expr, name, args, kwargs };
        filtered = true;
      } else if (this.isName('is')) {
        // Jinjava can't parse a test straight after a filter (x|lower is string
        // is a syntax error, so an if takes its else branch); (x|lower) is fine.
        if (filtered) this.err('A test can\'t follow a filter: HubSpot fails to parse "x|filter is test" (an if takes its else branch). Put the filtered value in parentheses, (x|filter) is test, or set it into a variable first');
        this.i++;
        const negated = this.skipName('not');
        // The comparison tests have symbol names too: x is == 2, x is >(2).
        const symbol = ['==', '!=', '<=', '>=', '<', '>'].find((o) => this.isOp(o));
        if (symbol) this.i++;
        const name = symbol ?? this.expectName();
        if (name === 'null') this.err('"null" isn\'t a test in HubL; use "is none"');
        const args: Expr[] = [];
        if (this.isOp('(')) {
          args.push(...this.parseCallArgs().args);
        } else if (this.startsPrimary()) {
          args.push(this.parsePostfix(this.parsePrimary()));
        }
        expr = { type: 'Test', value: expr, name, args, negated };
      } else return expr;
    }
  }

  startsPrimary(): boolean {
    const t = this.peek();
    if (!t) return false;
    if (t.type === 'string' || t.type === 'number') return true;
    if (t.type === 'name') return !RESERVED.has(t.value);
    if (t.type === 'op') return t.value === '[' || t.value === '{' || (t.value === '-' && this.peek(1)?.type === 'number');
    return false;
  }

  parsePrimary(): Expr {
    const t = this.next();
    switch (t.type) {
      case 'string': {
        // adjacent string literals concatenate
        let value = t.value;
        while (this.peek()?.type === 'string') value += this.next().value;
        return { type: 'Literal', value };
      }
      case 'number':
        // 1.0 is a float in Jinjava and renders as "1.0"
        return { type: 'Literal', value: /[.eE]/.test(t.value) ? dbl(Number(t.value)) : Number(t.value) };
      case 'name': {
        switch (t.value) {
          case 'true': case 'True': return { type: 'Literal', value: true };
          case 'false': case 'False': return { type: 'Literal', value: false };
          case 'none': case 'None': case 'null': return { type: 'Literal', value: null };
        }
        return { type: 'Name', name: t.value };
      }
      case 'op': {
        if (t.value === '(') {
          if (this.skipOp(')')) return { type: 'Tuple', items: [] };
          const tuple = this.looksLikeTuple();
          const e = this.parseExpr();
          if (this.isOp(',')) {
            const items = [e];
            while (this.skipOp(',')) {
              if (this.isOp(')')) break;
              items.push(this.parseExpr());
            }
            this.expectOp(')');
            return { type: 'Tuple', items };
          }
          this.expectOp(')');
          return tuple ? { type: 'Tuple', items: [e], accidental: true } : e;
        }
        if (t.value === '[') {
          const items: Expr[] = [];
          while (!this.isOp(']')) {
            items.push(this.parseExpr());
            if (!this.skipOp(',')) break;
          }
          this.expectOp(']');
          return { type: 'List', items };
        }
        if (t.value === '{') {
          const entries: Array<[Expr, Expr]> = [];
          while (!this.isOp('}')) {
            // HubL/Jinjava accept bare identifiers as string keys: {name: "x"}
            let key: Expr;
            if (this.peek()?.type === 'name' && this.isOp(':', 1)) key = { type: 'Literal', value: this.next().value };
            else key = this.parseExpr();
            this.expectOp(':');
            entries.push([key, this.parseExpr()]);
            if (!this.skipOp(',')) break;
          }
          this.expectOp('}');
          return { type: 'Dict', entries };
        }
      }
    }
    this.err(`Unexpected "${t.value}"`);
  }

  parsePostfix(expr: Expr): Expr {
    for (;;) {
      if (this.skipOp('.')) {
        const t = this.next();
        if (t.type === 'name') expr = { type: 'Attr', object: expr, name: t.value };
        else if (t.type === 'number') this.err(`"${t.value}" is not a valid attribute; use [${t.value}]`);
        else this.err(`Unexpected "${t.value}" after "."`);
      } else if (this.isOp('[')) {
        this.i++;
        let start: Expr | null = null;
        if (this.isOp(':') && this.isOp(':', 1)) this.err('Slice steps ([::c]) are not supported by HubL');
        if (!this.isOp(':')) start = this.parseExpr();
        if (this.skipOp(':')) {
          const stop = this.isOp(':') || this.isOp(']') ? null : this.parseExpr();
          const step: Expr | null = null;
          if (this.isOp(':')) this.err('Slice steps ([a:b:c]) are not supported by HubL');
          this.expectOp(']');
          expr = { type: 'Slice', object: expr, start, stop, step };
        } else {
          this.expectOp(']');
          expr = { type: 'Item', object: expr, index: start! };
        }
      } else if (this.isOp('(')) {
        const { args, kwargs } = this.parseCallArgs();
        expr = { type: 'Call', callee: expr, args, kwargs };
      } else return expr;
    }
  }

  parseCallArgs(): { args: Expr[]; kwargs: Array<[string, Expr]> } {
    this.expectOp('(');
    const args: Expr[] = [];
    const kwargs: Array<[string, Expr]> = [];
    while (!this.isOp(')')) {
      if (this.peek()?.type === 'name' && this.isOp('=', 1)) {
        const k = this.next().value;
        this.i++;
        kwargs.push([k, this.parseExpr()]);
      } else {
        args.push(this.parseExpr());
      }
      if (!this.skipOp(',')) break;
    }
    this.expectOp(')');
    return { args, kwargs };
  }

  /** Comma-separated names, as used by for-loop targets and multi-set. */
  parseNameList(): string[] {
    const names = [this.expectName()];
    while (this.skipOp(',')) names.push(this.expectName());
    return names;
  }

  /** Names for `set`, where `ns.attr` may target an attribute of a namespace(). */
  parseSetTargets(): string[] {
    const one = () => { const n = this.expectName(); return this.skipOp('.') ? `${n}.${this.expectName()}` : n; };
    const names = [one()];
    while (this.skipOp(',')) names.push(one());
    return names;
  }

  parseMacroParams(): MacroParam[] {
    const params: MacroParam[] = [];
    if (!this.skipOp('(')) return params;
    while (!this.isOp(')')) {
      const name = this.expectName();
      const def = this.skipOp('=') ? this.parseDefault() : null;
      params.push({ name, default: def });
      if (!this.skipOp(',')) break;
    }
    this.expectOp(')');
    return params;
  }

  /**
   * A macro parameter's default. Jinjava parses each default on its own, so a
   * syntax error in one leaves that default empty (an Error node, which warns)
   * and the other parameters still work: skip to the next top-level , or ).
   */
  parseDefault(): Expr {
    const start = this.i;
    try { return this.parseExpr(); } catch (e) {
      if (!(e instanceof TemplateSyntaxError)) throw e;
      this.i = start;
      let depth = 0;
      for (let t = this.peek(); t; t = this.peek()) {
        if (t.type === 'op' && '([{'.includes(t.value)) depth++;
        else if (t.type === 'op' && ')]}'.includes(t.value)) { if (depth === 0) break; depth--; }
        else if (depth === 0 && this.isOp(',')) break;
        this.i++;
      }
      return { type: 'Error', message: e.detail };
    }
  }

  /** `tag "a" b=1 c` style arguments, used for extension tags like HubL's module tag. */
  parseTagArgs(): { args: Expr[]; kwargs: Array<[string, Expr]> } {
    const args: Expr[] = [];
    const kwargs: Array<[string, Expr]> = [];
    while (!this.atEnd()) {
      if (this.peek()?.type === 'name' && this.isOp('=', 1)) {
        const k = this.next().value;
        this.i++;
        kwargs.push([k, this.parseExpr()]);
      } else {
        args.push(this.parseExpr());
      }
      this.skipOp(',');
    }
    return { args, kwargs };
  }
}

type TagSeg = Extract<Segment, { kind: 'tag' }>;

/**
 * Jinjava's HelperStringTokenizer: split on whitespace (and commas, with
 * `commas`) outside quotes; a backslash escapes a quote. Empty parts are
 * skipped.
 */
function helperTokens(text: string, commas = false): string[] {
  const out: string[] = [];
  let cur = '', quote = '', escaped = false;
  for (const c of text) {
    if ((c === '"' || c === "'") && !escaped) {
      if (!quote) quote = c; else if (quote === c) quote = '';
    }
    escaped = c === '\\' && !escaped;
    if (!quote && (/\s/.test(c) || (commas && c === ','))) { if (cur) out.push(cur); cur = ''; continue; }
    cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

/** Statement parser over the lexed segment list. */
export class Parser {
  segs: Segment[];
  i = 0;
  template: string;
  extensionTags: Map<string, ExtensionTagSpec>;
  /** How many `for` bodies enclose the tag being parsed (for break and continue). */

  constructor(segs: Segment[], template: string, extensionTags?: Map<string, ExtensionTagSpec>) {
    this.segs = segs;
    this.template = template;
    this.extensionTags = extensionTags ?? new Map();
  }

  err(msg: string, line?: number): never {
    throw new TemplateSyntaxError(msg, line, this.template);
  }

  expr(seg: { tokens: ExprToken[]; line: number }): ExprParser {
    return new ExprParser(seg.tokens, seg.line, this.template);
  }

  /**
   * Parse an expression, turning a syntax error into an Error node. Jinjava
   * reports bad expressions and keeps rendering, so one typo doesn't blank a page.
   */
  safe(fn: () => Expr): Expr {
    try { return fn(); } catch (e) {
      if (e instanceof TemplateSyntaxError) return { type: 'Error', message: e.detail };
      throw e;
    }
  }

  /** Errors that blank the whole page on HubSpot; see TemplateAST.fatal. */
  readonly fatal: Array<{ message: string; line: number }> = [];

  /** Like safe(), but a syntax error is recorded as page-fatal instead of becoming an Error node. */
  fatalOnError(fn: () => Expr, line: number): Expr {
    const e = this.safe(fn);
    if (e.type !== 'Error') return e;
    this.fatal.push({ message: e.message, line });
    return { type: 'Literal', value: null };
  }

  /** Does a tag name match one of the end names? Accepts both `endfor` and `end_for`. */
  static matches(name: string, wanted: string[]): string | undefined {
    for (const w of wanted) {
      if (name === w) return w;
      if (w.startsWith('end') && name === 'end_' + w.slice(3)) return w;
      if (w.startsWith('end_') && name === 'end' + w.slice(4)) return w;
    }
    return undefined;
  }

  /** Parse nodes until one of `until` tags; returns the nodes and the stopping tag. */
  parseBody(until: string[], openLine?: number, openName?: string): { body: Node[]; end: TagSeg | null } {
    const body: Node[] = [];
    while (this.i < this.segs.length) {
      const seg = this.segs[this.i];
      if (seg.kind === 'tag' && Parser.matches(seg.name, until)) {
        this.i++;
        return { body, end: seg };
      }
      this.i++;
      const node = this.parseSegment(seg);
      if (node) body.push(node);
    }
    if (until.length) this.err(`Unclosed "${openName}" tag; expected ${until.map((u) => `"${u}"`).join(' or ')}`, openLine);
    return { body, end: null };
  }

  parseSegment(seg: Segment): Node | null {
    if (seg.kind === 'text') return { type: 'Text', value: seg.value };
    if (seg.kind === 'output') {
      const p = this.expr(seg);
      if (p.atEnd()) return null;
      // Jinjava drops a leading "-" in {{ -x }} (it reads it as whitespace control).
      let warn: string | undefined;
      const expr = this.safe(() => {
        if (p.isOp('-')) { p.i++; warn = `HubL ignores the leading "-" in "${seg.source}"; wrap it in parentheses or use 0 - x`; }
        const e = p.parseTupleOrExpr();
        p.expectEnd();
        return e;
      });
      return { type: 'Output', expr, line: seg.line, warn, image: seg.source };
    }
    return this.parseTag(seg);
  }

  parseTag(seg: TagSeg): Node | null {
    const p = this.expr(seg);
    const line = seg.line;
    switch (seg.name) {
      case 'if':
      case 'unless': {
        const test = this.safe(() => { const e = p.parseExpr(); p.expectEnd(); return e; });
        const endName = seg.name === 'if' ? 'endif' : 'endunless';
        const branches: Array<{ test: Expr; body: Node[] }> = [];
        let elseBody: Node[] | null = null;
        let cur = this.parseBody(['elif', 'elseif', 'else', endName], line, seg.name);
        branches.push({ test, body: cur.body });
        for (;;) {
          const end = cur.end!;
          if (Parser.matches(end.name, [endName])) break;
          if (end.name === 'else') {
            const ep = this.expr(end);
            if (ep.isName('if')) {
              // "else if" is accepted by Jinjava
              ep.i++;
              const t = this.safe(() => ep.parseExpr());
              cur = this.parseBody(['elif', 'elseif', 'else', endName], end.line, seg.name);
              branches.push({ test: t, body: cur.body });
              continue;
            }
            const rest = this.parseBody([endName], end.line, seg.name);
            elseBody = rest.body;
            break;
          }
          const ep = this.expr(end);
          const t = this.safe(() => { const e = ep.parseExpr(); ep.expectEnd(); return e; });
          cur = this.parseBody(['elif', 'elseif', 'else', endName], end.line, seg.name);
          branches.push({ test: t, body: cur.body });
        }
        return { type: 'If', branches, else: elseBody, line, ...(seg.name === 'unless' ? { unless: true } : {}) };
      }

      case 'for': {
        // Jinjava has no `for ... if` filter and no `for ... else`. A trailing
        // `if` parses as an inline-if expression and an `else` is an unknown
        // tag inside the body, which is exactly how HubSpot behaves.
        let targets: string[] = [];
        const iter = this.safe(() => {
          targets = p.parseNameList();
          p.expectName('in');
          const e = p.parseExpr();
          p.expectEnd();
          return e;
        });
        const r = this.parseBody(['endfor'], line, 'for');
        return { type: 'For', targets, iter, body: r.body, line };
      }

      case 'break':
      case 'continue': {
        p.expectEnd();
        // Whether it's inside a loop is checked when it renders (a macro may be called from one).
        return { type: seg.name === 'break' ? 'Break' : 'Continue', line };
      }

      case 'set': {
        const targets = p.parseSetTargets();
        if (p.atEnd() || p.isOp('|')) {
          if (targets.length !== 1) this.err('Block set takes exactly one name', line);
          let filters: Expr | null = null;
          if (p.isOp('|')) filters = p.parseFilters({ type: 'Name', name: '__block__' });
          const r = this.parseBody(['endset'], line, 'set');
          return { type: 'SetBlock', target: targets[0], filters, body: r.body, line };
        }
        p.expectOp('=');
        const value = this.safe(() => {
          const e = p.parseTupleOrExpr();
          p.expectEnd();
          return e;
        });
        if (targets.length > 1 && value.type !== 'Error' && (value.type !== 'Tuple' || value.items.length !== targets.length)) {
          this.fatalOnError(() => p.err(`"set" declares ${targets.length} variables but assigns ${value.type === 'Tuple' ? value.items.length : 1} value(s)`), line);
          return { type: 'Set', targets, value: { type: 'Literal', value: null }, line };
        }
        return { type: 'Set', targets, value, line };
      }

      case 'macro': {
        const name = p.expectName();
        const params = p.parseMacroParams();
        p.expectEnd();
        const r = this.parseBody(['endmacro'], line, 'macro');
        return { type: 'Macro', name, params, body: r.body, line };
      }

      case 'call': {
        const call = this.safe(() => {
          const e = p.parseExpr();
          p.expectEnd();
          if (e.type !== 'Call') p.err('"call" needs a macro call, e.g. {% call my_macro() %}');
          return e;
        });
        const r = this.parseBody(['endcall'], line, 'call');
        return { type: 'CallBlock', call, body: r.body, line };
      }

      case 'include': {
        const template = p.parseExpr();
        let ignoreMissing = false;
        let withContext = true;
        while (!p.atEnd()) {
          if (p.skipName('ignore')) { p.expectName('missing'); ignoreMissing = true; }
          else if (p.skipName('with')) { p.expectName('context'); withContext = true; }
          else if (p.skipName('without')) { p.expectName('context'); withContext = false; }
          else p.err(`Unexpected "${p.peek()!.value}" in include`);
        }
        return { type: 'Include', template, ignoreMissing, withContext, line };
      }

      case 'import': {
        const template = p.parseExpr();
        // With no "as", Jinjava puts the file's macros and variables in the current scope.
        const alias = p.skipName('as') ? p.expectName() : null;
        p.skipName('with') || p.skipName('without');
        p.skipName('context');
        return { type: 'Import', template, alias, line };
      }

      case 'from': {
        const template = p.parseExpr();
        p.expectName('import');
        const names: Array<[string, string]> = [];
        do {
          if (p.isName('with') || p.isName('without')) break;
          const n = p.expectName();
          const alias = p.skipName('as') ? p.expectName() : n;
          names.push([n, alias]);
        } while (p.skipOp(','));
        p.skipName('with') || p.skipName('without');
        p.skipName('context');
        return { type: 'FromImport', template, names, line };
      }

      case 'extends': {
        const template = p.parseExpr();
        p.expectEnd();
        return { type: 'Extends', template, line };
      }

      case 'block': {
        const name = p.expectName();
        p.skipName('scoped');
        const r = this.parseBody(['endblock'], line, 'block');
        return { type: 'Block', name, body: r.body, line };
      }

      case 'do': {
        const expr = this.safe(() => { const e = p.parseTupleOrExpr(); p.expectEnd(); return e; });
        return { type: 'Do', expr, line };
      }

      case 'print': {
        const expr = this.safe(() => { const e = p.parseTupleOrExpr(); p.expectEnd(); return e; });
        return { type: 'Output', expr, line };
      }

      case 'cycle': {
        // Jinjava splits the tag's text on whitespace (outside quotes) and wants
        // one part ('a','b') or three ('a','b' as x). So {% cycle 'a', 'b' %},
        // with a space after the comma, is a syntax error that blanks the page.
        const helpers = helperTokens(seg.source.replace(/^\{%[-+]?\s*cycle\b/, '').replace(/[-+]?%\}$/, ''));
        if (helpers.length !== 1 && helpers.length !== 3) {
          this.fatal.push({ message: `"cycle" values must be separated by commas without spaces, as in {% cycle 'odd','even' %}`, line });
        }
        // The values aren't expressions: each is quoted text or a variable
        // name, read when the tag runs (cycle_values_* oracle cases). Jinjava
        // doesn't check the word before the alias.
        const items = helpers.length ? helperTokens(helpers[0], true) : [];
        return { type: 'Cycle', items, alias: helpers.length === 3 ? helpers[2] : null, line };
      }

      case 'autoescape': {
        const enabled = p.atEnd() ? null : p.parseExpr();
        const r = this.parseBody(['endautoescape'], line, 'autoescape');
        return { type: 'Autoescape', enabled, body: r.body, line };
      }

      case 'ifchanged': {
        // Jinjava's ifchanged watches a variable: {% ifchanged item.category %}
        const expr = p.atEnd()
          ? this.fatalOnError(() => p.err("Tag 'ifchanged' expects a variable parameter"), line)
          : this.safe(() => {
            const e = p.parseExpr();
            p.expectEnd();
            return e;
          });
        const r = this.parseBody(['endifchanged'], line, 'ifchanged');
        return { type: 'IfChanged', expr, body: r.body, line };
      }
    }

    const ext = this.extensionTags.get(seg.name);
    if (ext?.rawArgs) {
      const raw = seg.source.slice(seg.source.indexOf(seg.name) + seg.name.length).replace(/[-+]?%\}$/, '').trim();
      const body = ext.hasBody ? this.parseBody(['end_' + seg.name], line, seg.name).body : null;
      return { type: 'Extension', tag: seg.name, args: [], kwargs: [], raw, body, line };
    }
    if (ext) {
      // A bad argument is an expression-level error: the tag still renders, and
      // evaluating the Error argument produces the warning.
      let parsed: { args: Expr[]; kwargs: Array<[string, Expr]> };
      try {
        parsed = p.parseTagArgs();
      } catch (e) {
        if (!(e instanceof TemplateSyntaxError)) throw e;
        parsed = { args: [{ type: 'Error', message: e.detail }], kwargs: [] };
      }
      const { args, kwargs } = parsed;
      let body: Node[] | null = null;
      if (ext.hasBody) body = this.parseBody(['end_' + seg.name], line, seg.name).body;
      return { type: 'Extension', tag: seg.name, args, kwargs, body, line };
    }

    // Jinjava reports unknown tags (and stray end tags) as errors but keeps rendering.
    // We do the same: the renderer emits a warning and outputs nothing for this node.
    return { type: 'Extension', tag: seg.name, args: [], kwargs: [], body: null, line };
  }
}

export function parse(src: string, name = '<string>', opts: ParseOptions = {}): TemplateAST {
  const segs = lex(src, opts, name);
  const parser = new Parser(segs, name, opts.extensionTags);
  const { body } = parser.parseBody([]);
  return parser.fatal.length ? { name, body, fatal: parser.fatal } : { name, body };
}
