// SPDX-License-Identifier: GPL-3.0-or-later

import { readFileSync, readdirSync, statSync, realpathSync } from 'node:fs';
import { posix, resolve as resolvePath, sep } from 'node:path';

export interface ResolvedTemplate {
  /** Canonical name, used for caching and relative lookups. */
  name: string;
  mtime?: number;
  load(): string;
}

export interface Loader {
  resolve(name: string, from?: string): ResolvedTemplate | null;
  /** Every file's root-relative path, if the loader can list them. Dot folders and node_modules are skipped. */
  list?(): string[];
}

/**
 * Resolve a template path the way HubSpot does, to a root-relative posix path
 * (no leading slash). "./x" and "../x" are relative to the current template;
 * "/x" and bare "x" are both relative to the root (the design manager's top
 * level), so a bare name is never looked up next to the current template.
 * Returns a list so loaders can be given fallbacks later; today it has one entry.
 */
export function joinTemplatePath(name: string, from?: string): string[] {
  const clean = (p: string) => posix.normalize(p).replace(/^(\.\/)+/, '').replace(/^\/+/, '');
  if ((name.startsWith('./') || name.startsWith('../')) && from) return [clean(posix.join(posix.dirname(from), name))];
  return [clean(name)];
}

/** Loads templates from a directory on disk. */
export class FileSystemLoader implements Loader {
  readonly root: string;
  /** The root with symlinks resolved, for the containment check. */
  private readonly realRoot: string;
  constructor(root: string) {
    this.root = resolvePath(root);
    try { this.realRoot = realpathSync(this.root); } catch { this.realRoot = this.root; }
  }

  resolve(name: string, from?: string): ResolvedTemplate | null {
    for (const rel of joinTemplatePath(name, from)) {
      if (rel.startsWith('..')) continue;
      const abs = resolvePath(this.root, rel);
      if (abs !== this.root && !abs.startsWith(this.root + sep)) continue;
      try {
        // Follow symlinks, then check again: a link inside the root must not
        // reach files outside it.
        const real = realpathSync(abs);
        if (real !== this.realRoot && !real.startsWith(this.realRoot + sep)) continue;
        const st = statSync(real);
        if (!st.isFile()) continue;
        return { name: rel, mtime: st.mtimeMs, load: () => readFileSync(real, 'utf8') };
      } catch { /* try next */ }
    }
    return null;
  }

  list(): string[] {
    const out: string[] = [];
    const walk = (dir: string, rel: string): void => {
      let entries: import('node:fs').Dirent[];
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(resolvePath(dir, e.name), r);
        else if (e.isFile()) out.push(r);
      }
    };
    walk(this.root, '');
    return out.sort();
  }
}

/** Loads templates from an in-memory map; handy for tests. */
export class MemoryLoader implements Loader {
  readonly files: Record<string, string>;
  constructor(files: Record<string, string>) { this.files = files; }

  resolve(name: string, from?: string): ResolvedTemplate | null {
    for (const rel of joinTemplatePath(name, from)) {
      if (Object.prototype.hasOwnProperty.call(this.files, rel)) {
        const src = this.files[rel];
        return { name: rel, load: () => src };
      }
    }
    return null;
  }

  list(): string[] { return Object.keys(this.files).sort(); }
}
