# Chatbot API contract — v1

What websites embedding this chatbot may rely on. Change it only with a version bump: additive changes stay in `v1`; breaking changes go to `/v2/` while `/v1/` keeps working until every host has moved.

Base URL: production `https://chatbot.__SITE_HOST__`, local `http://localhost:4000`.

## Headers on browser calls

| Header | Value | Notes |
|---|---|---|
| `Origin` | the website origin | must be in `security.allowedOrigins` |
| `X-Site-Key` | the tenant's public site key (`pk_…`) | identifies the tenant; not a secret |
| `Authorization` | `Bearer <embed token>` | internal mode only; JWT signed by the website (below) |
| `Content-Type` | `application/json` | |

## POST /v1/chat

Request:

```json
{
  "question": "Who is Niharika and what does she do?",
  "history": [{ "role": "user", "content": "…" }, { "role": "assistant", "content": "…" }],
  "sessionId": "random id kept by the widget",
  "pageUrl": "https://example.com/training"
}
```

Response: `application/x-ndjson`, one JSON event per line, in this order:

| Event | Fields | Meaning |
|---|---|---|
| `meta` | `traceId?` | request accepted |
| `delta` | `text` | streamed answer text (live mode); append |
| `replace` | `text` | replace everything shown so far (refusals, fixed replies, checked text in buffered mode or after an output-check edit) |
| `sources` | `sources: [{n, title, url}]`, `banner?` | sources cited as `[n]` in the text; `banner` = classification label in internal mode |
| `done` | `outcome`, `logId` | `answered` · `refused` · `rejected` · `unavailable` · `error`; `logId` is used for feedback |

Errors before streaming: `400` invalid body, `403` origin or site key not allowed.

## POST /v1/feedback

```json
{ "logId": 123, "score": 1, "comment": "optional, ≤ 1000 chars" }
```

`score` is `1` (helpful) or `-1` (not helpful). Response `{ "ok": true }`.

## POST /v1/sync (server-to-server)

- **Sanity webhook**: signed with `SANITY_WEBHOOK_SECRET`; body `{ "_id": "...", "operation": "create" | "update" | "delete" }` → syncs that document.
- **Cron / CLI**: `Authorization: Bearer $CHATBOT_SYNC_SECRET`; body `{}` (full), `{ "source": "sanity" }` or `{ "documentId": "sanity:<id>" }`.

Response `{ "ok": true, "runId": 42, "counts": { … } }`.

## GET /v1/health

`{ "ok": true, "tenant": "…", "mode": "public" | "internal" }`

## GET /v1/widget.js

Development only: the built widget, so a local website can load it before it is published.

## Embed token (internal mode)

HS256 JWT signed with `CHATBOT_EMBED_SECRET` (shared by the website server and the chatbot), lifetime ≤ 5 minutes:

```json
{ "sub": "<user id>", "tenant": "__TENANT__", "groups": ["finance"], "roles": ["manager"], "clearance": "confidential",
  "iss": "<siteUrl from config>", "aud": "chatbot", "iat": 0, "exp": 0 }
```

The chatbot takes identity only from this token. `clearance` is optional; the chatbot also maps roles via `access.clearanceByRole` and never goes above `confidential`.

## Widget element

```html
<rag-chatbot api-url="…" site-key="pk_…" token-url="/api/chatbot-token"
             title="…" greeting="…" accent="#2563eb" position="right"></rag-chatbot>
```

`token-url` only in internal mode (a same-origin route on the website that returns `{ "token": "…" }`).

## Deploy (Vercel)

Create `apps/api/api/[[...route]].ts` with `export { GET, POST, OPTIONS } from "../src/vercel";` and `export const config = { maxDuration: 60 };`, set the project root to `apps/api`, and add the env vars from `.env.example`.
