# Architecture: the chatbot as its own repository

The chatbot is a **separate product** that plugs into a website or web app through a small, versioned contract. The website never contains RAG code; the chatbot never contains website code. That keeps both easy to change, lets one chatbot codebase serve many client sites, and keeps confidential-data code out of a public website repo.

## Repository topology

```mermaid
flowchart LR
    subgraph WEB["Website repo — e.g. promptatwork-web"]
        W1["Pages, CMS client, auth"]
        W2["Widget embed<br/>script tag or npm package"]
        W3["Token route<br/>internal mode only"]
    end
    subgraph BOT["Chatbot repo — e.g. promptatwork-chatbot"]
        B1["apps/api<br/>chat, feedback, sync, health"]
        B2["packages/core<br/>connectors, ingest, retrieve, generate,<br/>guardrails, trace, governance"]
        B3["packages/widget<br/>web component + React wrapper"]
        B4["db/migrations · scripts · evals"]
    end
    CMS["CMS e.g. Sanity"]
    DB[("Postgres + pgvector")]
    LS["LangSmith"]
    CDN["npm / CDN<br/>versioned widget"]

    B3 -->|publish vX.Y.Z| CDN
    CDN --> W2
    W2 -->|"POST /v1/chat"| B1
    W3 -->|"signed embed token"| W2
    CMS -->|"webhook → /v1/sync"| B1
    B1 --> B2
    B2 --> DB
    B2 --> LS
    B2 -->|"connectors read content"| CMS
```

| Repo | Owns | Deploys to |
|---|---|---|
| **Website** (existing) | pages, design, CMS rendering, user login | its own host (e.g. Vercel) |
| **Chatbot** (new) | ingestion, retrieval, generation, guardrails, governance, observability, evals, the widget | API on its own host (Vercel, Render, Fly, a container); widget to npm + CDN |

**Recommended default: two repositories.** Choose a monorepo (website and chatbot as workspaces of one repo) only when one small team owns both, the bot is public-mode only, and the site will never get a second bot. Even then keep the same folder boundary (`apps/web`, `apps/chatbot-api`, `packages/chatbot-*`) so it can be split later.

**One chatbot repo per client** is the default for client work: isolation of data, keys, deploys and contracts. A multi-tenant "chatbot platform" (one repo, many `tenant`s in config and DB) is an option once you run several public-mode bots with identical needs; internal-mode clients normally keep their own repo and database.

## The integration contract — four touchpoints

Everything the two repos share is listed here. Anything not in this list must not cross the boundary.

| # | Touchpoint | Direction | What crosses | Defined in |
|---|---|---|---|---|
| 1 | **Widget embed** | website → loads widget | `<rag-chatbot>` element with attributes `api-url`, `site-key`, optional `token-url`, `title`, `greeting`, `accent` | `packages/widget`, `integration.md` |
| 2 | **Chat API** | widget → chatbot API | `POST /v1/chat`, `POST /v1/feedback`; NDJSON stream of events | `templates/chatbot-service/docs/CONTRACT.md` |
| 3 | **Content sync** | CMS → chatbot API | webhook to `POST /v1/sync` (signed); nightly cron in the chatbot repo | `connectors.md`, `CONTRACT.md` |
| 4 | **Identity** (internal mode) | website → widget → chatbot | short-lived signed **embed token** (JWT) with user id, principals, clearance | `governance.md`, `integration.md` |

Rules:
- The API is versioned in the path (`/v1/…`). Breaking changes go to `/v2/` while `/v1/` keeps working until every host has moved.
- The widget follows semver. Hosts pin an exact version (`@1.4.2`) and upgrade deliberately (Dependabot/Renovate PR on the host repo).
- The **site key** is public (it identifies the tenant); it is not a secret. Security comes from the origin allowlist (CORS), rate limits and, in internal mode, the signed embed token.
- The website never calls Claude, Voyage, LangSmith or the vector database. It never holds those keys.

## Chatbot repo layout

