# Connectors

A connector turns one source into `SourceDocument`s (see `pipeline.md`). Interface and skeleton: `templates/connector.example.ts`.

## Rules every connector follows

1. **Access decided here.** Public mode: apply the same publish filters the site uses (published perspective, `publishedAt <= now()`, status flags, `noindex`, auth-only routes); anything a logged-out visitor can't see never leaves the connector. Internal mode: return each document's classification and allowed principals from the source system; unreadable permissions → skip the document (see "Internal sources").
2. **Allowlisted fields.** Map named fields to content; never dump a whole record. Emails, phone numbers, internal notes, prices that aren't on the site, and IDs stay out unless the site shows them.
3. **Canonical URL** for every document: the exact public page a visitor would open. A document with no public page gets the closest page that shows it (e.g. a testimonial → `/testimonials`).
4. **Stable ID** prefixed with the source (`sanity:<_id>`, `web:<path>`, `db:<table>:<pk>`). Never derived from position or title.
5. **`updatedAt` from the source** (`_updatedAt`, `lastmod`, `updated_at`). Never "now".
6. **List all, fetch changed.** `list()` returns every public ID so deletes propagate; `fetch()` returns full documents in pages.
7. **No side effects.** Read-only credentials; a connector never writes to its source.

## Sanity (CMS)

- Use a read token only if needed; prefer the public CDN client with `perspective: "published"` so drafts are impossible to read.
- **Reuse the site's own GROQ filters** (copy them from `src/sanity/lib/queries.ts` or import them) so the bot and the site always agree on what is published.
- One projection per document type: title, slug, the rich-text body, short fields (summary, tags, level, dates), and resolved references the page shows (course modules, related project names).
- Portable Text → Markdown with `@portabletext/markdown` or `@portabletext/to-html` + an HTML-to-Markdown step; render custom blocks (code, callouts, diagrams) as text, diagrams as their caption or alt text.
- URL from the same path helpers the site uses (`trainingPath(slug)` etc.), never re-typed.
- Singletons (site settings, home page, profile) become one "About" document each with high `priority`; they answer "who is…/what does… do".
- Webhook: a GROQ-powered webhook on create/update/delete with projection `{_id, _type, "slug": slug.current, "operation": delta::operation()}` → `/api/chatbot/sync`. Verify the signature (`next-sanity/webhook` `parseBody`). Delete operations remove the document.

## Website crawl (any site, or pages not in a structured source)

- **Sitemap first** (`/sitemap.xml`, sitemap indexes); use `lastmod` for `updatedAt`. Fall back to a same-origin link crawl from the home page, bounded by depth and page count.
- Respect `robots.txt` for the configured user agent, `noindex` meta/headers and `rel=canonical`. Same origin only; strip query strings and fragments unless config allows a parameter.
- Polite: concurrency 2–4, delay between requests, timeout, max page size, identify the bot in the user agent.
- Extract the main content: prefer `<main>` / `<article>`; otherwise a readability-style extractor. Drop `<nav>`, `<header>`, `<footer>`, `<aside>`, scripts, styles, forms and cookie banners. Keep headings and link text.
- Pages rendered only by client-side JavaScript need a headless browser (Playwright) — enable per site in config, it is slower and heavier.
- Crawl the **production** URL the visitor sees, not a preview deployment.
- When a CMS connector exists, exclude the URL patterns it already covers (`excludePaths` in config) so content is never ingested twice.

## Database tables

- Read through a view or a query that already applies the public filter (e.g. `status = 'PUBLISHED'`), with a read-only role or the service key on the server only.
- Allowlist columns. Group small rows when it helps retrieval (one document per testimonial, or one per course batch).
- Never ingest form submissions, registrations, contact messages, comments with personal data, auth tables or logs.

## Files (PDF, DOCX, Markdown)

- Only files that are publicly linked on the site (downloads, handbooks), unless the owner adds a private knowledge folder on purpose and the bot is behind login.
- Extract text per page; keep page numbers in metadata so a citation can say "Handbook, p. 12". Skip scanned PDFs without a text layer unless OCR is configured.
- URL = the public download link.

## Internal sources (internal mode — `governance.md` applies)

Every internal connector must return `access` for each document, read from the source system. If it can't read the permissions for a document, it skips that document.

