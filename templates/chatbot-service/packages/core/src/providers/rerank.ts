// Voyage AI rerank: reads the question and each candidate together (cross-encoder).
import { config, requireEnv } from "../config";
import { rerankCost } from "../cost";
import { span } from "../trace";

export type Ranked = { index: number; score: number };

export const rerank = span("search.rerank", "retriever", async (query: string, documents: string[], topK: number) => {
  if (!config.models.rerank.enabled || documents.length === 0) {
    // Fallback keeps the fused order with a neutral score; calibrate minScore accordingly.
    return { ranked: documents.slice(0, topK).map((_, i): Ranked => ({ index: i, score: 1 - i / documents.length })), tokens: 0, costUsd: 0 };
  }
  const res = await fetch("https://api.voyageai.com/v1/rerank", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${requireEnv("VOYAGE_API_KEY")}` },
    body: JSON.stringify({ query, documents, model: config.models.rerank.model, top_k: topK }),
  });
  if (!res.ok) throw new Error(`Voyage rerank failed: ${res.status} ${await res.text()}`);
  const json = (await res.json()) as { data: { index: number; relevance_score: number }[]; usage: { total_tokens: number } };
  return {
    ranked: json.data.map((d): Ranked => ({ index: d.index, score: d.relevance_score })),
    tokens: json.usage.total_tokens,
    costUsd: rerankCost(json.usage.total_tokens),
  };
});
