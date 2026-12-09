# Guardrails, hybrid search and conditional checks

The concepts first, then the exact steps and every decision point, in the order the code runs them.

## Concepts

- **Guardrails** are checks that sit *around* the model, not inside the prompt. They run in code, are deterministic where possible, and every one has a defined action (reject, refuse, rewrite, redact, flag). The prompt is the last line of defence, never the only one.
- **Three layers:** *input* guardrails (before anything costs money), *retrieval* guardrails (is there enough evidence to answer?), *output* guardrails (is the answer safe and supported before the visitor sees it?).
- **Hybrid search** runs two searches on the same question — meaning (vector) and exact words (keyword) — and merges them. Vectors find "how does she teach teams" → corporate training; keywords find exact names like "LangGraph", "NIIT" or a course title that vectors blur. Neither alone is reliable; together they are.
- **Conditional checks** are the decision points that route a request: continue, short-circuit with a fixed reply, or degrade gracefully. Each check is a traced span with its verdict, so you can see in LangSmith why a question was refused.

## The request pipeline with every check

```
question
 ├─ C0 identity (internal mode) ─ no valid session → 401 · resolve user → principals + clearance
 ├─ C1 rate limit ok? ─────────── no → 429 "Too many questions, try again in a minute"
 ├─ C2 input valid? ───────────── no → "Please ask a shorter question" (no model call)
 ├─ C3 budget left today? ─────── no → "The assistant is resting, use Contact" (no model call)
 ├─ C4 cached answer? ─────────── yes → return cached answer + sources (log as cache hit)
 ├─ C5 follow-up? ─────────────── yes → rewrite with history (haiku) · no → use as is
 ├─ C6 type hint? ─────────────── yes → add type filter to search · no → search everything
 ├─ hybrid search (vector + keyword, RRF) — filtered by tenant, principals and clearance BEFORE ranking
 ├─ C7 any candidates? ────────── no → refusal + contact (no answer call)
 ├─ rerank
 ├─ C8 top score ≥ threshold? ─── no → refusal + contact (no answer call)
 ├─ build context (token budget)
 ├─ Claude answer (stream)
 ├─ C9 citations valid? ───────── none valid → replace with refusal
 ├─ C10 output guardrail clean? ─ no → redact / replace with refusal, flag in trace
 └─ stream answer + sources → log + trace + audit + feedback
```

## Identity and access (C0 — internal mode)

1. Verify the session with the app's existing auth / the organisation's SSO (OIDC). No session → 401, audit `access_denied`.
2. Tenant and user id come from the verified session only — never from the request body or the widget.
3. Resolve principals: `user:<id>`, every group (`group:<id>`, nested groups resolved via the identity provider), roles (`role:<name>`) and `everyone`; and the user's clearance (highest classification they may see, default `internal`). Cache for a few minutes per user.
4. Pass principals and clearance to every retrieval call (`chatbot_hybrid_search(p_principals, p_max_classification)`) and set them for row-level security (`set local app.principals`) — two independent layers.
5. Public mode skips C0 and uses `principals = ['everyone']`, clearance `public`.

## Input guardrails (C1–C3)

