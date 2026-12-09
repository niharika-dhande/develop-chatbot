// Sanity connector — published content only (perspective "published" on the CDN).
// Fill TYPES from the website's own GROQ filters and URL helpers so the bot and the site
// always agree on what is published and where it lives. One entry per ingested type.
import { config, requireEnv } from "../config";
import { PUBLIC_ACCESS, type Connector, type SourceDocument } from "./types";

type SanityDoc = Record<string, unknown> & { _id: string; _updatedAt: string };

type TypeSpec = {
  filter: string; // GROQ filter, same as the site's
  projection: string; // GROQ projection
  toDocument: (d: SanityDoc) => Omit<SourceDocument, "id" | "source" | "updatedAt" | "access"> & { access?: SourceDocument["access"] };
};

const site = config.siteUrl;

// ── Fill per site ────────────────────────────────────────────────────────────
const TYPES: Record<string, TypeSpec> = {
  blog: {
    filter: `_type == "blog" && publishedAt <= now()`,
    projection: `{ _id, _updatedAt, title, "slug": slug.current, excerpt, body, category, publishedAt }`,
    toDocument: (d) => ({
      type: "blog",
      title: String(d.title),
      url: `${site}/blog/${d.slug}`,
      content: [d.excerpt ? String(d.excerpt) : "", portableTextToMarkdown(d.body)].filter(Boolean).join("\n\n"),
      metadata: { category: String(d.category ?? ""), publishedAt: String(d.publishedAt ?? "") },
    }),
  },
  // siteSettings / homePage → "About" docs with priority 1, courses, projects, ... (see connectors.md)
};
// ─────────────────────────────────────────────────────────────────────────────

async function groq<T>(query: string, params: Record<string, unknown> = {}): Promise<T> {
  const projectId = requireEnv("SANITY_PROJECT_ID");
  const dataset = process.env.SANITY_DATASET ?? "production";
  const url = new URL(`https://${projectId}.apicdn.sanity.io/v2024-01-01/data/query/${dataset}`);
  url.searchParams.set("query", query);
  url.searchParams.set("perspective", "published");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(`$${k}`, JSON.stringify(v));
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Sanity query failed: ${res.status}`);
  return ((await res.json()) as { result: T }).result;
}

export const sanityConnector: Connector = {
  name: "sanity",
  async list() {
    const filter = Object.values(TYPES).map((t) => `(${t.filter})`).join(" || ");
    const rows = await groq<{ _id: string; _updatedAt: string }[]>(`*[${filter}]{ _id, _updatedAt }`);
    return rows.map((r) => ({ id: `sanity:${r._id}`, updatedAt: r._updatedAt }));
  },
  async fetch(ids) {
    const raw = ids.map((id) => id.replace(/^sanity:/, ""));
    const out: SourceDocument[] = [];
    for (const spec of Object.values(TYPES)) {
      const rows = await groq<SanityDoc[]>(`*[(${spec.filter}) && _id in $ids]${spec.projection}`, { ids: raw });
      for (const d of rows) {
        const doc = spec.toDocument(d);
        out.push({ ...doc, id: `sanity:${d._id}`, source: "sanity", updatedAt: d._updatedAt, access: doc.access ?? PUBLIC_ACCESS });
      }
    }
    return out;
  },
};

/** Minimal Portable Text → Markdown: headings, paragraphs, lists, code; marks dropped. */
export function portableTextToMarkdown(blocks: unknown): string {
  if (!Array.isArray(blocks)) return "";
  const lines: string[] = [];
  for (const b of blocks as Array<Record<string, unknown>>) {
    if (b._type === "block") {
      const text = ((b.children as Array<{ text?: string }>) ?? []).map((c) => c.text ?? "").join("");
      const style = String(b.style ?? "normal");
      if (b.listItem) lines.push(`${b.listItem === "number" ? "1." : "-"} ${text}`);
      else if (/^h[1-6]$/.test(style)) lines.push(`${"#".repeat(Number(style[1]))} ${text}`);
      else if (style === "blockquote") lines.push(`> ${text}`);
      else lines.push(text);
    } else if (b._type === "code" && typeof b.code === "string") {
      lines.push("```\n" + b.code + "\n```");
    } else if (typeof b.caption === "string" || typeof b.alt === "string") {
      lines.push(String(b.caption ?? b.alt)); // images, diagrams: keep their text
    }
  }
  return lines.join("\n\n");
}
