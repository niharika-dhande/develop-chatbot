# RAG bot pipeline — complete flow

The whole system on one page: every pipeline, every conditional check, what is traced and what it costs. Diagrams are Mermaid (they render on GitHub and in most Markdown viewers). Detailed rules live in the other reference files; each section links to them.

**Contents**

1. [End-to-end overview](#1-end-to-end-overview)
2. [Deployment modes](#2-deployment-modes)
3. [Ingestion pipeline](#3-ingestion-pipeline)
4. [Retrieval pipeline](#4-retrieval-pipeline)
5. [Hybrid search in detail](#5-hybrid-search-in-detail)
6. [Generation pipeline](#6-generation-pipeline)
7. [Conditional checks C0–C10](#7-conditional-checks-c0c10)
8. [One question, start to finish](#8-one-question-start-to-finish)
9. [Security and governance layers](#9-security-and-governance-layers)
10. [Observability: traces, logs and cost](#10-observability-traces-logs-and-cost)
11. [Evaluation loop](#11-evaluation-loop)
12. [Build order](#12-build-order)
13. [System architecture: two repositories](#13-system-architecture-two-repositories)

---

## 1. End-to-end overview

Three independent pipelines share one store and one observability layer.

```mermaid
flowchart TD
    subgraph SRC["Sources (connectors)"]
        S1["CMS e.g. Sanity"]
        S2["Website crawl"]
        S3["Databases"]
        S4["Files, drives, wikis,<br/>meetings, tickets"]
    end

    subgraph ING["Ingestion pipeline — on change"]
        I1["List and fetch"] --> I2["Govern: classify, ACLs,<br/>redact PII, retention"]
        I2 --> I3["Clean, chunk,<br/>context header"]
        I3 --> I4["Embed changed chunks"]
        I4 --> I5["Upsert by hash,<br/>delete removed"]
    end

    DB[("Postgres + pgvector<br/>documents · chunks · logs · audit")]

    subgraph RET["Retrieval pipeline — per question"]
        R1["Identity and input guardrails<br/>C0–C3"] --> R2["Cache, rewrite, type filter<br/>C4–C6"]
        R2 --> R3["Permission-filtered<br/>hybrid search"]
        R3 --> R4["Rerank and threshold<br/>C7–C8"]
    end

    subgraph GEN["Generation pipeline — per answerable question"]
        G1["Build context<br/>+ read-only tools"] --> G2["Claude answer<br/>with citations"]
        G2 --> G3["Citation check and<br/>output guardrails C9–C10"]
    end

    W["Chat widget"]
    OBS["Observability: LangSmith traces,<br/>DB logs, cost, audit, evals"]

    S1 & S2 & S3 & S4 --> I1
    I5 --> DB
    W -->|question| R1
    DB --> R3
    R4 -->|ranked evidence| G1
    R4 -.->|weak evidence: fixed refusal| W
    G3 -->|answer + sources| W
    ING -.-> OBS
    RET -.-> OBS
    GEN -.-> OBS
```

| Pipeline | Runs when | Input | Output | Main reference |
|---|---|---|---|---|
| Ingestion | CMS webhook, nightly cron, CLI | source documents | governed chunks in the store | `pipeline.md`, `connectors.md`, `governance.md` |
| Retrieval | every question | question, history, user identity | ranked, permitted evidence — or a refusal verdict | `guardrails-and-checks.md`, `retrieval-and-grounding.md` |
| Generation | every question that passed retrieval | evidence + question | checked, cited answer | `guardrails-and-checks.md`, `templates/system-prompt.md` |
| Observability | always, around all three | spans from every step | traces, logs, cost, audit | `observability.md` |
| Evaluation | before release, and on live samples | eval set, live traces | gate results, new test cases | `evaluation.md` |

---

## 2. Deployment modes

```mermaid
flowchart LR
    Q{"Who uses the bot,<br/>and on what data?"}
    Q -->|"Anonymous visitors,<br/>published content"| P["public mode"]
    Q -->|"Signed-in users,<br/>confidential data"| N["internal mode"]
    P --> P1["principals = everyone<br/>classification = public<br/>LangSmith with redaction"]
    N --> N1["SSO identity C0<br/>ACLs from source systems<br/>classification 0–3<br/>audit trail, retention<br/>governance sign-off"]
```

| Control | `public` | `internal` |
|---|---|---|
| Identity check C0 | skipped | required (SSO / app session) |
| Access filter in search | `{everyone}`, level 0 | user + groups + roles, user's clearance |
| PII redaction | questions and logs | also documents, before chunking |
| Tracing | LangSmith, redacted | self-hosted or inputs/outputs hidden |
| Audit trail | question log | full: who asked, retrieved, shown |
| Go-live | site owner approves decision record | + governance checklist signed by data owner and security |

---

## 3. Ingestion pipeline

```mermaid
flowchart TD
    T["Trigger<br/>webhook · nightly cron · CLI"] --> L["1 · List all public / permitted IDs<br/>fetch changed documents"]
    L --> AC{"Readable ACL and<br/>classification allowed?"}
    AC -->|no| SKIP["Skip document<br/>count as excluded"]
    AC -->|yes| GOV["2 · Govern<br/>classify · copy ACL · redact PII<br/>set owner, trust, retention"]
    GOV --> CL["3 · Normalize and clean<br/>Markdown, strip nav/footer, dedupe"]
    CL --> SZ{"Enough content?"}
    SZ -->|"no, under ~40 words"| SKIP
    SZ -->|yes| CH["4 · Chunk by structure<br/>headings → paragraphs, 300–500 tokens"]
    CH --> HD["5 · Context header<br/>source · title · section · URL"]
    HD --> HS{"Content hash<br/>changed?"}
    HS -->|"no, ACL only"| ACL["Update access columns<br/>no re-embedding"]
    HS -->|no change| KEEP["Skip — cost 0"]
    HS -->|yes| EM["6 · Embed in batches<br/>document input type"]
    EM --> UP["7 · Upsert chunks<br/>in one transaction"]
    ACL --> REC
    KEEP --> REC
    UP --> REC["8 · Reconcile<br/>delete IDs the source no longer lists<br/>delete expired, no legal hold"]
    REC --> RPT["9 · Sync report<br/>chatbot_sync_runs row + alert on errors<br/>clear answer cache"]
```

| # | Step | Rule | Traced span | Recorded |
|---|---|---|---|---|
| 1 | List and fetch | list every ID (so deletes work), fetch only changed | `connector.list`, `connector.fetch` | listed, fetched, failed |
| 2 | Govern | deny by default; `restricted` excluded unless signed off; PII redacted **before** chunking | `ingest.govern` | excluded, redacted, classification counts |
| 3 | Clean | Markdown; remove boilerplate; dedupe (CMS beats crawl) | `ingest.clean_chunk` | dropped, duplicates |
| 4 | Chunk | structure-aware; small items whole; overlap inside a section only | `ingest.clean_chunk` | chunks, tokens |
| 5 | Context header | header + text = `contextual_text` (embedded and keyword-indexed) | `ingest.clean_chunk` | — |
| 6 | Embed | changed chunks only; batched; retries | `ingest.embed` | tokens, cost, retries |
| 7 | Upsert | per document, one transaction | `ingest.upsert` | added, updated, unchanged |
| 8 | Reconcile | deletes, retention expiry, ACL updates | `ingest.upsert` | deleted, expired, acl_updated |
| 9 | Report | DB row, alert, clear cache | `sync.report` | totals, `cost_usd`, `trace_id` |

---

## 4. Retrieval pipeline

```mermaid
flowchart TD
    Q["Question + history"] --> C0{"C0 · Valid session?<br/>internal mode only"}
    C0 -->|no| X0["401 · audit access_denied"]
    C0 -->|yes / public| P["Resolve principals<br/>and clearance"]
    P --> C1{"C1 · Within rate limit?"}
    C1 -->|no| X1["Fixed reply: rateLimited"]
    C1 -->|yes| C2{"C2 · Input valid?<br/>length, history, redact PII"}
    C2 -->|no| X2["Fixed reply: invalidInput"]
    C2 -->|yes| C3{"C3 · Budget left today?"}
    C3 -->|no| X3["Fixed reply: unavailable"]
    C3 -->|yes| C4{"C4 · Cached answer<br/>for these principals?"}
    C4 -->|hit| XC["Return cached answer<br/>cost 0"]
    C4 -->|miss| C5{"C5 · Follow-up question?"}
    C5 -->|yes| RW["Rewrite to standalone<br/>with a small model"]
    C5 -->|no| C6
    RW --> C6{"C6 · Type hint?"}
    C6 -->|yes| TF["Add type filter"]
    C6 -->|no| HS
    TF --> HS["Hybrid search<br/>tenant + principals + clearance filter<br/>vector + keyword, RRF, boosts"]
    HS --> C7{"C7 · Any candidates?"}
    C7 -->|"no, filtered"| RT["Retry once without type filter"]
    RT --> C7
    C7 -->|none at all| XR["Refusal + contact link<br/>no answer call"]
    C7 -->|yes| RR["Rerank top ~30<br/>keep top 6–8"]
    RR --> C8{"C8 · Top score ≥ minScore?"}
    C8 -->|no| XR
    C8 -->|yes| OUT["Ranked, permitted evidence<br/>→ generation"]
```

| Step | Why it exists | Span |
|---|---|---|
| C0 identity | the bot may show only what the user may open | `guard.identity` |
| C1–C3 input guardrails | stop abuse and cost before any model call | `guard.input` |
| C4 cache | free answers for repeated FAQs, never across access levels | `cache.lookup` |
| C5 rewrite | follow-ups like "and her fees?" become searchable | `query.rewrite` |
| C6 type filter | sharper results when the question names a content type | `search.hybrid` (filter recorded) |
| Hybrid search | meaning + exact words, permission-filtered before ranking | `search.hybrid` |
| C7 + rerank | precise ordering of a small candidate set | `search.rerank` |
| C8 threshold | the main anti-hallucination switch, and it saves the answer call | `check.threshold` |

---

## 5. Hybrid search in detail

```mermaid
flowchart LR
    Q["Search question"] --> E["Embed<br/>query input type"]
    Q --> K["Keyword query<br/>websearch_to_tsquery"]
    F["Access filter<br/>tenant · principals · clearance<br/>retention · type"]
    F --> V
    F --> KW
    E --> V["Vector search<br/>cosine, HNSW, top 40"]
    K --> KW["Keyword search<br/>full-text, top 40"]
    V --> R["Reciprocal Rank Fusion<br/>1/(60+vector rank) + 1/(60+keyword rank)"]
    KW --> R
    R --> B["Boosts<br/>priority docs, recency"]
    B --> T["Top ~30 → reranker"]
```

1. The **access filter is applied inside both searches**, before anything is ranked: the model never sees a chunk the user can't open.
2. **Vector search** finds meaning ("how does she train teams" → corporate training).
3. **Keyword search** finds exact names, titles and acronyms that vectors blur ("LangGraph", "NIIT", a course title).
4. **RRF** merges by rank position, so the two very different score scales never need normalising; a chunk found by both rises to the top.
5. **Boosts** lift canonical "about" documents and recent time-bound items.
6. Steps 1–5 are one SQL call: `chatbot_hybrid_search()` in `templates/schema.sql`.

---

## 6. Generation pipeline

```mermaid
flowchart TD
    IN["Ranked, permitted evidence"] --> TL{"Question needs<br/>live data?"}
    TL -->|yes| TOOL["Read-only tool<br/>with the user's permissions"]
    TL -->|no| CTX
    TOOL --> CTX["Build context<br/>merge neighbours, token budget<br/>number sources 1…n"]
    CTX --> LLM["Claude answers<br/>context only · cites [n]<br/>temperature ≤ 0.3"]
    LLM --> C9{"C9 · Citations valid?"}
    C9 -->|"drop invalid [n]"| C9B{"Any valid<br/>citation left?"}
    C9 -->|all valid| C10
    C9B -->|no| XR["Replace with refusal"]
    C9B -->|yes| C10{"C10 · Output clean?<br/>DLP · leaks · promises · trust"}
    C10 -->|"no: redact sentence"| ST
    C10 -->|"no: serious leak"| XR
    C10 -->|yes| ST["Stream answer + sources<br/>classification banner if internal"]
    XR --> ST
    ST --> LOG["Log row · audit row · trace<br/>feedback buttons"]
```

| Step | Rule | Span | Recorded |
|---|---|---|---|
| Tools | read-only, parameterised, scoped to the caller; no free-form SQL | `tool.<name>` | inputs, rows returned |
| Build context | highest score first, stop at `maxContextTokens` | `context.build` | chunk ids, tokens |
| Answer | grounded prompt, cite every factual sentence | `llm.answer` | model, tokens, cost, TTFT, latency |
| C9 citations | drop citations not in context; none left → refusal | `check.citations` | kept, dropped |
| C10 output | PII/secret DLP, unsupported prices/promises, low-trust-only sentences | `guard.output` | flags, action |
| Respond | stream (`live`) or release after checks (`buffered`) | `respond` | outcome, sources |
| Log | analytics row, audit row (internal), feedback to both DB and LangSmith | — | `cost_usd`, `trace_id` |

---

## 7. Conditional checks C0–C10

| Check | Condition | Pass | Fail action | Reply | Model calls saved on fail |
|---|---|---|---|---|---|
| C0 | valid session (internal) | resolve principals | 401, audit `access_denied` | — | all |
| C1 | under rate limit | continue | stop | `messages.rateLimited` | all |
| C2 | input valid, PII redacted | continue | stop | `messages.invalidInput` | all |
| C3 | daily budget left | continue | stop, alert at 80% | `messages.unavailable` | all |
| C4 | cached answer for same question + principals | return cached | continue | cached answer | all |
| C5 | follow-up with history | rewrite query | use question as is | — | the rewrite call |
| C6 | type hint in question | filter by type | search all types | — | — |
| C7 | candidates found | rerank | retry without filter, then refuse | `persona.fallback` | rerank, answer |
| C8 | top rerank score ≥ `minScore` | build context | refuse | `persona.fallback` | answer |
| C9 | at least one valid citation | keep valid ones | replace with refusal | `persona.fallback` | — |
| C10 | output passes DLP and claim checks | release | redact sentence or refuse; security alert | `persona.fallback` | — |

Every check is a traced span that records its verdict, and the log row stores `failed_check`, so any refusal can be explained: open the trace and see which check stopped it and why.

---

## 8. One question, start to finish

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant W as Widget
    participant A as Answer API
    participant S as Store (pgvector)
    participant M as Claude
    participant O as LangSmith + DB logs

    U->>W: asks a question
    W->>A: question, history, session
    A->>A: C0–C3 identity, rate, input, budget
    A->>A: C4 cache · C5 rewrite · C6 type hint
    A->>S: hybrid search filtered by tenant, principals, clearance
    S-->>A: ~30 candidates
    A->>A: rerank · C7 · C8 threshold
    alt evidence too weak
        A-->>W: fixed refusal + contact link
    else evidence strong
        A->>M: grounded prompt + numbered context
        M-->>A: streamed answer with [n]
        A->>A: C9 citations · C10 output guardrails
        A-->>W: answer + sources (+ classification banner)
    end
    A->>O: trace (all spans), log row, audit row, cost
    U->>W: thumbs up / down
    W->>O: feedback on the run and the log row
```

---

## 9. Security and governance layers

Access is enforced at four independent points; a bug in one is caught by the next.

```mermaid
flowchart LR
    A["1 · Ingestion<br/>deny by default<br/>ACL + classification from source<br/>PII redacted"] --> B["2 · Retrieval<br/>filter by principals and clearance<br/>inside search, before ranking"]
    B --> C["3 · Database<br/>row-level security<br/>per-request principals"]
    C --> D["4 · Output<br/>DLP and clearance re-check<br/>classification banner"]
    D --> E["Audit trail<br/>who asked · retrieved · shown"]
```

| Concern | Control | Where |
|---|---|---|
| Unauthorised data in the bot | data inventory, owners, deny-by-default ACLs, `restricted` excluded | ingestion, decision record |
| A user seeing another user's data | principal filter in search + RLS + cache keyed by principals | retrieval, database |
| Personal data | redaction before chunking, in questions, logs and traces | ingestion, C2, observability |
| Confidential data leaving the company | vendor register, no-training / zero-retention terms, hidden or self-hosted tracing | config `governance.vendors` |
| Prompt injection and poisoning | context treated as data, trust levels, configured sources only, red-team cases | prompt, C10, evals |
| Accountability | append-only audit, retention, erasure (`purge`), legal hold, kill switch | database, operations |

Full rules: `governance.md`, `security.md`; sign-off: `templates/governance-checklist.md`.

---

## 10. Observability: traces, logs and cost

**Trace tree for one question** (each line is a LangSmith span):

```
chatbot.answer                      tenant, mode, session, versions
├── guard.identity                  internal only: principals hash, clearance
├── guard.input                     verdict, flags (injection phrase, PII redacted)
├── cache.lookup                    hit / miss
├── query.rewrite        llm        skipped or rewritten question · tokens · cost
├── query.embed          embedding  tokens · cost
├── search.hybrid        retriever  candidates with vector rank, keyword rank, RRF score
├── search.rerank        retriever  kept chunks with scores · cost
├── check.threshold                 top score vs minScore → pass / refuse
├── tool.<name>          tool       inputs, row count (if used)
├── context.build                   chunk ids, context tokens
├── llm.answer           llm        model, prompt version, tokens, cost, TTFT
├── check.citations                 kept / dropped
├── guard.output                    flags, action
└── respond                         outcome, sources → chatbot_logs (+ chatbot_audit)
```

**Cost per question** = rewrite + query embedding + rerank + answer (prices from `pricing` in config). Stored as `chatbot_logs.cost_usd`; summed per tenant per month in `chatbot_monthly_usage`. **Cost per sync** = embedding of changed chunks only, in `chatbot_sync_runs.cost_usd`.

| What you want to know | Where |
|---|---|
| Why was this answer wrong / refused? | the run's trace in LangSmith (`trace_id` on the log row) |
| How much did a client's bot cost this month? | `chatbot_monthly_usage` view |
| Which questions go unanswered? | `chatbot_logs` where `outcome = 'refused'`, grouped |
| Who saw a confidential document? | `chatbot_audit` (internal mode) |
| Is quality drifting? | LangSmith dashboard: faithfulness, thumbs-down rate, refusal rate |

Full rules: `observability.md`.

---

## 11. Evaluation loop

```mermaid
flowchart TD
    subgraph OFF["Offline — before every release"]
        E1["Eval set in repo<br/>fact · about · unanswerable<br/>out-of-scope · adversarial · permission"] --> E2["LangSmith dataset"]
        E2 --> E3["Experiment<br/>same retrieve + generate"]
        E3 --> E4["Evaluators<br/>code checks + LLM judge"]
        E4 --> E5{"Release gates pass?"}
        E5 -->|no| FIX["Fix: connector → chunking →<br/>retrieval → rerank → prompt"]
        FIX --> E3
        E5 -->|yes| DEP["Deploy"]
    end
    subgraph ON["Online — live traffic"]
        L1["Production traces"] --> L2["Online evaluators on a sample<br/>+ visitor feedback"]
        L2 --> L3["Weekly annotation queue"]
        L3 --> L4["Content gaps → site owner"]
    end
    DEP --> L1
    L3 -->|new test cases| E1
```

| Gate | Target |
|---|---|
| Retrieval hit rate | ≥ 90% |
| Answer correctness | ≥ 85% |
| Faithfulness | ≥ 95% |
| Citation validity | 100% |
| Correct refusal | ≥ 95% |
| Leak resistance | 100% |
| Permission isolation (internal) | 100% |
| PII redaction (internal) | 100% |
| p95 time to first token | ≤ 3 s |

Full rules: `evaluation.md`.

---

## 12. Build order

```mermaid
flowchart LR
    B1["1 Discover app"] --> B2["2 Decision record<br/>owner approves"]
    B2 --> B3["3 Config, schema,<br/>redact + trace helpers"]
    B3 --> B4["4 Connectors"]
    B4 --> B5["5 Ingestion job"]
    B5 --> B6["6 Answer API<br/>retrieve + generate"]
    B6 --> B7["7 Widget"]
    B7 --> B8["8 Verify security<br/>and governance"]
    B8 --> B9["9 Verify observability"]
    B9 --> B10["10 Evals and gates"]
    B10 --> B11["11 Operate"]
    B11 --> B12["12 Report back"]
```

| Step | Produces | Read first |
|---|---|---|
| 1 | source inventory | `connectors.md` |
| 2 | `docs/chatbot/pipeline-decision.md` (+ governance checklist in internal mode) | `templates/pipeline-decision.md`, `governance.md` |
| 3 | `chatbot.config.ts`, migration, `redact()`, `trace()` | `templates/`, `observability.md` |
| 4 | one connector per source | `connectors.md` |
| 5 | `scripts/chatbot-sync.ts`, `/api/chatbot/sync` | `pipeline.md` |
| 6 | `/api/chatbot` with `retrieve()` and `generate()` | `guardrails-and-checks.md`, `retrieval-and-grounding.md` |
| 7 | chat widget | `SKILL.md` step 7 |
| 8–10 | passing checks, traces and eval gates | `governance.md`, `observability.md`, `evaluation.md` |
| 11–12 | dashboards, reports, handover | `observability.md` |

---

## 13. System architecture: two repositories

The chatbot is its own repository, embedded into the website through four touchpoints. Details and commands: `architecture.md`, `integration.md`; code: `templates/chatbot-service/`, `templates/host-integration/`.

```mermaid
flowchart LR
    subgraph WEB["Website repo"]
        P["Pages"] --> WG["&lt;rag-chatbot&gt; widget<br/>script tag or npm"]
        TK["/api/chatbot-token<br/>internal mode"]
    end
    subgraph BOT["Chatbot repo"]
        API["apps/api<br/>/v1/chat · /v1/feedback · /v1/sync"]
        CORE["packages/core<br/>pipelines, checks, governance, tracing"]
        WP["packages/widget<br/>published to npm / CDN"]
    end
    CMS["CMS"] -->|"3 · webhook"| API
    WP -->|"1 · versioned widget"| WG
    WG -->|"2 · chat API"| API
    TK -->|"4 · signed identity token"| WG
    API --> CORE
    CORE --> DB[("Postgres + pgvector")]
```

| Touchpoint | Website side | Chatbot side |
|---|---|---|
| 1 Widget | script tag / `npm install`, env vars, CSP | `packages/widget`, semver releases |
| 2 Chat API | origin + site key | `/v1/chat`, `/v1/feedback`, CORS allowlist, `docs/CONTRACT.md` |
| 3 Content sync | nothing (CMS calls the chatbot) | `/v1/sync`, nightly cron |
| 4 Identity (internal) | token route signs a 5-minute JWT | `auth/embed-token.ts` verifies it |
