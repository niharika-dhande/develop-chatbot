// HTTP layer only: CORS, site key, routing and streaming. All logic lives in @chatbot/core.
// Contract: docs/CONTRACT.md. Version in the path; breaking changes go to /v2.
import { readFile } from "node:fs/promises";
import { isValidSignature, SIGNATURE_HEADER_NAME } from "@sanity/webhook";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { stream } from "hono/streaming";
import { answer, config, flushTraces, recordFeedback, runSync, sendFeedback, type SyncScope } from "@chatbot/core";

export const app = new Hono();
const allowedOrigins = config.security.allowedOrigins as readonly string[];

app.use(
  "/v1/*",
  cors({
    origin: (origin) => (allowedOrigins.includes(origin) ? origin : null),
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["content-type", "authorization", "x-site-key"],
    maxAge: 600,
  }),
);

/** Browser routes must come from an allowed origin and carry the tenant's public site key. */
function browserRequestOk(origin: string | undefined, siteKey: string | undefined) {
  return !!origin && allowedOrigins.includes(origin) && siteKey === config.security.siteKey;
}

app.get("/v1/health", (c) => c.json({ ok: true, tenant: config.tenant, mode: config.mode }));

app.post("/v1/chat", async (c) => {
  if (!browserRequestOk(c.req.header("origin"), c.req.header("x-site-key"))) return c.json({ error: "forbidden" }, 403);
  const body = await c.req.json<{ question?: string; history?: { role: "user" | "assistant"; content: string }[]; sessionId?: string; pageUrl?: string }>().catch(() => null);
  if (!body?.question || !body.sessionId) return c.json({ error: "question and sessionId are required" }, 400);

  c.header("content-type", "application/x-ndjson; charset=utf-8");
  c.header("cache-control", "no-store");
  return stream(c, async (s) => {
    const events = answer({
      question: body.question!,
      history: Array.isArray(body.history) ? body.history : [],
      sessionId: String(body.sessionId).slice(0, 100),
      pageUrl: body.pageUrl,
      authorization: c.req.header("authorization"),
      clientIp: c.req.header("x-forwarded-for")?.split(",")[0]?.trim(),
    });
    for await (const event of events) await s.write(JSON.stringify(event) + "\n");
    await flushTraces();
  });
});

app.post("/v1/feedback", async (c) => {
  if (!browserRequestOk(c.req.header("origin"), c.req.header("x-site-key"))) return c.json({ error: "forbidden" }, 403);
  const body = await c.req.json<{ logId?: number; score?: number; comment?: string }>().catch(() => null);
  if (!body?.logId || (body.score !== 1 && body.score !== -1)) return c.json({ error: "logId and score (1 or -1) are required" }, 400);
  const traceId = await recordFeedback(body.logId, body.score, body.comment?.slice(0, 1000));
  if (traceId) await sendFeedback(traceId, body.score, body.comment).catch(() => undefined);
  await flushTraces();
  return c.json({ ok: true });
});

/** Sync: Sanity webhook (signed) for one document, or bearer secret for CLI/cron scopes. */
app.post("/v1/sync", async (c) => {
  const raw = await c.req.text();
  let scope: SyncScope;
  let trigger: "webhook" | "cron";
  const signature = c.req.header(SIGNATURE_HEADER_NAME);

  if (signature && process.env.SANITY_WEBHOOK_SECRET) {
    if (!(await isValidSignature(raw, signature, process.env.SANITY_WEBHOOK_SECRET))) return c.json({ error: "bad signature" }, 401);
    const doc = JSON.parse(raw) as { _id: string; operation?: "create" | "update" | "delete" };
    const id = `sanity:${doc._id.replace(/^drafts\./, "")}`;
    scope = { kind: "document", id, deleted: doc.operation === "delete" };
    trigger = "webhook";
  } else if (c.req.header("authorization") === `Bearer ${process.env.CHATBOT_SYNC_SECRET}` && process.env.CHATBOT_SYNC_SECRET) {
    const body = raw ? (JSON.parse(raw) as { source?: string; documentId?: string }) : {};
    scope = body.documentId ? { kind: "document", id: body.documentId } : body.source ? { kind: "source", source: body.source } : { kind: "full" };
    trigger = "cron";
  } else {
    return c.json({ error: "unauthorized" }, 401);
  }

  // A single document is quick; full syncs of large sites belong in the CLI/cron job (scripts/sync.ts).
  const result = await runSync(scope, trigger);
  await flushTraces();
  return c.json({ ok: true, runId: result.runId, counts: result.counts });
});

/** Development convenience: serve the built widget so a local website can load it. */
app.get("/v1/widget.js", async (c) => {
  const file = await readFile(new URL("../../../packages/widget/dist/widget.js", import.meta.url), "utf8").catch(() => null);
  if (!file) return c.text("// widget not built: npm run build -w packages/widget", 404);
  c.header("content-type", "text/javascript; charset=utf-8");
  c.header("cache-control", "no-cache");
  return c.body(file);
});