| Source | Content | `allowedPrincipals` from | Notes |
|---|---|---|---|
| Google Drive / SharePoint / OneDrive | docs, sheets as text, PDFs | file sharing (users, groups, domain) | honour sensitivity labels; skip "anyone with the link" unless policy allows |
| Confluence / Notion / wikis | pages | space and page permissions | mark open-edit spaces `trust: low` |
| Meeting notes / transcripts (Zoom, Meet, Teams, Fireflies) | decisions, action items, summaries | invitees (+ organiser's team if policy allows) | opt-in per meeting or by policy; exclude 1:1, HR, legal meetings |
| Ticketing / CRM (Jira, Zendesk, HubSpot) | resolved tickets, KB articles, account notes | project/queue/team membership, record owner | strip customer PII unless the bot's audience is cleared for it |
| Email / chat archives | only curated channels or shared inboxes | channel/inbox membership | high risk: restricted by default |
| Databases with reference text (policies, FAQs, product specs) | rows → documents | role mapping in config | allowlisted columns, a view with the public/role filter |

**Transactional data is not embedded.** Orders, invoices, ledgers, metrics and anything that must be exact and current are served by read-only **tools** that run with the asking user's permissions:

```ts
// One tool = one parameterised, read-only query over an allowlisted view, scoped to the caller.
type ChatTool = {
  name: string;                       // "get_invoice_status"
  description: string;                // shown to the model
  inputSchema: object;                // JSON Schema; validated before running
  allowedRoles: string[];             // checked against the caller's principals before running
  run(input: unknown, caller: { userId: string; principals: string[] }): Promise<{ rows: unknown[]; source: string }>;
};
```

Rules: no free-form SQL from the model; row-level security on the underlying view; small result limits; every call traced (`run_type: "tool"`) and audited with its inputs; results cited as "Source: <system>, <record>".

## Future sources (same interface)

YouTube transcripts (title, description, transcript → one document per video, URL with timestamps), Notion or Google Drive (export pages the owner marks public), help-desk FAQs, product catalogues via API. Each is one connector plus eval questions only it can answer.

## Adding a connector

1. Implement `list` and `fetch` following the rules above.
2. Add it to `sources` in `chatbot.config.ts` with a `priority` and any `excludePaths`.
3. Add 3–5 eval questions only this source can answer.
4. Run a sync for that source, then the full eval. Ship only if the gates pass.

## Worked example: PromptAtWork (promptatwork.com)

Next.js 16 + Sanity + Supabase on Vercel. Every piece of copy is in Sanity (`src/lib/content.ts`), so **Sanity is the primary source and the crawl is a fallback** for anything rendered from code only.

| Source | Types | Public filter | URL |
|---|---|---|---|
| Sanity singletons → "About" docs (priority 1) | `siteSettings`, `homePage`, `portfolioSettings`, `portfolioProfile` | published perspective | `/`, `/portfolio`, `/portfolio/<slug>` |
| Sanity: training | `workshop`, `training`, `institute` | site's training filters (`registrationEnabled` etc.) | `trainingPath(slug)`, `/training` |
| Sanity: AI Lab | `project`, `engineeringArea`, `automation`, `experiment`, `prompt`, `tool` | site's filters (e.g. `researchStatus == "Published"` for tools) | `/ai-lab/...` |
| Sanity: blog | `blog` | `publishedAt <= now()` | `/blog/<slug>` |
| Sanity: videos | `video` | as `videosQuery` | the video page / YouTube URL |
| Sanity: pages | `page` (intros, contact copy) | published | the page's route |
| Supabase | `testimonial` | `status = 'PUBLISHED'` only | `/testimonials` |
| Website crawl (fallback) | routes not backed by Sanity | sitemap + robots | the page |

Excluded: `coverLetter` (the page is `noindex`), `circuitHero`, `cardImage`, `diagramPlacements`, `processDiagram` (design data, not content), drafts, unpublished SEO drafts, `contact_message`, blog comments and reactions, training registrations, anything under `/studio` and `/api`.

Hooks already in the repo: `/api/revalidate` (Sanity webhook, signature-checked) can call the chatbot sync for the changed document; `/api/search-index` shows the site's own publish filters; Supabase is the vector store (add the `vector` extension).
