# The RAG pipeline — stage by stage

Each stage has one job, a fixed input and output, and can be re-run on its own. That is what keeps the system robust as content grows and new sources arrive.

## Data model

```ts
// What every connector returns. One Document = one thing a visitor could open (a page, a post, a course, a PDF).
type SourceDocument = {
  id: string;            // stable and source-scoped: "sanity:blog:<_id>", "web:/about", "db:testimonial:42"
  source: string;        // connector name from config: "sanity", "website", "testimonials"
  type: string;          // content type: "blog", "course", "page", "case-study", "testimonial"
  title: string;
  url: string;           // canonical, absolute public URL; the citation link
  content: string;       // Markdown: headings kept, nav/footer/boilerplate removed
  updatedAt: string;     // ISO date from the source; drives incremental sync
  language?: string;     // "en", "hi"…
  metadata: Record<string, string | number | boolean | string[]>; // tags, category, date, author, level…
  priority?: number;     // 0–1 boost for canonical "about" pages (see retrieval)
  access: {              // required; deny by default — see governance.md
    classification: "public" | "internal" | "confidential" | "restricted";
    allowedPrincipals: string[]; // from the source system's permissions; ["everyone"] for public content
    owner?: string; trust?: "high" | "low"; retentionUntil?: string; legalHold?: boolean;
  };
};

// What the store keeps per piece of a document.
type Chunk = {
  id: string;            // `${documentId}#${index}`
  documentId: string;
  tenant: string;
  index: number;
  headingPath: string;   // "Training > Prompt Engineering for Business Teams > Modules"
  text: string;          // the chunk itself
  contextualText: string;// header + text: what gets embedded and keyword-indexed
  tokenCount: number;
  contentHash: string;   // sha256 of contextualText + embedding model id
  embedding: number[];
};
```

The store adds `documents` (one row per SourceDocument, with its hash and `updatedAt`), `sync_runs` and `chat_logs`. See `templates/schema.sql`.

## 1. Connect (list what changed)

A connector answers two calls: `list(since?)` → the IDs and `updatedAt` of every public document, and `fetch(ids)` → full SourceDocuments. Listing everything each run is what makes **deletes** work: an ID the source no longer lists is removed from the store. Rules for each source type are in `connectors.md`.

## 1b. Govern (before anything is stored)

- Drop documents whose `access.allowedPrincipals` is empty or unreadable (deny by default) and `restricted` documents unless the config explicitly allows them.
- Run the PII scan and redact/mask per policy **before** chunking, so values never reach embeddings, the index, traces or the model.
- Store classification, principals, owner, trust and retention on the document and copy them to each chunk.
- An ACL-only change updates `access_hash` and the chunks' access columns without re-embedding.
- Expired documents (`retentionUntil` passed, no legal hold) are deleted.
Details: `governance.md`.

## 2. Normalize and clean

- Convert to Markdown: rich text (Portable Text, HTML) → Markdown, keeping headings, lists, tables and link text. Drop images but keep their alt text.
- Remove what repeats on every page: nav, footer, cookie banners, "share this post", related-posts lists. A paragraph that appears on more than ~30% of pages is boilerplate.
- Collapse whitespace, normalize Unicode (NFC), keep the original language.
- Reject empty or tiny documents (under ~40 words) unless they are a known fact page (contact details, pricing).
- **Dedupe**: the same `content` hash under two URLs keeps the canonical one. A CMS document and the crawled page for it are the same document — keep the CMS one.

## 3. Chunk by structure

- Split on headings first (H2/H3), then paragraphs, then sentences. Never split inside a list item, table row or code block.
- Target **300–500 tokens**, hard max 800, overlap ~15% (one paragraph) between neighbours inside the same section, none across sections.
- Small structured items (a course card, a testimonial, an FAQ pair, a tool review summary) are **one chunk each**, even if short. Structure beats size.
- Every chunk keeps its `headingPath`.

## 4. Add a context header

Prepend a short header so a chunk still makes sense alone:

```
Source: Training · Course
Title: Prompt Engineering for Business Teams
Section: Modules
URL: https://promptatwork.com/training/prompt-engineering-business-teams
---
<chunk text>
```

`contextualText` (header + text) is what gets embedded and keyword-indexed. This one step removes most "the right page was never retrieved" failures. An LLM-written one-sentence summary per chunk can be added later for long documents, but it is optional and costs a call per chunk.

## 5. Embed

- Batch requests (up to the provider's batch limit), retry with backoff, and respect rate limits.
- Embed documents with the provider's **document** input type and questions with its **query** input type, when the provider has them (Voyage does).
- The embedding model id is part of `contentHash`: changing the model re-embeds everything; nothing else does.
- Store the dimension in config and in the schema. They must match.

## 6. Upsert and reconcile

- Per document: if `contentHash` of every chunk is unchanged, skip (no embedding cost). Otherwise replace the document's chunks in one transaction.
- IDs listed by the store but not by the source → delete the document and its chunks.
- Write a `sync_runs` row: started/finished, per source counts (added, updated, unchanged, deleted, failed), tokens embedded, errors. A failed document never blocks the rest.
- A full sync and a single-document sync (from a webhook) use the same code path.

## 7. Report and trace

Every stage above is a span in the `chatbot.sync` LangSmith trace, and the run ends with a `chatbot_sync_runs` row (counts, tokens, `cost_usd`, `trace_id`, errors). See `observability.md`.

## 8. Retrieve and generate (separate pipelines)

- **Retrieval** (`retrieve()`): input guardrails C1–C3 → cache C4 → rewrite C5 → type filter C6 → hybrid search → C7 → rerank → threshold C8. Returns ranked chunks or a refusal verdict.
- **Generation** (`generate()`): build context → Claude with citations → citation check C9 → output guardrails C10 → stream, log, feedback.

Exact steps and checks: `guardrails-and-checks.md`; prompt and tuning: `retrieval-and-grounding.md`; spans and cost: `observability.md`.

## Sync triggers

| Trigger | Scope | When |
|---|---|---|
| CMS webhook (publish, unpublish, delete) | that document | seconds after publish |
| Nightly cron | full reconcile of every source | catches missed webhooks, crawled pages, deletes |
| Manual CLI | full or one source | first load, after config or model changes |

Protect `/api/chatbot/sync` with a secret; verify CMS webhook signatures.

## Scaling: what keeps it fast and cheap as content grows

- **Incremental by hash**: cost grows with what changed, not with the size of the site.
- **HNSW index** on embeddings, **GIN index** on the tsvector, B-tree on `(tenant, document_id)`. Always filter by `tenant` first.
- Retrieve a candidate set (~40), rerank to ~6–8. Context size stays constant however big the corpus gets.
- Cache query embeddings for repeated questions (normalized text → embedding, short TTL); optionally cache whole answers for exact-repeat FAQs, invalidated by the next sync.
- On serverless, a full sync of a large site runs as a CLI or a background job, in pages of documents, not inside one request.
- Past ~1M chunks or many tenants: partition by tenant or move that tenant to its own database. Nothing in the pipeline changes.

## Versioning

- Store `pipelineVersion` (chunker + header format) and `embeddingModel` on each chunk. Changing either triggers a re-embed of affected rows on the next sync.
- Keep the eval set in the repo; a pipeline change is only merged when the eval gates still pass.
