// SPDX-License-Identifier: GPL-3.0-or-later
//
// Template annotations: the `<!-- templateType: page ... -->` comment at the
// top of a design-manager template. HubSpot reads it and leaves it, and the
// whitespace right after it, out of the page: for the page template, a
// template it extends, an included template and a global partial alike.

import type { Environment } from '../core/environment.ts';
import type { TemplateAST } from '../core/ast.ts';

/**
 * A leading `<!-- ... -->` comment, and the whitespace after it. Only plain
 * text is matched: an annotation with HubL in it (`{{ ... }}`) splits into
 * several nodes, so it isn't recognised. Real annotations hold plain text.
 */
const ANNOTATION = /^\s*<!--([\s\S]*?)-->\s*/;

/**
 * The template without its leading annotation comment, which is kept in
 * `annotation`. Only a comment with a `templateType:` line counts; any other
 * comment at the top renders as written.
 */
export function stripTemplateAnnotation(ast: TemplateAST): TemplateAST {
  const first = ast.body[0];
  if (!first || first.type !== 'Text') return ast;
  const m = ANNOTATION.exec(first.value);
  if (!m || !/(^|\n)\s*templateType\s*:/.test(m[1])) return ast;
  const rest = first.value.slice(m[0].length);
  const body = rest ? [{ type: 'Text' as const, value: rest }, ...ast.body.slice(1)] : ast.body.slice(1);
  return { ...ast, body, annotation: m[1] };
}

/**
 * The template without the whitespace at the very end of its file. A portal
 * printed included files without it: "x\n\n" as "x", "y  \n" as "y" (the
 * include_trailing_whitespace case), most likely because the design manager
 * saves files that way. Only text at the end of the file counts, not
 * whitespace inside a tag's body.
 */
export function stripTrailingWhitespace(ast: TemplateAST, from: 'file' | 'string' = 'file'): TemplateAST {
  // Only files: a string rendered as HubL (|render, a module argument, a
  // printed value rendered again) keeps its whitespace.
  if (from !== 'file') return ast;
  const last = ast.body[ast.body.length - 1];
  if (!last || last.type !== 'Text') return ast;
  const value = last.value.replace(/\s+$/, '');
  if (value === last.value) return ast;
  const body = value ? [...ast.body.slice(0, -1), { ...last, value }] : ast.body.slice(0, -1);
  return { ...ast, body };
}

export function registerTemplateAnnotations(env: Environment): void {
  env.addTemplateTransform(stripTemplateAnnotation);
  env.addTemplateTransform(stripTrailingWhitespace);
}
