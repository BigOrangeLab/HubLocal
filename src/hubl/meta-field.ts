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
