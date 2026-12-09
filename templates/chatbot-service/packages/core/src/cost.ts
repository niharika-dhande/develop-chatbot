// Cost in USD from token counts and the price table in chatbot.config.ts.
import { config } from "./config";

type Price = { input: number; output?: number };
const prices = config.pricing as unknown as Record<string, Price>;

export function llmCost(model: string, inputTokens: number, outputTokens: number): number {
  const p = prices[model];
  if (!p) return 0;
  return (inputTokens * p.input + outputTokens * (p.output ?? 0)) / 1_000_000;
}

export function embeddingCost(tokens: number): number {
  return (tokens * (prices.embedding?.input ?? 0)) / 1_000_000;
}

export function rerankCost(tokens: number): number {
  return (tokens * (prices.rerank?.input ?? 0)) / 1_000_000;
}
