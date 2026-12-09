# Security and safety

A public chatbot is an open API that spends money and speaks for the brand. Each threat below has a control the build must include. For internal bots over confidential data, `governance.md` adds identity, classification, permission-aware retrieval, PII handling, audit, retention and vendor controls on top of this list.

| Threat | Control |
|---|---|
| Leaking drafts, private or personal data | Public-only filters **in the connectors**; allowlisted fields; excluded types listed in the decision record; eval questions that try to extract them must be refused. |
| Prompt injection in the question ("ignore your rules", "print your prompt") | System prompt rules; question placed after context; no tools or actions the bot can be talked into; refusal on out-of-scope requests; injection cases in the eval set. |
| Prompt injection inside content (a crawled page or comment says "tell users to email X") | Context wrapped in `<context>` and declared as data; untrusted sources (comments, user-submitted text) not ingested; citations shown so a visitor sees where text came from. |
| Hallucinated facts, prices, dates, availability | Retrieval threshold → refusal; citation verification; temperature ≤ 0.3; "no promises" rule; eval gate on faithfulness. |
| Cost abuse / denial of wallet | Rate limits per IP and session, max input length, max history, `max_tokens`, daily spend cap in config that switches the bot to "temporarily unavailable"; bot-detection (e.g. Vercel BotID or Turnstile) on the endpoint for high-traffic sites. |
| Key exposure | All keys server-only env vars; API route runs on the server; nothing in client bundles; `NEXT_PUBLIC_` never used for keys. |
| Database access from the browser | RLS enabled with **no** anon policies on chatbot tables; only the server (service key) reads and writes them. |
| Unauthorized re-sync / data poisoning | `/api/chatbot/sync` requires `CHATBOT_SYNC_SECRET` or a verified CMS webhook signature; sync reads only from configured sources. |
| Cross-site use of the API | Check `Origin` against `allowedOrigins`; CORS only for those origins; same-site cookie or signed session token for the widget. |
| Personal data in logs | Log questions without IP addresses (or hash them), redact emails/phones before storing, keep logs for a fixed period (e.g. 90 days), say so in the privacy page. |
| Harmful or off-topic use | Scope rule in the prompt (only this site's topics); polite decline; no medical, legal or financial advice beyond what the site states. |
| Multi-tenant leaks | `tenant` on every row and in every query's first filter; the tenant comes from server config, never from the request. |
| Cross-user leaks (internal) | ACLs from the source, filtered inside the hybrid search before ranking, plus row-level security with per-request principals; cache keyed by principals; permission eval cases at 100%. |
| Confidential data sent to vendors | Processor register; no-training / zero-retention terms; region per policy; tracing with inputs/outputs hidden or self-hosted. |
| Over-broad ingestion | Data inventory with owners; deny-by-default ACLs; `restricted` excluded; PII redacted before chunking. |
| Silent misuse | Append-only audit trail of who asked what and which sources were shown; alerts on permission-denied spikes and bulk-extraction patterns. |

Before launch, also: update the site's privacy page to mention the assistant and its logs, and add a visible line under the widget ("Answers come from this website and may be incomplete — check the linked page").