1. **C1 Rate limit** — per hashed IP and per session, sliding window (config `limits.perIpPerMinute`, `perIpPerDay`). Store counters in the DB or a KV store (Upstash/Vercel KV); never in memory on serverless.
2. **C2 Input validation** — in this order, all in code:
   - strip control characters, normalize Unicode, trim;
   - empty → ignore; longer than `maxQuestionChars` → reject;
   - history longer than `historyTurns` → keep only the last turns;
   - **redact** emails, phone numbers and card-like numbers (same `redact()` as logging);
   - flag (don't block) likely injection phrases ("ignore previous", "system prompt", "you are now"): the flag goes in the trace and the request continues — the grounding rules handle it, and the eval set proves it.
3. **C3 Budget** — sum today's `cost_usd` for the tenant; at or over `dailyBudgetUsd` → fixed message, no model call. At 80% → alert.

Optional for high-traffic sites: a bot check (Turnstile / Vercel BotID) before C1.

## Cache (C4)

Key = tenant + normalized question (lowercase, trimmed, punctuation removed) + `pipelineVersion` + **principals hash and clearance** (internal mode), so a cached answer is never served to someone with different access. Many internal deployments simply disable the answer cache and cache only query embeddings. Only single-turn questions are cached. TTL until the next sync run (clear on sync). A hit still logs a row (cost 0) and a short trace.

## Query understanding (C5, C6)

- **C5 Follow-up?** If history exists and the question has pronouns or no subject ("and her fees?", "where is it held?"), rewrite it into a standalone question with `claude-haiku-5-5`, temperature 0, output only the question. Otherwise skip (saves a call). Search with the rewritten question; answer the original.
- **C6 Type hint?** A small keyword map in config (`course|workshop|training → course`, `blog|article → blog`, `case study|project → project`) adds a type filter. If the filtered search returns nothing, retry once **without** the filter (degrade, don't fail).

## Hybrid search — exact steps

1. **Embed the query** with the provider's *query* input type (documents were embedded with *document* type). Cache the embedding for repeated questions.
2. **Vector search**: cosine distance on `chunks.embedding`, filtered by `tenant` (+ type), top `candidates` (40). HNSW index makes this fast at any size.
3. **Keyword search**: `websearch_to_tsquery` on `chunks.tsv` (generated from `contextual_text`), same filters, top 40, ranked by `ts_rank_cd`. Use the `simple` configuration for mixed-language sites (English + Hindi/Hinglish), or a language-specific one for single-language sites.
4. **Fuse with Reciprocal Rank Fusion**: for each chunk, `score = 1/(k + vectorRank) + 1/(k + keywordRank)`, `k = 60`; a chunk found by only one search gets only that term. RRF uses ranks, not raw scores, so the two very different score scales never need normalising.
5. **Boost**: `+ priorityWeight × document.priority` (canonical "about" docs), and recency for time-bound types (courses, events).
6. **Take the top ~30** and send to the reranker.

Steps 2–5 are one SQL call: `chatbot_hybrid_search()` in `templates/schema.sql`.

**C7 Any candidates?** Zero rows (rare: empty store, or a question with no overlapping words and a very distant vector) → refusal, no rerank or answer call.

## Rerank and threshold (C8)

- Rerank the ~30 candidates with a cross-encoder (reads question and chunk together; far more precise than vector similarity) → keep top `keep` (6–8).
- **C8**: top rerank score < `minScore` → refusal + contact link, **no answer call**. This one check prevents most hallucinations and saves the cost of the most expensive step. `minScore` is calibrated from the eval set (`evaluation.md`), per tenant.
- Also drop individual chunks below `minScore × 0.6` even when the top one passes, so weak chunks don't dilute the context.

## Context and generation

- Merge neighbouring chunks of the same document, order by score, stop at `maxContextTokens`, number them `[1]…[n]` with title and URL.
- Answer with the grounded prompt (`templates/system-prompt.md`), temperature ≤ 0.3, streamed.

## Output guardrails (C9, C10)

**C9 Citations** — after streaming finishes (or on the buffered text before release, for strict clients):
1. extract `[n]` markers; drop any `n` not in the context;
2. if the answer states facts but has no valid citation → replace with the refusal;
3. map kept `[n]` to sources `{title, url}` sent after the text.

**C10 Output checks** (code, fast):
- leak patterns: the system prompt's distinctive phrases, API-key-like strings, emails/phones not present in the cited chunks → redact or refuse;
- promises: price/discount/guarantee words with numbers that don't appear in the cited chunks → replace that sentence with "Please check the Contact page for current details";
- scope: answer about topics unrelated to the site (rare after grounding) → flag only;
- **DLP** (internal mode): PII and secret patterns; any cited source above the user's clearance or outside their principals (should be impossible after filtering — this is defence in depth) → refuse and raise a security alert;
- **trust**: a sentence supported only by `trust: low` chunks → drop it or add "(unverified source)".
Every action is recorded in the `guard.output` span, the log row and — in internal mode — the audit row, together with the highest classification among the cited sources (shown as a banner in the widget).

To avoid streaming text that might be withdrawn, either buffer the answer (show a typing indicator, release after checks — recommended for client sites with legal exposure) or stream and, if a check fails, replace the message in the widget with the refusal. Pick one per tenant in config (`generation.streamMode: "buffered" | "live"`).

## Fixed replies

Every short-circuit returns a fixed, configured message (never model-generated), so refusals are consistent and free:

| Check | Message key |
|---|---|
| C1 | `messages.rateLimited` |
| C2 | `messages.invalidInput` |
| C3 | `messages.unavailable` |
| C7, C8, C9 | `persona.fallback` (with contact link) |
| errors | `messages.error` ("Something went wrong — please try again or use Contact") |
