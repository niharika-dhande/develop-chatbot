# __TENANT__ chatbot

The RAG chatbot service for __SITE_URL__, built with the `develop-chatbot` skill. It is a separate repository from the website; the website embeds the widget and calls this API through the contract in [`docs/CONTRACT.md`](docs/CONTRACT.md).

```
apps/api           HTTP layer (Hono): /v1/chat, /v1/feedback, /v1/sync, /v1/health, /v1/widget.js
packages/core      pipeline: connectors, ingestion, retrieval, generation, guardrails, governance, tracing
packages/widget    <rag-chatbot> web component + React wrapper, published as __WIDGET_PACKAGE__
db/migrations      Postgres + pgvector schema
scripts            migrate, sync, eval
docs               CONTRACT.md (API contract), chatbot/ (decision record, eval set, governance checklist)
```

## Run locally

```bash
npm install
cp .env.example .env          # fill in the keys
npm run db:up && npm run db:migrate
npm run sync -- --scope full
npm run dev                   # http://localhost:4000
```

Point the website at it: `NEXT_PUBLIC_CHATBOT_API_URL=http://localhost:4000`, `NEXT_PUBLIC_CHATBOT_SITE_KEY=<security.siteKey>`, `NEXT_PUBLIC_CHATBOT_WIDGET_VERSION=local`.

## Everyday commands

| Command | Does |
|---|---|
| `npm run sync -- --scope full` | full sync + reconcile (nightly cron runs the same) |
| `npm run sync -- --document sanity:<id>` | re-sync one document |
| `npm run eval` | run `docs/chatbot/eval-set.jsonl`; non-zero exit on failures (CI gate) |
| `npm run typecheck` | type-check every package |
| `npm run build -w packages/widget` then `npm publish -w packages/widget` | release the widget (on a `widget-vX.Y.Z` tag) |

## Configuration

`packages/core/src/chatbot.config.ts`: tenant, mode, persona, sources, models, retrieval thresholds, limits, allowed origins, site key, governance and prices. Secrets live in `.env` only.
