// Claude calls: query rewrite (small model) and the grounded answer (streamed).
import Anthropic from "@anthropic-ai/sdk";
import { config, requireEnv } from "../config";
import { llmCost } from "../cost";
import { span } from "../trace";

const anthropic = new Anthropic({ apiKey: requireEnv("ANTHROPIC_API_KEY") });

export type ChatTurn = { role: "user" | "assistant"; content: string };
export type LlmUsage = { model: string; inputTokens: number; outputTokens: number; costUsd: number };

/** C5: rewrite a follow-up into a standalone search question. Output = the question only. */
export const rewriteQuestion = span(
  "query.rewrite",
  "llm",
  async (question: string, history: ChatTurn[]): Promise<{ question: string; usage: LlmUsage; usage_metadata: object }> => {
    const model = config.models.rewrite;
    const transcript = history.map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.content}`).join("\n");
    const res = await anthropic.messages.create({
      model,
      max_tokens: 200,
      temperature: 0,
      system:
        "Rewrite the user's last question as a standalone search question, using the conversation only to resolve references (who, what, which). Output the question only, in the user's language. Do not answer it.",
      messages: [{ role: "user", content: `Conversation:\n${transcript}\n\nLast question: ${question}` }],
    });
    const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
    const usage = {
      model,
      inputTokens: res.usage.input_tokens,
      outputTokens: res.usage.output_tokens,
      costUsd: llmCost(model, res.usage.input_tokens, res.usage.output_tokens),
    };
    return {
      question: text || question,
      usage,
      usage_metadata: { input_tokens: usage.inputTokens, output_tokens: usage.outputTokens, total_tokens: usage.inputTokens + usage.outputTokens },
    };
  },
);

/** The grounded answer, streamed through onDelta. Returns the full text and usage. */
export const streamAnswer = span(
  "llm.answer",
  "llm",
  async (
    system: string,
    userMessage: string,
    onDelta: (text: string) => void,
  ): Promise<{ text: string; usage: LlmUsage; ttftMs: number; usage_metadata: object }> => {
    const model = config.models.answer;
    const started = Date.now();
    let ttftMs = 0;
    const stream = anthropic.messages.stream({
      model,
      max_tokens: config.generation.maxTokens,
      temperature: config.generation.temperature,
      system,
      messages: [{ role: "user", content: userMessage }],
    });
    stream.on("text", (delta) => {
      if (!ttftMs) ttftMs = Date.now() - started;
      onDelta(delta);
    });
    const final = await stream.finalMessage();
    const text = final.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    const usage = {
      model,
      inputTokens: final.usage.input_tokens,
      outputTokens: final.usage.output_tokens,
      costUsd: llmCost(model, final.usage.input_tokens, final.usage.output_tokens),
    };
    return {
      text,
      usage,
      ttftMs,
      usage_metadata: { input_tokens: usage.inputTokens, output_tokens: usage.outputTokens, total_tokens: usage.inputTokens + usage.outputTokens },
    };
  },
);
