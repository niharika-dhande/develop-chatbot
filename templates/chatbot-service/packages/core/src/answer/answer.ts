// The answer orchestrator: runs C0–C10 in order and yields stream events for the API.
// Event protocol (docs/CONTRACT.md): meta → delta* → (replace)? → sources → done.
import { createHash } from "node:crypto";
import { config } from "../config";
import { sql } from "../db";
import { AuthError, resolveIdentity, type Identity } from "../auth/embed-token";
import type { ChatTurn } from "../providers/llm";
import { currentTraceId, span } from "../trace";
import { cacheKey, checkBudget, checkInput, checkRateLimit, lookupCache, storeCache } from "./checks";
import { generate } from "./generate";
import type { Source } from "./citations";
import { retrieve } from "./retrieve";

export type ChatRequest = {
  question: string;
  history?: ChatTurn[];
  sessionId: string;
  pageUrl?: string;
  authorization?: string; // "Bearer <embed token>" in internal mode
  clientIp?: string;
};

export type StreamEvent =
  | { type: "meta"; traceId?: string }
  | { type: "delta"; text: string }
  | { type: "replace"; text: string }
  | { type: "sources"; sources: Pick<Source, "n" | "title" | "url">[]; banner?: string }
  | { type: "done"; outcome: Outcome; logId: number | null };

type Outcome = "answered" | "refused" | "rejected" | "unavailable" | "error";

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);
const BANNER: Record<number, string> = { 1: "Internal", 2: "Confidential" };

