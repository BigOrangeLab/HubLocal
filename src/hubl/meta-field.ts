// SPDX-License-Identifier: GPL-3.0-or-later
//
// The span HubSpot wraps an editable page field in when a template prints it
// (content.name and content.post_body on a blog post page, checked in a blog
// template preview). page_meta reads the same fields without the wrapper.

import { SafeString } from '../core/runtime.ts';

/** A wrapped field that still knows its own value. */
export class MetaField extends SafeString {
  readonly plain: string;
  constructor(field: string, type: string, plain: string) {
    super(`<span id="hs_cos_wrapper_${field}" class="hs_cos_wrapper hs_cos_wrapper_meta_field hs_cos_wrapper_type_${type}" style="" data-hs-cos-general-type="meta_field" data-hs-cos-type="${type}" >${plain}</span>`);
    this.plain = plain;
  }
}

/** A field's own value: a MetaField without its wrapper, anything else as it is. */
export const unwrapMetaField = (v: unknown): unknown => (v instanceof MetaField ? v.plain : v);

/**
 * Keys a page's content object can carry for what site.ts builds from it,
 * when that differs from content's own fields. A blog listing page's
 * page_meta.name is the blog's title, not the listing page's name, and blog
 * pages have their own body classes (both checked on a live blog). Symbol
 * keys survive the spread into content and don't show when it prints.
 */
export const PAGE_META_NAME = Symbol('hubl.page-meta-name');
export const BODY_CLASSES = Symbol('hubl.body-classes');
/** What a HubDB dynamic page's row gives page_meta alone (content keeps the page's own values): a RowMeta. */
export const PAGE_META_ROW = Symbol('hubl.page-meta-row');
