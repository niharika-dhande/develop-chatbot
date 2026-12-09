# Observability, logging and cost — compulsory

Every stage of every pipeline is traced. A chatbot without traces can't be debugged, priced or improved, so **no build is finished until this file is implemented**. Two layers, both required:

| Layer | What it is | Why both |
|---|---|---|
| **LangSmith** (tracing + evals) | Each sync run and each question becomes a trace: a tree of spans with inputs, outputs, latency, tokens and cost | Debug one bad answer end to end; run eval experiments; dashboards; online evaluators |
| **Own database** (`chatbot_logs`, `chatbot_sync_runs`) | One row per question / sync run with tenant, cost, tokens, answered/refused, feedback, `trace_id` | Per-client cost reports and billing, independent of any vendor, kept under the site's retention policy |

The two are joined by `trace_id`: every DB row stores the LangSmith run id, so a row in a cost report opens the full trace.

## Setup

- Env (server only): `LANGSMITH_TRACING=true`, `LANGSMITH_API_KEY`, `LANGSMITH_PROJECT=<tenant>-chatbot` (one project per client; use `-dev` / `-prod` suffixes), optionally `LANGSMITH_ENDPOINT` for the EU region or self-hosted.
- SDK: the `langsmith` package (TypeScript) / `langsmith` (Python). Wrap each pipeline function with `traceable` (TS: `import { traceable } from "langsmith/traceable"`), giving it a `name`, a `run_type` (`chain`, `retriever`, `llm`, `embedding`, `tool`) and `metadata`. Check the current SDK API names when implementing; the span design below doesn't change.
- On serverless (Vercel), flush traces before the function ends (`await` the client's flush / `awaitPendingTraceBatches`) or traces are lost.
- Tracing never blocks or breaks the user path: if LangSmith is down, the answer still streams and the DB log still writes.

## Span design

Every trace carries metadata: `tenant`, `environment`, `pipelineVersion`, `embeddingModel`, `answerModel`, `sessionHash`, and for answers `widgetVersion` and page URL.

**Ingestion trace — `chatbot.sync`** (run_type `chain`)

| Span | run_type | Records |
|---|---|---|
| `sync.trigger` | chain | trigger (webhook/cron/cli), scope (full/source/document) |
| `connector.list:<source>` | tool | ids listed, duration |
| `connector.fetch:<source>` | tool | docs fetched, failed ids + errors |
| `ingest.govern` | chain | docs excluded (no ACL, restricted), PII values redacted, counts per classification, ACL-only updates |
| `ingest.clean_chunk` | chain | docs in, docs dropped (empty, duplicate), chunks out, tokens |
| `ingest.embed` | embedding | batches, input tokens, cost, latency, retries |
| `ingest.upsert` | tool | added, updated, unchanged, deleted |
| `sync.report` | chain | totals → also written to `chatbot_sync_runs`; alert on errors |

**Retrieval trace — part of `chatbot.answer`**

| Span | run_type | Records |
|---|---|---|
| `guard.identity` | chain | internal mode: session valid, principals hash, clearance (never the principal list itself) |
| `guard.input` | chain | verdict (pass / reject reason), question length |
| `cache.lookup` | tool | hit / miss |
| `query.rewrite` | llm | skipped or rewritten question, model, tokens, cost |
| `query.embed` | embedding | tokens, cost, cache hit |
| `search.hybrid` | retriever | candidate ids with vector rank, keyword rank, RRF score; type filter used |
| `search.rerank` | retriever | kept ids with rerank scores, cost |
| `check.threshold` | chain | top score, threshold, pass / refuse |

**Generation trace — rest of `chatbot.answer`**

| Span | run_type | Records |
|---|---|---|
| `check.budget` | chain | spend today vs cap, pass / unavailable |
| `context.build` | chain | chunk ids used, context tokens, truncated? |
| `llm.answer` | llm | model, prompt version, input/output tokens, cost, time to first token, total latency |
| `check.citations` | chain | citations found, kept, dropped; fell back to refusal? |
| `guard.output` | chain | flags (leak pattern, promise, off-scope), action taken |
| `respond` | chain | answered / refused / rejected / unavailable, sources returned |

Retrieved chunks are logged as retriever outputs (`[{ pageContent, metadata: { id, url, score } }]`) so LangSmith shows exactly what the model saw.

## Cost tracking

- Every `llm` and `embedding` span records `usage_metadata` (input/output tokens). LangSmith can compute cost from its model price map; also compute it in code from `pricing` in `chatbot.config.ts` (per-million-token prices for each model, rerank per 1k tokens), so the DB has `cost_usd` per question and per sync run.
- Per question: `cost_usd = rewrite + query embedding + rerank + answer`. Per sync: embedding cost (only for changed chunks).
- `check.budget` reads today's spend for the tenant (sum of `chatbot_logs.cost_usd`); over `limits.dailyBudgetUsd` → the widget shows "temporarily unavailable".
- Report per tenant per month: questions, answered %, refused %, cost total, cost per answered question, p50/p95 latency, top unanswered questions. A SQL view over `chatbot_logs` (see `templates/schema.sql`) feeds a monthly client report.

## Interaction tracking

- Session = a random id stored in the widget (not a cookie with personal data); `sessionHash` groups a conversation's traces into a LangSmith thread.
- Widget feedback (👍/👎 + optional comment) → `chatbot_logs.feedback` **and** LangSmith feedback on that run (`createFeedback(runId, "user_rating", { score })`).
- Track: questions per session, follow-up rate, refusal rate, click-through on cited sources, "talk to a human" clicks.

## Privacy rules for traces

- Redact emails, phone numbers and card-like numbers from the question **before** it is traced or logged (one `redact()` used by both layers).
- Never send IP addresses, full user agents or secrets to LangSmith. Hash session ids.
- Set LangSmith retention to match the site's log retention; mention the assistant's logs and the use of a tracing provider in the privacy page.
- For clients who don't allow third-party tracing: turn LangSmith off (`LANGSMITH_TRACING=false`) and keep the DB layer; or use self-hosted LangSmith.
- **Internal mode**: traces would contain confidential text. Use self-hosted LangSmith, or LangSmith with inputs/outputs hidden (the SDK's hide-inputs/outputs options) so spans keep only ids, scores, tokens, cost and verdicts; full text stays in your own database under the audit controls. Never put document text in span names or metadata. Record the choice in the vendor register (`governance.vendors.langsmith`).
- Analytics logs (`chatbot_logs`) and the audit trail (`chatbot_audit`) are separate: analytics may be sampled, aggregated and deleted on a short retention; the audit trail is complete, append-only and kept per policy.

## Alerts and dashboards

LangSmith dashboard per project: volume, latency, error rate, cost, feedback score, refusal rate. Alert (email/Slack) on: sync run with failures, error rate > 2%, p95 latency over target, daily cost over 80% of cap, thumbs-down rate rising week over week.