/** Queue-backed async generator so streamed deltas reach the client while the model writes. */
export function answer(req: ChatRequest): AsyncGenerator<StreamEvent> {
  const queue: StreamEvent[] = [];
  let wake: (() => void) | null = null;
  let finished = false;
  const push = (e: StreamEvent) => {
    queue.push(e);
    wake?.();
  };

  const run = span("chatbot.answer", "chain", async () => {
    const started = Date.now();
    const traceId = currentTraceId();
    const sessionHash = hash(`${config.tenant}|${req.sessionId}|${req.clientIp ?? ""}`);
    push({ type: "meta", traceId });

    let identity: Identity | null = null;
    let outcome: Outcome = "answered";
    let failedCheck: string | null = null;
    let flags: string[] = [];
    let answerText = "";
    let sources: Source[] = [];
    let costUsd = 0, inputTokens = 0, outputTokens = 0, ttftMs: number | null = null;
    let topScore: number | null = null;
    let retrievedIds: string[] = [];
    let searchQuestion: string | null = null;
    let cacheHit = false;
    let question = req.question;

    const finish = async (reply?: string) => {
      if (reply !== undefined) {
        answerText = reply;
        push({ type: "replace", text: reply });
      }
      const maxClass = sources.reduce((m, s) => Math.max(m, s.classification), 0);
      push({ type: "sources", sources: sources.map(({ n, title, url }) => ({ n, title, url })), banner: BANNER[maxClass] });
      const [log] = await sql<{ id: number }[]>`
        insert into chatbot_logs (tenant, mode, user_id, session_hash, question, rewritten_question, retrieved, outcome, failed_check,
          guard_flags, cache_hit, top_score, max_classification, answer, cited_urls, latency_ms, ttft_ms, input_tokens, output_tokens,
          cost_usd, trace_id, page_url)
        values (${config.tenant}, ${config.mode}, ${identity?.userId ?? null}, ${sessionHash}, ${question}, ${searchQuestion},
          ${sql.json(retrievedIds.map((id) => ({ chunk_id: id })))}, ${outcome}, ${failedCheck}, ${flags}, ${cacheHit}, ${topScore},
          ${maxClass}, ${answerText}, ${sources.map((s) => s.url)}, ${Date.now() - started}, ${ttftMs}, ${inputTokens}, ${outputTokens},
          ${costUsd}, ${traceId ?? null}, ${req.pageUrl ?? null})
        returning id`.catch(() => [{ id: null as unknown as number }]);
      if (config.mode === "internal") {
        await sql`insert into chatbot_audit (tenant, actor, action, principals_hash, question, retrieved_doc_ids, shown_doc_ids,
                    max_classification, outcome, trace_id)
                  values (${config.tenant}, ${identity?.userId ?? "anonymous"}, ${failedCheck === "C0" ? "access_denied" : "ask"},
                    ${identity ? hash([...identity.principals].sort().join(",")) : null}, ${question},
                    ${[...new Set(retrievedIds.map((id) => id.split("#")[0]))]}, ${sources.map((s) => s.url)}, ${maxClass},
                    ${outcome}, ${traceId ?? null})`;
      }
      push({ type: "done", outcome, logId: log?.id ?? null });
    };

    try {
      // C0 identity
      try {
        identity = await span("guard.identity", "chain", () => resolveIdentity(req.authorization))();
      } catch (err) {
        if (err instanceof AuthError) {
          outcome = "rejected"; failedCheck = "C0";
          return finish("Please sign in to use the assistant.");
        }
        throw err;
      }
      // C1 rate limit
      const c1 = await checkRateLimit(sessionHash);
      if (!c1.pass) { outcome = "rejected"; failedCheck = c1.check; return finish(c1.reply); }
      // C2 input
      const c2 = await checkInput(req.question, req.history ?? []);
      if (!c2.verdict.pass) { outcome = "rejected"; failedCheck = c2.verdict.check; return finish(c2.verdict.reply); }
      question = c2.question!;
      flags = c2.flags ?? [];
      const history = c2.history ?? [];
      // C3 budget / kill switch
      const c3 = await checkBudget();
      if (!c3.pass) { outcome = "unavailable"; failedCheck = c3.check; return finish(c3.reply); }
      // C4 cache (single-turn only)
      const key = cacheKey(question, identity.principals, identity.maxClassification);
      if (!history.length) {
        const hit = await lookupCache(key);
        if (hit) {
          cacheHit = true;
          sources = hit.sources.map((s, i) => ({ n: i + 1, title: s.title, url: s.url, classification: 0 }));
          return finish(hit.answer);
        }
      }
      // C5–C8 retrieval
      const r = await retrieve(question, history, identity);
      costUsd += r.costUsd; inputTokens += r.inputTokens; outputTokens += r.outputTokens;
      searchQuestion = r.searchQuestion !== question ? r.searchQuestion : null;
      topScore = r.topScore;
      if (!r.ok) {
        outcome = "refused"; failedCheck = r.check;
        return finish(`${config.persona.fallback.message} ${config.persona.fallback.linkLabel}: ${config.persona.fallback.url}`);
      }
      retrievedIds = r.chunks.map((c) => c.chunkId);
      // generation, C9–C10
      const g = await generate(question, r.chunks, identity, (text) => push({ type: "delta", text }));
      costUsd += g.costUsd; inputTokens += g.inputTokens; outputTokens += g.outputTokens; ttftMs = g.ttftMs;
      flags = [...flags, ...g.flags];
      if (!g.ok) {
        outcome = "refused"; failedCheck = g.failedCheck ?? null;
        return finish(`${config.persona.fallback.message} ${config.persona.fallback.linkLabel}: ${config.persona.fallback.url}`);
      }
      sources = g.sources;
      if (!history.length) await storeCache(key, g.text, sources.map(({ title, url }) => ({ title, url })));
      // buffered mode (or a C10 edit) sends the checked text as a replacement of what was streamed
      answerText = g.text;
      const replaceStreamed =
        config.generation.streamMode === "buffered" || flags.some((f) => f.endsWith("redacted") || f === "low_trust_only" || f === "citation_dropped");
      return finish(replaceStreamed ? g.text : undefined);
    } catch (err) {
      console.error(err);
      outcome = "error";
      return finish(config.messages.error);
    }
  });

  void run()
    .catch((err) => console.error("answer failed", err))
    .finally(() => {
      finished = true;
      wake?.();
    });

  return (async function* () {
    while (true) {
      if (queue.length) {
        yield queue.shift()!;
        continue;
      }
      if (finished) return;
      await new Promise<void>((r) => (wake = r));
      wake = null;
    }
  })();
}

export async function recordFeedback(logId: number, score: 1 | -1, comment?: string) {
  const [row] = await sql<{ trace_id: string | null }[]>`
    update chatbot_logs set feedback = ${score}, feedback_comment = ${comment ?? null}
    where tenant = ${config.tenant} and id = ${logId} returning trace_id`;
  return row?.trace_id ?? null;
}
