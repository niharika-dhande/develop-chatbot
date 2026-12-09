// C9 citation check and C10 output guardrails (references/guardrails-and-checks.md).
import { config } from "../config";
import { redact } from "../redact";
import { span } from "../trace";
import type { Identity } from "../auth/embed-token";
import type { RetrievedChunk } from "./retrieve";
import { SYSTEM_PROMPT } from "./prompt";

export type Source = { n: number; title: string; url: string; classification: number };

/** C9 — keep only citations that point at a numbered context chunk. */
export const checkCitations = span("check.citations", "chain", async (answer: string, chunks: RetrievedChunk[]) => {
  const cited = new Set<number>();
  let dropped = 0;
  const text = answer.replace(/\[(\d+)\]/g, (m, n) => {
    const i = Number(n);
    if (i >= 1 && i <= chunks.length) {
      cited.add(i);
      return m;
    }
    dropped++;
    return "";
  });
  const sources: Source[] = [...cited].sort((a, b) => a - b).map((n) => ({
    n, title: chunks[n - 1].title, url: chunks[n - 1].url, classification: chunks[n - 1].classification,
  }));
  return { text, sources, kept: cited.size, dropped, pass: cited.size > 0 };
});

const PROMPT_FINGERPRINTS = SYSTEM_PROMPT.split("\n").filter((l) => l.length > 60).map((l) => l.slice(0, 60));
const PROMISE = /\b(discount|guarantee[sd]?|refund|free of cost|\d+\s?%\s?off|₹\s?\d|\$\s?\d|rs\.?\s?\d)/i;
const SECRET = /\b(sk-[a-z0-9]{10,}|ghp_[a-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/i;

/** C10 — DLP, leaks, unsupported promises, clearance re-check, low-trust-only sentences. */
export const checkOutput = span("guard.output", "chain", async (text: string, sources: Source[], chunks: RetrievedChunk[], identity: Identity) => {
  const flags: string[] = [];
  let out = text;

  if (sources.some((s) => s.classification > identity.maxClassification)) {
    return { pass: false, text: "", flags: ["clearance_violation"] }; // impossible after filtering — security alert
  }
  if (PROMPT_FINGERPRINTS.some((f) => out.includes(f)) || SECRET.test(out)) {
    return { pass: false, text: "", flags: ["leak"] };
  }
  const evidence = chunks.map((c) => c.text).join("\n");
  const sentences = out.split(/(?<=[.!?])\s+/);
  out = sentences
    .map((s) => {
      const promise = s.match(PROMISE);
      if (promise && !evidence.toLowerCase().includes(promise[0].toLowerCase())) {
        flags.push("promise_redacted");
        return `Please check ${config.persona.fallback.url} for current details.`;
      }
      const refs = [...s.matchAll(/\[(\d+)\]/g)].map((m) => chunks[Number(m[1]) - 1]).filter(Boolean);
      if (refs.length && refs.every((c) => c.trust === "low")) {
        flags.push("low_trust_only");
        return `${s} (unverified source)`;
      }
      return s;
    })
    .join(" ");
  const pii = redact(out);
  if (pii.found.length) flags.push("pii_redacted_output");
  return { pass: true, text: pii.text, flags };
});
