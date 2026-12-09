# Integration: embedding the chatbot in a website and working on both as one system

Read `architecture.md` first. This file is the step-by-step: what to run in the **chatbot repo**, what to add to the **website repo**, and how to develop, release and upgrade them together.

## Part A — Create the chatbot repo

From the folder that holds the website repo (so the two sit side by side):

```bash
# 1. scaffold the chatbot repo from this skill
node ~/.claude/skills/develop-chatbot/scripts/scaffold.mjs \
  --dest ../<client>-chatbot --tenant <client> --site-url https://<client-site> \
  --widget-package @<npm-scope>/chatbot-widget

cd ../<client>-chatbot

# 2. install and configure
npm install
cp .env.example .env            # fill in keys (see the table in .env.example)

# 3. local database and schema
npm run db:up                    # Postgres + pgvector in Docker on :54329
npm run db:migrate

# 4. first sync and a smoke test
npm run sync -- --scope full
npm run dev                      # API on http://localhost:4000, widget at /v1/widget.js
curl -N -X POST http://localhost:4000/v1/chat \
  -H 'content-type: application/json' -H 'x-site-key: <site key>' -H 'origin: http://localhost:3000' \
  -d '{"question":"Who is this site about?","sessionId":"dev"}'

# 5. its own GitHub repo (private for client / internal-mode bots)
git add -A && git commit -m "Scaffold chatbot service"
gh repo create <owner>/<client>-chatbot --private --source . --push
```

Then fill `packages/core/src/chatbot.config.ts` and the connectors following `SKILL.md` steps 2–6.

## Part B — Embed it in the website

Pick one embedding method. All of them render the same `<rag-chatbot>` web component.

| Method | Use when | Upgrade by |
|---|---|---|
| **B1. Script tag (CDN)** | any site: Next.js, plain HTML, WordPress, Webflow, Shopify | changing the version in the URL |
| **B2. npm package** | React / Next.js apps that want type-checking and bundling | `npm install <pkg>@<version>` (Dependabot PRs) |
| **B3. iframe** | hosts that forbid third-party scripts | changing the iframe URL; least flexible styling |

### B1 — Script tag (any website)

```html
<script src="https://cdn.jsdelivr.net/npm/@<npm-scope>/chatbot-widget@1.0.0/dist/widget.js" defer></script>
<rag-chatbot
  api-url="https://chatbot.<client-site>"
  site-key="pk_<client>"
  title="Ask <Client>"
  greeting="Hi! Ask me about our courses, services and projects."
  accent="#2563eb"></rag-chatbot>
```

Next.js App Router: use `templates/host-integration/nextjs/ChatbotWidget.tsx` (loads the script with `next/script`, reads the URLs from env) and render `<ChatbotWidget />` once in the root layout.

### B2 — npm package (React / Next.js)

```bash
npm install @<npm-scope>/chatbot-widget@1.0.0
```

```tsx
"use client";
import { Chatbot } from "@<npm-scope>/chatbot-widget/react";

export default function SiteChatbot() {
  return <Chatbot apiUrl={process.env.NEXT_PUBLIC_CHATBOT_API_URL!} siteKey={process.env.NEXT_PUBLIC_CHATBOT_SITE_KEY!} />;
}
```

### B3 — iframe

```html
<iframe src="https://chatbot.<client-site>/v1/embed?siteKey=pk_<client>" title="Chat assistant"
        style="position:fixed;bottom:16px;right:16px;width:400px;height:600px;border:0"></iframe>
```

(Requires an `/v1/embed` page in the API; add it only if B1/B2 are impossible.)

### Website environment variables

| Variable | Where | Example | Secret? |
|---|---|---|---|
| `NEXT_PUBLIC_CHATBOT_API_URL` | website | `http://localhost:4000` / `https://chatbot.<client-site>` | no |
| `NEXT_PUBLIC_CHATBOT_SITE_KEY` | website | `pk_<client>` | no |
| `NEXT_PUBLIC_CHATBOT_WIDGET_VERSION` | website (B1) | `1.0.0` | no |
| `CHATBOT_EMBED_SECRET` | website **server** (internal mode) | 32+ random bytes, same value in the chatbot | **yes** |

### Content-Security-Policy (if the website sets one)

```
script-src  'self' https://cdn.jsdelivr.net;
connect-src 'self' https://chatbot.<client-site>;
```

### Internal mode only — the embed token route

