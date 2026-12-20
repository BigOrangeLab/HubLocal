// SPDX-License-Identifier: GPL-3.0-or-later
//
// Provider interfaces. The template engine never talks to the network:
// every HubL function that reads outside data goes through one of these.
// Backends: SQLite (local dev), in-memory fixtures (tests), and a recorder
// that copies real HubSpot data into SQLite.

export type HubDbColumnType =
  | 'TEXT' | 'RICHTEXT' | 'URL' | 'NUMBER' | 'CURRENCY' | 'BOOLEAN'
  | 'DATE' | 'DATETIME' | 'SELECT' | 'MULTISELECT' | 'IMAGE' | 'VIDEO'
  | 'FILE' | 'LOCATION' | 'FOREIGN_ID' | 'CODE' | 'HUBSPOT_USER';

export interface HubDbOption {
  id: string;
  name: string;
  label?: string;
  type: 'option';
  order?: number;
}

export interface HubDbColumn {
  id: number;
  name: string;
  label: string;
  type: HubDbColumnType;
  options?: HubDbOption[];
  foreignTableId?: number;
  foreignColumnId?: number;
}

export interface HubDbTable {
  id: number;
  name: string;
  label: string;
  columns: HubDbColumn[];
  rowCount: number;
  useForPages: boolean;
  allowChildTables: boolean;
  enableChildTablePages: boolean;
  dynamicMetaTags?: Record<string, number>;
  createdAt?: number;
  updatedAt?: number;
  publishedAt?: number;
}

/** A row as HubL sees it: hs_* system fields plus one key per column. */
export type HubDbRow = Record<string, unknown> & {
  hs_id: number;
  hs_path: string | null;
  hs_name: string | null;
  hs_child_table_id: number | null;
  hs_created_at: number | null;
  hs_updated_at: number | null;
};

export interface HubDbProvider {
  getTable(idOrName: string | number): HubDbTable | null;
  /** `query` is HubL's query string, e.g. "role__eq=Engineer&orderBy=-name&limit=10". */
  getRows(idOrName: string | number, query?: string): HubDbRow[];
  getRow(idOrName: string | number, rowId: number | string): HubDbRow | null;
  /** Find a row by its hs_path, for dynamic pages. */
  getRowByPath(idOrName: string | number, path: string): HubDbRow | null;
}

/** Thrown for problems the template author should see (bad column, bad operator). */
export class HubDbQueryError extends Error {
  override name = 'HubDbQueryError';
}

export interface Providers {
  hubdb?: HubDbProvider;
  crm?: CrmProvider;
  content?: ContentProvider;
  blog?: BlogProvider;
}

// ---- Pages and files -------------------------------------------------------

/** What content_by_id and file_by_id read: CMS pages, and file-manager files. */
export type ContentKind = 'page' | 'file';

export interface ContentProvider {
  /** An object as HubSpot's API gives it (CMS v3 pages, Files v3 files), or null. */
  get(kind: ContentKind, id: string): Record<string, unknown> | null;
  /** Every object of a kind. */
  list(kind: ContentKind): Array<Record<string, unknown>>;
}

// ---- CRM ------------------------------------------------------------------

/** A CRM property's definition, as the CRM v3 properties API gives it. */
export interface CrmPropertyDefinition {
  name: string;
  label?: string;
  /** string, number, date, datetime, enumeration, bool, ... */
  type: string;
  fieldType?: string;
  options?: { label: string; value: string; [k: string]: unknown }[];
  showCurrencySymbol?: boolean;
  [k: string]: unknown;
}

/** A CRM record. Property values are the API's strings (null when unset). */
export interface CrmRecord {
  type: string;
  id: string;
  properties: Record<string, string | null>;
}

export interface CrmAssociation {
  toType: string;
  toId: string;
}

export interface CrmProvider {
  /** Object types with data or property definitions (singular, lowercase: "contact", "company", ...). */
  types(): string[];
  getRecord(type: string, id: string): CrmRecord | null;
  /** Every record of a type, in id order. */
  listRecords(type: string): CrmRecord[];
  /** The records `fromId` is associated with through association type `typeId` (and `category`, when given). */
  associations(fromId: string, typeId: number, category?: string): CrmAssociation[];
  /** Whether any association of this type id (and category, when given) is stored. */
  hasAssociationType(typeId: number, category?: string): boolean;
  /** Property definitions for a type, in the order they were stored. */
  properties(type: string): CrmPropertyDefinition[];
}

// ---- Blog -----------------------------------------------------------------

/** What a blog object holds: the fields of HubSpot's CMS API, in its camelCase, by kind. */
export type BlogKind = 'blog' | 'post' | 'author' | 'tag';

/** A blog, post, author or tag, as the CMS v3 API returns it (id as text). */
export interface BlogObject {
  id: string;
  data: Record<string, unknown>;
}

export interface BlogProvider {
  /** Every object of a kind, ordered by id. Filtering and sorting happen in src/hubl/blog.ts. */
  list(kind: BlogKind): BlogObject[];
  get(kind: BlogKind, id: string): BlogObject | null;
}
