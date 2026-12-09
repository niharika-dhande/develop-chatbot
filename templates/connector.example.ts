// Connector interface and a skeleton. One file per source in the app, e.g.
// src/lib/chatbot/connectors/sanity.ts. Rules: references/connectors.md.

export type SourceDocument = {
  id: string; // "sanity:<_id>" — stable, source-prefixed
  source: string; // connector name from chatbot.config.ts
  type: string; // "blog" | "course" | "page" | ...
  title: string;
  url: string; // canonical public URL (the citation link)
  content: string; // Markdown, boilerplate removed
  updatedAt: string; // ISO, from the source
  language?: string;
  metadata: Record<string, string | number | boolean | string[]>;
  priority?: number; // 0–1
  access: DocumentAccess; // required — deny by default (references/governance.md)
};

export type Classification = "public" | "internal" | "confidential" | "restricted"; // stored as 0–3

export type DocumentAccess = {
  classification: Classification;
  /** Read from the SOURCE system's permissions: user ids, group ids, "role:<name>", or "everyone". Empty = nobody. */
  allowedPrincipals: string[];
  owner?: string; // data owner (person or team)
  trust?: "high" | "low"; // low = anyone can write there (comments, open wiki); never the only support for an answer
  retentionUntil?: string; // ISO; removed from the index after this unless legalHold
  legalHold?: boolean;
};
// Public website connectors return { classification: "public", allowedPrincipals: ["everyone"] }.
// A connector that cannot read a document's permissions must SKIP that document, not default it open.

export type ListedDocument = { id: string; updatedAt: string };

export interface Connector {
  /** Name used in config, logs and document IDs. */
  readonly name: string;
  /** Every PUBLIC document the source has now. Used for change detection and deletes. */
  list(): Promise<ListedDocument[]>;
  /** Full documents for the given IDs. Fetch in pages; return only public content. */
  fetch(ids: string[]): Promise<SourceDocument[]>;
}

// ---------------------------------------------------------------------------
// Skeleton: a Sanity connector. Adapt the projections to the app's schema and
// reuse the app's own publish filters and URL helpers.
// ---------------------------------------------------------------------------
//
// import { createClient, groq } from "next-sanity";
// import { toMarkdown } from "./portable-text-to-markdown";
//
// const client = createClient({ projectId, dataset, apiVersion, useCdn: false, perspective: "published" });
//
// const TYPES = {
//   blog: {
//     filter: `_type == "blog" && publishedAt <= now()`,            // same filter as the site
//     projection: groq`{ _id, _updatedAt, title, "slug": slug.current, excerpt, body, category, publishedAt }`,
//     toDocument: (d: any): SourceDocument => ({
//       id: `sanity:${d._id}`, source: "sanity", type: "blog", title: d.title,
//       url: `${SITE_URL}/blog/${d.slug}`,                            // same path helper as the site
//       content: `${d.excerpt ?? ""}\n\n${toMarkdown(d.body)}`,
//       updatedAt: d._updatedAt,
//       metadata: { category: d.category ?? "", publishedAt: d.publishedAt },
//       access: { classification: "public", allowedPrincipals: ["everyone"] },
//     }),
//   },
//   // workshop, project, tool, ... one entry per type
// } as const;
//
// export const sanityConnector: Connector = {
//   name: "sanity",
//   async list() {
//     const filters = Object.values(TYPES).map((t) => `(${t.filter})`).join(" || ");
//     const rows = await client.fetch<{ _id: string; _updatedAt: string }[]>(groq`*[${filters}]{ _id, _updatedAt }`);
//     return rows.map((r) => ({ id: `sanity:${r._id}`, updatedAt: r._updatedAt }));
//   },
//   async fetch(ids) {
//     const rawIds = ids.map((id) => id.replace(/^sanity:/, ""));
//     const docs: SourceDocument[] = [];
//     for (const t of Object.values(TYPES)) {
//       const rows = await client.fetch(groq`*[(${t.filter}) && _id in $ids]${t.projection}`, { ids: rawIds });
//       docs.push(...rows.map(t.toDocument));
//     }
//     return docs;
//   },
// };
