// SPDX-License-Identifier: GPL-3.0-or-later
//
// {% global_partial path="..." %}: renders a template marked
// `templateType: global_partial` inside the wrapper a HubSpot page has:
//
//   <div data-global-resource-path="theme/templates/partials/header.html">...</div>
//
// The path in the attribute is the partial's path in the design manager, with
// no leading slash. HubSpot drops the template's annotation comment and the
// whitespace after it, and the whitespace at the end of the partial.

import type { Environment } from '../core/environment.ts';
import type { Node, TemplateAST } from '../core/ast.ts';
import { TemplateNotFoundError } from '../core/errors.ts';
import { joinTemplatePath } from '../core/loader.ts';
import { escapeHtml, toStr, SafeString } from '../core/runtime.ts';

/**
 * A leading `<!-- ... -->` annotation comment, and the whitespace after it.
 * Only plain text is matched: an annotation with HubL in it (`{{ ... }}`)
 * splits into several nodes, so it is left in the output and reported as
 * missing. Real annotations hold plain text.
 */
const ANNOTATION = /^\s*<!--([\s\S]*?)-->\s*/;

/**
 * The partial's body without its annotation comment, plus whether it says
 * `templateType: global_partial`. Any other leading comment is kept as written.
 */
function stripAnnotation(ast: TemplateAST): { body: Node[]; marked: boolean } {
  const first = ast.body[0];
  if (!first || first.type !== 'Text') return { body: ast.body, marked: false };
  const m = ANNOTATION.exec(first.value);
  if (!m) return { body: ast.body, marked: false };
  if (!/templateType\s*:\s*global_partial\b/.test(m[1])) return { body: ast.body, marked: false };
  const rest = first.value.slice(m[0].length);
  return { body: rest ? [{ type: 'Text', value: rest }, ...ast.body.slice(1)] : ast.body.slice(1), marked: true };
}

export function registerGlobalPartial(env: Environment): void {
  env.addTag('global_partial', {
    hasBody: false,
    render(call) {
      const { ctx } = call;
      const raw = call.kwargs.path ?? call.args[0];
      const path = raw === undefined || raw === null ? '' : toStr(raw);
      if (!path) {
        ctx.warn('global_partial needs a path: {% global_partial path="../partials/header.html" %}', call.line);
        return '';
      }
      let ast: TemplateAST;
      try {
        ast = ctx.env.loadAST(path, ctx.template);
      } catch (e) {
        if (!(e instanceof TemplateNotFoundError)) throw e;
        const resolved = joinTemplatePath(path, ctx.template)[0];
        ctx.warn(`global_partial: template not found: "${path}" (resolved to "${resolved}"). Paths starting with "./" or "../" are relative to this template; other paths start at the root.`, call.line);
        return '';
      }
      const { body, marked } = stripAnnotation(ast);
      if (!marked) ctx.warn(`global_partial: "${ast.name}" has no "templateType: global_partial" annotation. HubSpot requires one at the top of the file.`, call.line);
      // Rendered like an include, with its own blocks: a child template's block
      // overrides apply to the layout, not to the partial.
      const html = ctx.renderIncludedAST({ ...ast, body }, {}).trimEnd();
      return new SafeString(`<div data-global-resource-path="${escapeHtml(ast.name)}">${html}</div>`);
    },
  });
}
