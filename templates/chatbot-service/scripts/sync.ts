// CLI sync: npm run sync -- --scope full | --source sanity | --document sanity:<id>
import { flushTraces, runSync, sql, type SyncScope } from "@chatbot/core";

const args = process.argv.slice(2);
const value = (flag: string) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};

const scope: SyncScope = value("--document")
  ? { kind: "document", id: value("--document")! }
  : value("--source")
    ? { kind: "source", source: value("--source")! }
    : { kind: "full" };

const result = await runSync(scope, "cli");
console.table(result.counts);
console.log(`run ${result.runId} · ${result.tokens} embedding tokens`);
await flushTraces();
await sql.end();
