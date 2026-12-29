// SPDX-License-Identifier: GPL-3.0-or-later

// ---- Expressions ----------------------------------------------------------

export type Expr =
  | { type: 'Literal'; value: unknown }
  | { type: 'Name'; name: string }
  | { type: 'List'; items: Expr[] }
  | { type: 'Tuple'; items: Expr[]; /** Parentheses that Jinjava only took for a tuple because of a dict's comma. */ accidental?: boolean }
  | { type: 'Dict'; entries: Array<[Expr, Expr]> }
  | { type: 'Attr'; object: Expr; name: string }
  | { type: 'Item'; object: Expr; index: Expr }
  | { type: 'Slice'; object: Expr; start: Expr | null; stop: Expr | null; step: Expr | null }
  | { type: 'Call'; callee: Expr; args: Expr[]; kwargs: Array<[string, Expr]> }
  | { type: 'Filter'; value: Expr; name: string; args: Expr[]; kwargs: Array<[string, Expr]> }
  | { type: 'Test'; value: Expr; name: string; args: Expr[]; negated: boolean }
  | { type: 'Unary'; op: 'not' | '-' | '+'; operand: Expr }
  | { type: 'Binary'; op: string; left: Expr; right: Expr }
  | { type: 'Compare'; first: Expr; ops: Array<[string, Expr]> }
  | { type: 'Cond'; test: Expr; then: Expr; else: Expr | null }
  /** An expression that failed to parse. Jinjava reports it and renders nothing, so do we. */
  | { type: 'Error'; message: string };

// ---- Statements -----------------------------------------------------------

export interface MacroParam {
  name: string;
  default: Expr | null;
}

export type Node =
  | { type: 'Text'; value: string }
  | { type: 'Output'; expr: Expr; line: number; warn?: string; image?: string }
  | { type: 'If'; branches: Array<{ test: Expr; body: Node[] }>; else: Node[] | null; line: number; unless?: boolean }
  | { type: 'For'; targets: string[]; iter: Expr; body: Node[]; line: number }
  | { type: 'Set'; targets: SetTarget[]; value: Expr; line: number }
  | { type: 'SetBlock'; target: string; filters: Expr | null; body: Node[]; line: number }
  | { type: 'Macro'; name: string; params: MacroParam[]; body: Node[]; line: number }
  | { type: 'CallBlock'; call: Expr; body: Node[]; line: number }
  | { type: 'Include'; template: Expr; ignoreMissing: boolean; withContext: boolean; line: number }
  | { type: 'Import'; template: Expr; alias: string | null; line: number }
  | { type: 'FromImport'; template: Expr; names: Array<[string, string]>; line: number }
  | { type: 'Extends'; template: Expr; line: number }
  | { type: 'Block'; name: string; body: Node[]; line: number }
  | { type: 'Do'; expr: Expr; line: number }
  /** cycle's values as written: text or variable names, not expressions (Jinjava's CycleTag). */
  | { type: 'Cycle'; items: string[]; alias: string | null; line: number }
  | { type: 'Autoescape'; enabled: Expr | null; body: Node[]; line: number }
  | { type: 'IfChanged'; expr: Expr; body: Node[]; line: number }
  | { type: 'Break'; line: number }
  | { type: 'Continue'; line: number }
  | { type: 'Extension'; tag: string; args: Expr[]; kwargs: Array<[string, Expr]>; raw?: string; body: Node[] | null; line: number };

/** `{% set x = 1 %}` targets a name. `{% set ns.y = 1 %}` targets an attribute of a namespace(), written "ns.y". */
export type SetTarget = string;

export interface TemplateAST {
  name: string;
  body: Node[];
  /**
   * Errors that make HubSpot serve an empty page instead of rendering the
   * template (for example `{% set a, b = [1, 2] %}`). The template still parses;
   * Template.render() returns "" and reports these as warnings.
   */
  fatal?: Array<{ message: string; line: number }>;
  /**
   * The text of a leading annotation comment that a template transform
   * (Environment.addTemplateTransform) removed from `body`, if any.
   */
  annotation?: string;
}
