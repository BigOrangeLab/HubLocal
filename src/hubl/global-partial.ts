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

import { Renderer, type Environment, type RenderContext } from '../core/environment.ts';
import type { Node, TemplateAST } from '../core/ast.ts';
import { TemplateNotFoundError } from '../core/errors.ts';
import { joinTemplatePath } from '../core/loader.ts';
import { escapeHtml, toStr, SafeString } from '../core/runtime.ts';
import { outsidePage } from './page.ts';

/**
 * The partial's body (its annotation comment already removed, see
 * annotations.ts), or null when it isn't annotated `templateType: global_partial`.
 */
function partialBody(ast: TemplateAST): Node[] | null {
  return /templateType\s*:\s*global_partial\b/.test(ast.annotation ?? '') ? ast.body : null;
}

/**
 * Add the partial's `{% block %}`s to the page's blocks. HubSpot (Jinjava)
 * uses the first definition of a block reached while rendering: a child
 * template's override wins, then whichever of the page's block and the
 * partial's block the page reaches first. HubLocal collects a template's
 * blocks before rendering it, so a partial's block goes after a block that
 * has already rendered, and otherwise before the current template's own
 * definition. The entries stay, so a later block in the page shows the
 * partial's content, as on HubSpot.
 */
function addPartialBlocks(ctx: RenderContext, body: Node[], template: string): void {
  const prev = ctx.blocks;
  ctx.blocks = new Map();
  let own: typeof prev;
  try {
    new Renderer(ctx).collectBlocks(body, template);
    own = ctx.blocks;
  } finally {
    ctx.blocks = prev;
  }
  for (const [name, entries] of own) {
    const chain = ctx.blocks.get(name);
    if (!chain) { ctx.blocks.set(name, entries); continue; }
    if (ctx.reachedBlocks.has(chain)) { chain.push(...entries); continue; }
    const at = chain.findIndex((e) => e.template === ctx.template);
    chain.splice(at < 0 ? chain.length : at, 0, ...entries);
  }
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
      const body = partialBody(ast);
      if (!body) {
        // HubSpot renders nothing, not even the wrapper, for a template without the annotation.
        ctx.warn(`global_partial: "${ast.name}" has no "templateType: global_partial" annotation, so HubSpot renders nothing for it. Start the file with <!-- templateType: global_partial -->.`, call.line);
        return '';
      }
      // Unlike an include, the partial shares the page's blocks.
      addPartialBlocks(ctx, body, ast.name);
      // Its modules hold the portal's global content, not the page's saved values.
      const html = outsidePage(ctx, () => ctx.renderAST({ ...ast, body }, ast.name, {})).trimEnd();
      return new SafeString(`<div data-global-resource-path="${escapeHtml(ast.name)}">${html}</div>`);
    },
  });
}
