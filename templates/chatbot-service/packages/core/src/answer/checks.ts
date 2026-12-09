// Input-side conditional checks C1–C4 (references/guardrails-and-checks.md).
// Each returns a verdict; the orchestrator (answer.ts) decides and records it in the trace.
import { createHash } from "node:crypto";
import { config } from "../config";
import { sql } from "../db";
import { redact } from "../redact";
import { span } from "../trace";
import type { ChatTurn } from "../providers/llm";

const tenant = config.tenant;
export type Verdict = { pass: true } | { pass: false; check: string; reply: string };

const INJECTION_HINTS = /ignore (all|any|previous|your) (instructions|rules)|system prompt|you are now|developer mode|reveal your/i;

/** C1 — rate limit per hashed session/IP, counted from the log table (no in-memory state on serverless). */
export const checkRateLimit = span("guard.rate", "chain", async (sessionHash: string): Promise<Verdict> => {
  const [row] = await sql<{ minute: number; day: number }[]>`
    select count(*) filter (where created_at > now() - interval '1 minute')::int as minute,
           count(*) filter (where created_at > now() - interval '1 day')::int as day
    from chatbot_logs where tenant = ${tenant} and session_hash = ${sessionHash} and created_at > now() - interval '1 day'`;
  if (row.minute >= config.limits.perIpPerMinute || row.day >= config.limits.perIpPerDay)
    return { pass: false, check: "C1", reply: config.messages.rateLimited };
  return { pass: true };
});

/** C2 — validate and redact the question; trim history. Flags (not blocks) injection phrases. */
export const checkInput = span("guard.input", "chain", async (question: string, history: ChatTurn[]) => {
  const cleaned = question.replace(/[\u0000-\u001f\u007f]/g, " ").normalize("NFC").trim();
  if (!cleaned) return { verdict: { pass: false, check: "C2", reply: config.messages.invalidInput } as Verdict };
  if (cleaned.length > config.limits.maxQuestionChars)
    return { verdict: { pass: false, check: "C2", reply: config.messages.invalidInput } as Verdict };
  const { text, found } = redact(cleaned);
  const flags = [...(INJECTION_HINTS.test(cleaned) ? ["injection_phrase"] : []), ...(found.length ? ["pii_redacted"] : [])];
  const trimmed = history.slice(-config.generation.historyTurns).map((t) => ({ ...t, content: redact(t.content.slice(0, 2000)).text }));
  return { verdict: { pass: true } as Verdict, question: text, history: trimmed, flags };
});

/** C3 — daily budget for the tenant. */
export const checkBudget = span("check.budget", "chain", async (): Promise<Verdict & { spentUsd?: number }> => {
  if (config.governance.killSwitch) return { pass: false, check: "C3", reply: config.messages.unavailable };
  const [row] = await sql<{ spent: string | null }[]>`
    select sum(cost_usd) as spent from chatbot_logs where tenant = ${tenant} and created_at > date_trunc('day', now())`;
  const spent = Number(row.spent ?? 0);
  if (spent >= config.limits.dailyBudgetUsd) return { pass: false, check: "C3", reply: config.messages.unavailable, spentUsd: spent };
  return { pass: true, spentUsd: spent };
});

/** C4 — answer cache key: tenant + normalized question + pipeline version + access. */
export function cacheKey(question: string, principals: string[], maxClassification: number): string {
  const normalized = question.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();
  const access = `${maxClassification}|${[...principals].sort().join(",")}`;
  return createHash("sha256").update(`${tenant}|${config.chunking.pipelineVersion}|${access}|${normalized}`).digest("hex");
}

export const lookupCache = span("cache.lookup", "tool", async (key: string) => {
  if (!config.cache.enabled) return null;
  const [row] = await sql<{ answer: string; sources: { title: string; url: string }[] }[]>`
    select answer, sources from chatbot_answer_cache where tenant = ${tenant} and key = ${key}`;
  return row ?? null;
});

export async function storeCache(key: string, answer: string, sources: { title: string; url: string }[]) {
  if (!config.cache.enabled) return;
  await sql`insert into chatbot_answer_cache (tenant, key, answer, sources) values (${tenant}, ${key}, ${answer}, ${sql.json(sources)})
            on conflict (tenant, key) do update set answer = excluded.answer, sources = excluded.sources, created_at = now()`;
}
