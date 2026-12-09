# Chatbot pipeline decision record — <Application name>

Date: <YYYY-MM-DD> · Owner: <name> · Status: Draft / Approved

## 1. Purpose and audience
- Who will use the bot, and the top 5 questions they ask:
- What the bot must never do (e.g. quote prices, give legal advice):

## 2. Mode

- [ ] `public` — website visitors, published content only
- [ ] `internal` — signed-in users, confidential data (complete `governance-checklist.md` before ingestion)

## 3. Source inventory (data inventory)

| Content type | Source system | Count | Data owner | Classification | Access from (ACL) | Legal basis | Retention | Contains PII? | Ingest as | Changes via |
|---|---|---|---|---|---|---|---|---|---|---|
| | | | | public / internal / confidential / restricted | | | | | text index / read-only tool / excluded | webhook / cron / manual |

## 4. Decisions

| Decision | Choice | Why |
|---|---|---|
| Primary source(s) | | |
| Crawl the live site? Which paths? | | |
| Excluded content | | |
| Vector store | Postgres + pgvector (<Supabase project / DB>) | |
| Answer model / rewrite model | claude-sonnet-5-5 / claude-haiku-5-5 | |
| Embedding + rerank provider | Voyage AI (<models>, dim <n>) | |
| Chunk size / overlap | 300–500 tokens / 15% | |
| Sync triggers | webhook + nightly cron + CLI | |
| Persona, tone, languages | | |
| Fallback when unanswered | <message> + <contact URL> | |
| Widget placement | floating button / inline page | |
| Limits (rate, daily budget) | | |
| Log retention, privacy page update | | |
| Tenancy (shared DB or own DB) | | |
| Identity provider and clearance rules (internal) | | |
| Vendor terms (no training, retention, region) | | |
| Tracing of confidential text (self-hosted / hidden / off) | | |
| Audit retention, erasure and legal-hold process | | |

## 5. Open questions for the owner
1.

## 6. Approval
- [ ] Owner approved this record on <date>.
- [ ] Internal mode: data owner(s) and security/IT signed the governance checklist on <date>.
- Changes after approval are added below with a date.