The website already knows who is logged in; it vouches for the user with a short-lived signed token. Copy `templates/host-integration/nextjs/api-chatbot-token-route.ts` to `app/api/chatbot-token/route.ts`, connect it to the site's session, and set `token-url="/api/chatbot-token"` on the widget. The widget fetches a fresh token before each question; the chatbot verifies it (`packages/core/src/auth/embed-token.ts`) and takes the user id, principals and clearance **only** from it.

```bash
npm install jose     # in the website repo, for signing
```

### Content sync from the CMS

Point the CMS at the chatbot, not the website:

- **Sanity**: sanity.io/manage → API → Webhooks → add: URL `https://chatbot.<client-site>/v1/sync`, trigger on create/update/delete, filter to the ingested types, projection `{_id, _type, "operation": delta::operation()}`, secret = `SANITY_WEBHOOK_SECRET` in the chatbot. Keep the website's existing revalidate webhook as it is.
- **Other CMSs / crawl-only sites**: the chatbot's nightly cron is enough; optionally call `/v1/sync` from the CMS's publish hook with `Authorization: Bearer $CHATBOT_SYNC_SECRET`.

### Register the website's origins in the chatbot

`packages/core/src/chatbot.config.ts` → `security.allowedOrigins`: production origin, `http://localhost:3000`, and the preview URL pattern if used. Without this, the browser blocks the calls (CORS).

## Part C — Develop both together as one system

### Side-by-side folders

```
~/Code/<client>/
├── <client>-web/        website repo
├── <client>-chatbot/    chatbot repo
└── <client>.code-workspace
```

`<client>.code-workspace` (open this in VS Code so both repos are one workspace, each with its own git):

```json
{
  "folders": [{ "path": "<client>-web" }, { "path": "<client>-chatbot" }],
  "settings": { "files.exclude": { "**/node_modules": true } }
}
```

Claude Code over both repos at once:

```bash
cd ~/Code/<client>/<client>-web
claude --add-dir ../<client>-chatbot
```

### Run both locally

```bash
# terminal 1 — chatbot
cd <client>-chatbot && npm run db:up && npm run dev        # :4000

# terminal 2 — website, pointed at the local chatbot
cd <client>-web
echo 'NEXT_PUBLIC_CHATBOT_API_URL=http://localhost:4000' >> .env.local
echo 'NEXT_PUBLIC_CHATBOT_SITE_KEY=pk_<client>' >> .env.local
npm run dev                                                  # :3000
```

With **B1** in development, point the script at the local API instead of the CDN (`ChatbotWidget.tsx` does this automatically when `NEXT_PUBLIC_CHATBOT_WIDGET_VERSION=local`: it loads `http://localhost:4000/v1/widget.js`, which the API serves from `packages/widget/dist`; run `npm run build -w packages/widget -- --watch` in the chatbot repo).

With **B2** in development, link the local widget package:

```bash
cd <client>-chatbot/packages/widget && npm run build && npm link
cd ../../../<client>-web && npm link @<npm-scope>/chatbot-widget
# undo before committing: npm unlink @<npm-scope>/chatbot-widget && npm install
```

### A change that touches both repos

1. Change the contract first (`docs/CONTRACT.md` in the chatbot repo); keep it backward compatible or add `/v2`.
2. Implement in the chatbot repo → PR → evals pass → merge → deploy API → if the widget changed, tag `widget-vX.Y.Z` → publish.
3. In the website repo: bump the widget version (B1 env var / B2 `npm install`) → PR with the preview deploy pointed at chatbot staging → merge.
4. Link the two PRs to each other in their descriptions.

### Release and upgrade checklist

| Change | Chatbot repo | Website repo |
|---|---|---|
| Content, prompt, thresholds, connectors | deploy API (eval gates) | nothing |
| Widget UI fix | publish widget patch `1.0.x` | bump version |
| New widget option | publish minor `1.x.0` | bump version, set the new attribute |
| Breaking API change | add `/v2`, keep `/v1` | move widget + calls to v2, then chatbot removes `/v1` later |
| New website origin | add to `allowedOrigins`, deploy | — |

## Troubleshooting

| Symptom | Check |
|---|---|
| Widget doesn't appear | script URL/version; CSP `script-src`; the element is in the page once |
| "Failed to fetch" / CORS error in console | origin missing from `allowedOrigins`; CSP `connect-src`; API URL env var |
| 401 in internal mode | token route reachable and logged in; `CHATBOT_EMBED_SECRET` identical in both repos; clock skew |
| Always "I couldn't find that" | sync ran? (`chatbot_sync_runs`); `minScore` too high; trace shows C8 verdict |
| New CMS content not answered | webhook deliveries in the CMS; `/v1/sync` logs; nightly cron |
