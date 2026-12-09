# develop-chatbot — a Claude Code skill for governed RAG chatbots

![develop-chatbot: governed RAG chatbots, one pipeline](assets/social-preview.png)

One source of truth for building RAG chatbots in any application: a public **"ask this website"** bot, or an **internal knowledge bot** over an organisation's documents, meetings, wikis, tickets and databases. It gives Claude Code (and the developer) a fixed, reviewed pipeline instead of reinventing one per project:

- **Connectors** for a CMS (Sanity), a crawled website, databases, files, drives, wikis, meeting notes and ticketing tools — plus read-only tools for live transactional data.
- **Governed ingestion**: classification, access lists read from the source system, PII redaction, retention, deny by default.
- **Permission-aware hybrid retrieval**: vector + keyword search merged with Reciprocal Rank Fusion, filtered by the user's access before ranking, then reranked.
- **Grounded generation**: Claude answers only from retrieved sources, cites every claim, and refuses when the evidence is weak; citations are verified on the server.
- **Guardrails**: ten conditional checks (C0–C10) from identity and rate limits to output DLP, each with a fixed action.
- **Observability and cost**: every stage traced in LangSmith, every question and sync run logged with tokens and cost; monthly per-client cost reports.
- **Evaluation**: a test set with release gates (including permission-isolation tests), offline experiments and online evals.
- **AI security and governance**: audit trail, vendor register, retention and erasure, incident response, compliance mapping, and a sign-off checklist.

## The pipeline on one page

![RAG pipeline key-point matrix](assets/rag-matrix-wallpaper-1440p.png)

The whole pipeline on one page: 16 areas, 8 key points each. Also available as a 4K desktop wallpaper ([`assets/rag-matrix-wallpaper-4k.png`](assets/rag-matrix-wallpaper-4k.png)); the source is [`assets/rag-matrix-wallpaper.html`](assets/rag-matrix-wallpaper.html).

## Install

Personal (available in every project):

```bash
git clone https://github.com/niharika-dhande/develop-chatbot.git ~/.claude/skills/develop-chatbot
```

Per project (shared with everyone working on that repo): clone or copy it into `.claude/skills/develop-chatbot/` in the project.

Claude Code picks the skill up automatically. Ask for a chatbot ("add a RAG bot to this site", "build a knowledge bot over our Drive and meeting notes") or name it ("use develop-chatbot").

## Quick start

```bash
# next to your website repo
node ~/.claude/skills/develop-chatbot/scripts/scaffold.mjs --dest ../<client>-chatbot --tenant <client> --site-url https://<site>
cd ../<client>-chatbot && npm install && cp .env.example .env
npm run db:up && npm run db:migrate && npm run sync -- --scope full && npm run dev
```

Then embed the widget in the website (`references/integration.md`).

## How it works

The complete flow — every pipeline, conditional check, trace and eval gate as diagrams — is in [`references/pipeline-flow.md`](references/pipeline-flow.md).

The skill walks through twelve steps: discover the app's data → write a pipeline decision record and get it approved → scaffold config and storage → connectors → ingestion → answer API → widget → verify security and governance → verify observability → evaluate → operate → report. No code is written before the decision record is approved, and nothing ships without passing the eval gates.

```
SKILL.md                         the workflow and non-negotiables (start here)
scripts/scaffold.mjs             creates a new chatbot repository from the templates
references/
  architecture.md                chatbot as its own repo: contract, layout, deploy, security boundaries
  integration.md                 commands for both repos: embed, env, CSP, webhooks, local dev, releases
  pipeline-flow.md               the complete flow as diagrams and tables (see the system at a glance)
  pipeline.md                    stage-by-stage rules and data model
  connectors.md                  public, internal and tool connectors
  retrieval-and-grounding.md     search, rerank, prompt, citations, languages
  guardrails-and-checks.md       guardrails, hybrid search steps, checks C0–C10
  observability.md               LangSmith span design, logs, cost, alerts
  evaluation.md                  eval set, LangSmith experiments, release gates
  security.md                    threat model and controls
  governance.md                  modes, classification, ACLs, PII, audit, retention, compliance
templates/
  chatbot-service/               reference implementation: apps/api (Hono), packages/core, packages/widget, migrations, scripts
  host-integration/              website side: Next.js widget component, token route, HTML snippet
  pipeline-decision.md           decision record for the owner to approve
  governance-checklist.md        go-live sign-off
  chatbot.config.example.ts      per-app configuration
  schema.sql                     Postgres + pgvector schema, RLS, audit, hybrid search function
  connector.example.ts           connector interface and skeleton
  system-prompt.md               the grounded answer prompt
  eval-set.example.jsonl         eval set format
```

## Defaults

Postgres + pgvector (e.g. Supabase) as the store, Claude for answers, Voyage AI for embeddings and reranking, LangSmith for tracing and evals. All are configuration: model names, the embedding dimension and prices live in `chatbot.config.ts`, so check the providers' current model names and prices when you build.

## Status and disclaimer

This is a design-and-build guide with a reference implementation, not a packaged library: the scaffold generates a chatbot repository that type-checks and builds, and Claude Code completes the client-specific parts (connectors, config, persona) following the guide. The SQL schema and templates should be reviewed and tested in your environment. Compliance notes (DPDP Act, GDPR, EU AI Act, ISO/IEC 42001, SOC 2) are engineering guidance, not legal advice.

## Contributing

Anyone can use, clone and pull this skill. Changes come in only through pull requests from a fork, and the owner reviews and merges each one; `main` is protected against direct and force pushes. See [CONTRIBUTING.md](CONTRIBUTING.md) for the steps. Keep changes generic (no client data), update the eval guidance when behaviour changes, and record notable changes in the changelog below.

## Changelog

- **1.2.1** — added `assets/`: the RAG pipeline key-point matrix as a 4K and 1440p wallpaper, and a 1280×640 social preview card, each with its HTML source.
- **1.2.0** — separate-repository architecture and integration guide, reference implementation of the chatbot service (API, core pipeline with checks C0–C10, tracing and cost logging, embeddable widget), website-side templates, and `scripts/scaffold.mjs`.
- **1.1.0** — added `references/pipeline-flow.md`: the complete pipeline flow as Mermaid diagrams and tables.
- **1.0.0** — initial release: public and internal modes, governed ingestion, permission-aware hybrid retrieval, guardrails C0–C10, LangSmith observability and cost tracking, evaluation gates, governance checklist.

## Licence

MIT — see [LICENSE](LICENSE). Created by Niharika Dhande ([Prompt at Work](https://promptatwork.com)).
