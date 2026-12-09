// The connector contract (references/connectors.md). Every source implements it.
import type { Classification } from "../config";

export type DocumentAccess = {
  classification: Classification;
  /** From the SOURCE system's permissions: "user:<id>", "group:<id>", "role:<name>" or "everyone". Empty = nobody. */
  allowedPrincipals: string[];
  owner?: string;
  trust?: "high" | "low";
  retentionUntil?: string;
  legalHold?: boolean;
};

export type SourceDocument = {
  id: string; // "<source>:<stable id>"
  source: string;
  type: string;
  title: string;
  url: string; // canonical public URL = the citation link
  content: string; // Markdown, boilerplate removed
  updatedAt: string; // ISO, from the source
  language?: string;
  priority?: number; // 0–1, canonical "about" docs
  metadata: Record<string, string | number | boolean | string[]>;
  access: DocumentAccess;
};

export type ListedDocument = { id: string; updatedAt: string };

export interface Connector {
  readonly name: string;
  /** Every document the source exposes now (public or permitted) — used for change detection and deletes. */
  list(): Promise<ListedDocument[]>;
  /** Full documents for the given ids; skip any whose access can't be read. */
  fetch(ids: string[]): Promise<SourceDocument[]>;
}

export const PUBLIC_ACCESS: DocumentAccess = { classification: "public", allowedPrincipals: ["everyone"] };