```
<client>-chatbot/
├── package.json                  npm workspaces + scripts (dev, build, sync, eval, db:*)
├── docker-compose.yml            local Postgres + pgvector
├── .env.example                  every server secret, documented
├── db/migrations/001_init.sql    from templates/schema.sql
├── docs/CONTRACT.md              the API contract the website relies on
├── apps/
│   └── api/                      HTTP layer only (Hono): CORS, routes, streaming
│       └── src/{index.ts,server.ts}
├── packages/
│   ├── core/                     all pipeline logic, framework-free and testable
│   │   └── src/
│   │       ├── chatbot.config.ts      per-client config (from templates/)
│   │       ├── config.ts db.ts trace.ts redact.ts cost.ts
│   │       ├── providers/        llm.ts embeddings.ts rerank.ts
│   │       ├── connectors/       types.ts sanity.ts website.ts index.ts
│   │       ├── ingest/           chunk.ts sync.ts
│   │       ├── answer/           checks.ts retrieve.ts generate.ts citations.ts prompt.ts answer.ts
│   │       └── auth/embed-token.ts
│   └── widget/                   the embeddable UI, published to npm/CDN
│       └── src/{index.ts,react.tsx}
└── scripts/{sync.ts,eval.ts}
```

Layering rule: `apps/api` → `packages/core` → providers/DB. `packages/widget` depends on nothing but the contract. Core never imports from the API; the API holds no pipeline logic. That is what lets the same core run behind a different framework (Next.js route handlers, Express, a queue worker) without changes.

## Runtime view

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser (website page)
    participant H as Website server
    participant A as Chatbot API
    participant C as Core pipeline
    participant D as Postgres + pgvector
    B->>B: loads widget vX.Y.Z from CDN / npm bundle
    opt internal mode
        B->>H: GET /api/chatbot-token (with the site's login cookie)
        H-->>B: embed token (JWT, 5 min)
    end
    B->>A: POST /v1/chat (site key, token, question)
    A->>A: CORS origin check, site key → tenant
    A->>C: answer(question, identity)
    C->>D: permission-filtered hybrid search
    C-->>A: stream events
    A-->>B: NDJSON: meta, delta…, sources, done
```

## Environments

| Website env | Chatbot API URL | Database | LangSmith project |
|---|---|---|---|
| local (`localhost:3000`) | `http://localhost:4000` | docker Postgres | `<tenant>-chatbot-dev` |
| preview (PR deploys) | chatbot staging URL | staging DB | `<tenant>-chatbot-staging` |
| production | chatbot production URL | production DB | `<tenant>-chatbot-prod` |

The chatbot's `security.allowedOrigins` lists every website origin per environment (including the preview URL pattern if you want the bot on previews).

## Deployment

- **API**: any Node 20+ host. On Vercel, deploy `apps/api` with Hono's Vercel adapter; set `maxDuration` high enough for streaming answers and run full syncs as a CLI/cron job, not inside a request. Containers (Render, Fly, Cloud Run) run `apps/api/src/server.ts` directly.
- **Database**: Supabase or any managed Postgres with pgvector; run `db/migrations` in order.
- **Cron**: nightly `npm run sync -- --scope full` (Vercel cron hitting `/v1/sync`, GitHub Actions schedule, or the host's scheduler).
- **Widget**: `npm publish` from `packages/widget` on a version tag; jsDelivr serves it from npm automatically (`https://cdn.jsdelivr.net/npm/<package>@<version>/dist/widget.js`). The API can also serve `/v1/widget.js` for development.
- **CI**: typecheck, unit tests, eval gates (`evaluation.md`) on every PR to the chatbot repo; publish the widget only from tags.

## Security boundaries

- Secrets (Anthropic, Voyage, LangSmith, DB, sync secret, embed-token secret) exist only in the chatbot repo's environment — except `CHATBOT_EMBED_SECRET`, which the website also holds in internal mode to sign tokens (or use an asymmetric key: website signs with a private key, chatbot verifies with the public key / JWKS).
- CORS: only `allowedOrigins`; no wildcard. The widget sends no cookies to the chatbot API.
- The website's Content-Security-Policy must allow the widget script origin and the API origin (`integration.md`).
- Each repo has its own access control on GitHub; client/internal-mode chatbot repos stay private even when the website is public.
