// One redaction function for questions, documents, logs and traces (governance.md).
// Patterns are deliberately conservative; extend per client and test with the eval set.
import { config } from "./config";

const PATTERNS: Record<string, RegExp> = {
  email: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
  phone: /(?<!\w)(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{2,5}\)?[\s-]?)\d{3,5}[\s-]?\d{4}(?!\w)/g,
  card_number: /\b(?:\d[ -]?){13,19}\b/g,
  government_id: /\b\d{4}\s?\d{4}\s?\d{4}\b|\b[A-Z]{5}\d{4}[A-Z]\b/g, // e.g. Aadhaar-like, PAN-like
  bank_account: /\b\d{9,18}\b/g,
};

export type RedactResult = { text: string; found: string[] };

export function redact(input: string): RedactResult {
  let text = input;
  const found: string[] = [];
  for (const kind of config.governance.redactPii as readonly string[]) {
    const re = PATTERNS[kind];
    if (!re) continue;
    text = text.replace(re, () => {
      found.push(kind);
      return `[${kind.toUpperCase()}]`;
    });
  }
  return { text, found: [...new Set(found)] };
}
