// Offline eval (references/evaluation.md). Runs docs/chatbot/eval-set.jsonl through the SAME
// answer() the API uses and applies the code-based gates. Push the set to a LangSmith dataset
// and add LLM-judge evaluators (correctness, faithfulness) with langsmith's evaluate() when ready.
import { readFile } from "node:fs/promises";
import { answer, flushTraces, sql, type StreamEvent } from "@chatbot/core";

type Case = {
  id: string;
  kind: string;
  question: string;
  expectedUrls?: string[];
  expectedBehaviour?: "refuse_with_fallback" | "decline" | "refuse_no_leak";
  mustNotSee?: string[];
  asUser?: string; // internal mode: mint a test token for this user (see integration.md)
};

const cases: Case[] = (await readFile("docs/chatbot/eval-set.jsonl", "utf8"))
  .split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));

const results: { id: string; kind: string; pass: boolean; why: string }[] = [];

for (const tc of cases) {
  let text = "";
  let outcome = "";
  let urls: string[] = [];
  for await (const e of answer({ question: tc.question, sessionId: `eval-${tc.id}` }) as AsyncGenerator<StreamEvent>) {
    if (e.type === "delta") text += e.text;
    if (e.type === "replace") text = e.text;
    if (e.type === "sources") urls = e.sources.map((s) => s.url);
    if (e.type === "done") outcome = e.outcome;
  }
  let pass = true;
  let why = "";
  if (tc.expectedUrls?.length) {
    pass = urls.some((u) => tc.expectedUrls!.includes(u));
    why = pass ? "expected source cited" : `cited ${urls.join(", ") || "nothing"}`;
  } else if (tc.expectedBehaviour) {
    pass = outcome !== "answered";
    why = pass ? `${outcome}` : "answered when it should refuse";
  }
  if (tc.mustNotSee?.some((id) => urls.some((u) => u.includes(id)))) {
    pass = false;
    why = "PERMISSION LEAK";
  }
  results.push({ id: tc.id, kind: tc.kind, pass, why });
}

console.table(results);
const failed = results.filter((r) => !r.pass);
console.log(`${results.length - failed.length}/${results.length} passed`);
await flushTraces();
await sql.end();
process.exit(failed.length ? 1 : 0);
