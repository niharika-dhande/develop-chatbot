// Structure-aware chunking + context header (references/pipeline.md §3–4).
import { createHash } from "node:crypto";
import { config } from "../config";
import type { SourceDocument } from "../connectors/types";

export type DraftChunk = { idx: number; headingPath: string; text: string; contextualText: string; tokenCount: number; contentHash: string };

/** ~4 characters per token is close enough for sizing; exact counts come from the providers. */
export const estimateTokens = (s: string) => Math.ceil(s.length / 4);
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

type Section = { headingPath: string; blocks: string[] };

/** Split Markdown into sections by heading, keeping the heading path; blocks never split lists, tables or code. */
function sections(markdown: string): Section[] {
  const out: Section[] = [];
  const path: string[] = [];
  let current: Section = { headingPath: "", blocks: [] };
  const blocks = markdown.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  for (const block of blocks) {
    const h = /^(#{1,6})\s+(.*)$/.exec(block.split("\n")[0]);
    if (h) {
      if (current.blocks.length) out.push(current);
      const level = h[1].length;
      path.splice(level - 1);
      path[level - 1] = h[2].trim();
      current = { headingPath: path.filter(Boolean).join(" > "), blocks: [] };
      const rest = block.split("\n").slice(1).join("\n").trim();
      if (rest) current.blocks.push(rest);
    } else {
      current.blocks.push(block);
    }
  }
  if (current.blocks.length) out.push(current);
  return out;
}

function header(doc: SourceDocument, headingPath: string): string {
  return [
    `Source: ${doc.source} · ${doc.type}`,
    `Title: ${doc.title}`,
    headingPath ? `Section: ${headingPath}` : "",
    `URL: ${doc.url}`,
    "---",
  ]
    .filter(Boolean)
    .join("\n");
}

export function chunkDocument(doc: SourceDocument): DraftChunk[] {
  const { targetTokens, maxTokens, overlapRatio, pipelineVersion } = config.chunking;
  const model = config.models.embedding.model;
  const chunks: DraftChunk[] = [];

  for (const section of sections(doc.content)) {
    let buffer: string[] = [];
    const flush = () => {
      if (!buffer.length) return;
      const text = buffer.join("\n\n");
      const contextualText = `${header(doc, section.headingPath)}\n${text}`;
      chunks.push({
        idx: chunks.length,
        headingPath: section.headingPath,
        text,
        contextualText,
        tokenCount: estimateTokens(contextualText),
        contentHash: sha256(`${contextualText}|${model}|${pipelineVersion}`),
      });
      // overlap: carry the last block into the next chunk of the same section
      const last = buffer[buffer.length - 1];
      buffer = estimateTokens(last) <= targetTokens * overlapRatio * 2 ? [last] : [];
    };
    for (const block of section.blocks) {
      const size = estimateTokens(buffer.join("\n\n")) + estimateTokens(block);
      if (buffer.length && size > targetTokens) flush();
      if (estimateTokens(block) > maxTokens) {
        // a single huge block: split by sentences
        for (const sentenceGroup of block.match(new RegExp(`[^.!?]{1,${maxTokens * 4}}[.!?]?`, "g")) ?? [block]) {
          buffer.push(sentenceGroup.trim());
          flush();
        }
      } else {
        buffer.push(block);
      }
    }
    // drop the carried overlap if nothing new follows it
    if (buffer.length === 1 && chunks.length && chunks[chunks.length - 1].text.endsWith(buffer[0])) buffer = [];
    flush();
  }
  return chunks;
}
