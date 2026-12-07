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

export function registerTemplateAnnotations(env: Environment): void {
  env.addTemplateTransform(stripTemplateAnnotation);
}
