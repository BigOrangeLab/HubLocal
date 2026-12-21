// SPDX-License-Identifier: GPL-3.0-or-later

export class TemplateError extends Error {
  line?: number;
  template?: string;
  /** The message without the location, for turning the error into a warning (which adds its own). */
  detail: string;
  constructor(message: string, line?: number, template?: string) {
    const where = template ? ` (${template}${line ? `:${line}` : ''})` : line ? ` (line ${line})` : '';
    super(message + where);
    this.detail = message;
    this.line = line;
    this.template = template;
  }
}

export class TemplateSyntaxError extends TemplateError {
  override name = 'TemplateSyntaxError';
}

export class TemplateNotFoundError extends TemplateError {
  override name = 'TemplateNotFoundError';
}

/**
 * Thrown by a filter or function for an error Jinjava treats as fatal to the
 * expression: the tag renders nothing, the error is reported, rendering goes on.
 */
export class ExpressionAbort extends Error {
  override name = 'ExpressionAbort';
}

/** A non-fatal problem found while rendering. Jinjava records these and keeps going. */
export interface RenderWarning {
  message: string;
  template?: string;
  line?: number;
}
