// Voyage AI embeddings. Documents and queries use different input types.
import { config, requireEnv } from "../config";
import { embeddingCost } from "../cost";
import { span } from "../trace";

const BATCH = 128;

async function callVoyage(input: string[], inputType: "document" | "query") {
  const body = JSON.stringify({ input, model: config.models.embedding.model, input_type: inputType });
  for (let attempt = 0; ; attempt++) {
    const res = await fetch("https://api.voyageai.com/v1/embeddings", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${requireEnv("VOYAGE_API_KEY")}` },
      body,
    });
    if (res.ok) {
      const json = (await res.json()) as { data: { embedding: number[]; index: number }[]; usage: { total_tokens: number } };
      const vectors = json.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
      return { vectors, tokens: json.usage.total_tokens };
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      await new Promise((r) => setTimeout(r, 2 ** attempt * 1000));
      continue;
    }
    throw new Error(`Voyage embeddings failed: ${res.status} ${await res.text()}`);
  }
}

export const embedDocuments = span("ingest.embed", "embedding", async (texts: string[]) => {
  const vectors: number[][] = [];
  let tokens = 0;
  for (let i = 0; i < texts.length; i += BATCH) {
    const out = await callVoyage(texts.slice(i, i + BATCH), "document");
    vectors.push(...out.vectors);
    tokens += out.tokens;
  }
  return { vectors, tokens, costUsd: embeddingCost(tokens), usage_metadata: { input_tokens: tokens, output_tokens: 0, total_tokens: tokens } };
});

export const embedQuery = span("query.embed", "embedding", async (text: string) => {
  const out = await callVoyage([text], "query");
  return { vector: out.vectors[0], tokens: out.tokens, costUsd: embeddingCost(out.tokens), usage_metadata: { input_tokens: out.tokens, output_tokens: 0, total_tokens: out.tokens } };
});
