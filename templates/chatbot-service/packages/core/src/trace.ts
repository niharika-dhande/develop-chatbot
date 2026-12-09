// LangSmith tracing (compulsory — references/observability.md).
// Every pipeline step is wrapped with span(); the run id of the outer span is stored on
// the DB log row as trace_id so a cost report row opens the full trace.
import { Client } from "langsmith";
import { traceable, getCurrentRunTree } from "langsmith/traceable";
import { config } from "./config";

type RunType = "chain" | "llm" | "retriever" | "embedding" | "tool";

const enabled = process.env.LANGSMITH_TRACING === "true";
export const langsmith = enabled ? new Client() : null;

const baseMetadata = {
  tenant: config.tenant,
  mode: config.mode,
  pipelineVersion: config.chunking.pipelineVersion,
  answerModel: config.models.answer,
  embeddingModel: config.models.embedding.model,
};

/** Wrap a function as a traced span. Tracing failures never break the request. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function span<F extends (...args: any[]) => Promise<any>>(name: string, runType: RunType, fn: F): F {
  if (!enabled) return fn;
  return traceable(fn, { name, run_type: runType, metadata: baseMetadata }) as unknown as F;
}

/** The current run id (inside a span), for trace_id columns and feedback. */
export function currentTraceId(): string | undefined {
  if (!enabled) return undefined;
  try {
    return getCurrentRunTree()?.id;
  } catch {
    return undefined;
  }
}

/** Visitor feedback → LangSmith (the DB row is updated by the API). */
export async function sendFeedback(traceId: string, score: 1 | -1, comment?: string) {
  await langsmith?.createFeedback(traceId, "user_rating", { score: score === 1 ? 1 : 0, comment });
}

/** Call before a serverless function returns, or traces are lost. */
export async function flushTraces() {
  await langsmith?.awaitPendingTraceBatches();
}
