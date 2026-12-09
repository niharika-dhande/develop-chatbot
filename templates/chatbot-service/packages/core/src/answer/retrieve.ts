// Retrieval pipeline after the input checks: C5 rewrite → C6 type hint → permission-filtered
// hybrid search → C7 candidates → rerank → C8 threshold. Returns evidence or a refusal verdict.
import { config } from "../config";
import { sql, toVector } from "../db";
import type { Identity } from "../auth/embed-token";
import { embedQuery } from "../providers/embeddings";
import { rewriteQuestion, type ChatTurn } from "../providers/llm";
import { rerank } from "../providers/rerank";
import { span } from "../trace";

export type RetrievedChunk = {
  chunkId: string;
  documentId: string;
  title: string;
  url: string;
  type: string;
  headingPath: string;
  text: string;
  classification: number;
  trust: string;
  score: number; // rerank score after C8
};

export type RetrievalResult =
  | { ok: true; chunks: RetrievedChunk[]; searchQuestion: string; topScore: number; costUsd: number; inputTokens: number; outputTokens: number }
  | { ok: false; check: "C7" | "C8"; topScore: number | null; searchQuestion: string; costUsd: number; inputTokens: number; outputTokens: number };

const FOLLOW_UP = /\b(it|its|that|this|they|them|those|she|her|he|his|there|which one|and)\b/i;

/** C6 — keyword map from config narrows the search to one content type. */
function typeHint(question: string): string[] | null {
  const q = question.toLowerCase();
  for (const [type, words] of Object.entries(config.typeHints as Record<string, readonly string[]>)) {
    if (words.some((w) => q.includes(w))) return [type];
  }
  return null;
}

type Row = {
  chunk_id: string; document_id: string; title: string; url: string; type: string; heading_path: string; text: string;
  classification: number; trust: string; score: number; vector_rank: number | null; keyword_rank: number | null;
};

const hybridSearch = span(
  "search.hybrid",
  "retriever",
  async (question: string, vector: number[], identity: Identity, types: string[] | null): Promise<Row[]> => {
    const r = config.retrieval;
    return sql<Row[]>`
      select * from chatbot_hybrid_search(
        ${config.tenant}, ${question}, ${toVector(vector)}::vector, ${identity.principals}::text[],
        ${identity.maxClassification}::smallint, ${types}::text[], ${r.rerankTop}, ${r.candidates}, 60, ${r.priorityWeight})`;
  },
);

const thresholdCheck = span("check.threshold", "chain", async (topScore: number) => ({
  pass: topScore >= config.retrieval.minScore,
  topScore,
  minScore: config.retrieval.minScore,
}));

export async function retrieve(question: string, history: ChatTurn[], identity: Identity): Promise<RetrievalResult> {
  let costUsd = 0;
  let inputTokens = 0;
  let outputTokens = 0;

  // C5 — rewrite only follow-ups that need the conversation to make sense
  let searchQuestion = question;
  if (history.length && FOLLOW_UP.test(question)) {
    const rw = await rewriteQuestion(question, history);
    searchQuestion = rw.question;
    costUsd += rw.usage.costUsd;
    inputTokens += rw.usage.inputTokens;
    outputTokens += rw.usage.outputTokens;
  }

  const q = await embedQuery(searchQuestion);
  costUsd += q.costUsd;

  // C6 + hybrid search; C7 — retry once without the type filter, then refuse
  const hint = typeHint(searchQuestion);
  let rows = await hybridSearch(searchQuestion, q.vector, identity, hint);
  if (!rows.length && hint) rows = await hybridSearch(searchQuestion, q.vector, identity, null);
  if (!rows.length) return { ok: false, check: "C7", topScore: null, searchQuestion, costUsd, inputTokens, outputTokens };

  // rerank → keep top N
  const rr = await rerank(searchQuestion, rows.map((r) => `${r.title}\n${r.heading_path}\n${r.text}`), config.retrieval.keep);
  costUsd += rr.costUsd;
  const ranked = rr.ranked.map((x) => ({ row: rows[x.index], score: x.score }));
  const topScore = ranked[0]?.score ?? 0;

  // C8 — the main anti-hallucination switch: weak evidence → no answer call
  const t = await thresholdCheck(topScore);
  if (!t.pass) return { ok: false, check: "C8", topScore, searchQuestion, costUsd, inputTokens, outputTokens };

  const floor = config.retrieval.minScore * 0.6;
  const chunks: RetrievedChunk[] = ranked
    .filter((x) => x.score >= floor)
    .map(({ row, score }) => ({
      chunkId: row.chunk_id, documentId: row.document_id, title: row.title, url: row.url, type: row.type,
      headingPath: row.heading_path, text: row.text, classification: row.classification, trust: row.trust, score,
    }));
  return { ok: true, chunks, searchQuestion, topScore, costUsd, inputTokens, outputTokens };
}
