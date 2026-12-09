# AI governance checklist — <Bot name> (<tenant>)

Mandatory before go-live in `internal` mode; recommended in `public` mode. Review at least every six months and after any change to sources, models, prompts or access rules. Keep the completed checklist with the decision record — it is the evidence pack for a client's security, DPO or audit review. This checklist is engineering guidance, not legal advice: have the client's legal/DPO confirm the compliance items.

Date: <YYYY-MM-DD> · Mode: public / internal · Reviewers: <data owner>, <security/IT>, <product owner>

## A. Scope and data
- [ ] Purpose of the bot and its users are written down; the bot does not make or drive decisions about people (hiring, credit, grading, discipline).
- [ ] Data inventory complete: every source has an owner, classification, legal basis, retention and access source (decision record §3).
- [ ] `restricted` data is excluded, or written sign-off + isolated deployment exist.
- [ ] Transactional data is served by read-only, permission-scoped tools, not embedded.
- [ ] Low-trust sources (anyone can write) are excluded or marked `trust: low`.

## B. Access control
- [ ] Users authenticate with the organisation's SSO / the app's login; tenant and identity come from the verified session.
- [ ] Every ingested document has allowed principals read from the source system; documents without readable permissions are skipped.
- [ ] Retrieval filters by principals and clearance inside the search, before ranking.
- [ ] Row-level security enforces the same filter with per-request principals (tested with a direct query).
- [ ] Answer cache keyed by principals, or disabled.
- [ ] Permission eval cases pass at 100%.

## C. Privacy
- [ ] PII scan and redaction run before chunking; tested end to end (index, answer, logs, traces).
- [ ] Privacy notice updated: the assistant, what is logged, which processors are used, retention.
- [ ] Data subject requests: access, correction and erasure (`purge`) process documented and tested.
- [ ] Retention enforced for documents, logs, traces and audit; legal-hold process defined.

## D. Vendors and models
- [ ] Processor register complete (LLM, embeddings, rerank, tracing, hosting): purpose, data, region, terms.
- [ ] No training on prompts/outputs; zero data retention where required; region meets residency rules.
- [ ] Confidential text is not sent to third-party tracing (self-hosted, hidden inputs/outputs, or off).
- [ ] Model versions pinned; a model change requires an eval run and a change-log entry.

## E. Safety and quality
- [ ] Grounded-only prompt, threshold refusal, citation verification and output DLP in place (C8–C10).
- [ ] Eval gates met (correctness, faithfulness, refusal, leak resistance, permission isolation, PII).
- [ ] Red-team session done (prompt injection, exfiltration, injected documents); findings fixed or accepted with a reason.
- [ ] UI states it is an AI assistant, shows sources, and links to a human contact.

## F. Operations
- [ ] Append-only audit trail records who asked, what was retrieved and what was shown.
- [ ] LangSmith/DB observability verified; alerts configured (errors, cost, permission-denied spikes, thumbs-down trend).
- [ ] Kill switch tested; incident response owner and steps written (report → contain → purge → notify).
- [ ] Rate limits and spend caps set per user and per tenant.
- [ ] Secrets in a secret manager, least-privilege read-only connector credentials, separate keys per environment.

## G. Compliance mapping (confirm with legal/DPO)
- [ ] India DPDP Act 2023 · [ ] GDPR / UK GDPR (DPIA if large-scale personal data) · [ ] EU AI Act transparency · [ ] ISO/IEC 42001 / ISO 27001 / SOC 2 evidence · [ ] sector rules: <…>

## Sign-off
| Role | Name | Date | Signature / approval link |
|---|---|---|---|
| Data owner | | | |
| Security / IT | | | |
| Product owner | | | |

## Change log
| Date | Change | Eval run | Approved by |
|---|---|---|---|
