// Generation pipeline: build context within budget → Claude (streamed) → C9 → C10.
import { config } from "../config";
import type { Identity } from "../auth/embed-token";
import { streamAnswer } from "../providers/llm";
import { span } from "../trace";
import { estimateTokens } from "../ingest/chunk";
import { checkCitations, checkOutput, type Source } from "./citations";
import { buildUserMessage, SYSTEM_PROMPT } from "./prompt";
import type { RetrievedChunk } from "./retrieve";

const buildContext = span("context.build", "chain", async (chunks: RetrievedChunk[]) => {
  // merge neighbours of the same document (adjacent heading paths) and stop at the token budget
  const kept: RetrievedChunk[] = [];
  let tokens = 0;
  for (const c of chunks) {
    const t = estimateTokens(c.text) + 30;
    if (tokens + t > config.retrieval.maxContextTokens) break;
    const prev = kept.find((k) => k.documentId === c.documentId && k.headingPath === c.headingPath);
    if (prev) prev.text += `\n\n${c.text}`;
    else kept.push({ ...c });
    tokens += t;
  }
  return { chunks: kept, tokens, chunkIds: kept.map((k) => k.chunkId) };
});

export type GenerationResult = {
  ok: boolean;
  text: string;
  sources: Source[];
  flags: string[];
  failedCheck?: "C9" | "C10";
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  ttftMs: number;
};

export async function generate(
  question: string,
  evidence: RetrievedChunk[],
  identity: Identity,
  onDelta: (text: string) => void,
): Promise<GenerationResult> {
  const ctx = (await buildContext(evidence)) as { chunks: RetrievedChunk[] };
  const live = config.generation.streamMode === "live";
  const llm = await streamAnswer(SYSTEM_PROMPT, buildUserMessage(question, ctx.chunks), live ? onDelta : () => undefined);
  const base = { inputTokens: llm.usage.inputTokens, outputTokens: llm.usage.outputTokens, costUsd: llm.usage.costUsd, ttftMs: llm.ttftMs };

  const c9 = await checkCitations(llm.text, ctx.chunks);
  if (!c9.pass) return { ok: false, text: "", sources: [], flags: ["no_valid_citation"], failedCheck: "C9", ...base };

  const c10 = await checkOutput(c9.text, c9.sources, ctx.chunks, identity);
  if (!c10.pass) return { ok: false, text: "", sources: [], flags: c10.flags, failedCheck: "C10", ...base };

  const flags = [...(c9.dropped ? ["citation_dropped"] : []), ...c10.flags];
  return { ok: true, text: c10.text, sources: c9.sources, flags, ...base };
}
