// Ingestion pipeline (references/pipeline.md, pipeline-flow.md §3).
// list → govern → clean/chunk/header → embed changed → upsert → reconcile → report. Idempotent.
import { CLASSIFICATION, config } from "../config";
import { enabledConnectors, type Connector, type SourceDocument } from "../connectors";
import { sql, toVector } from "../db";
import { redact } from "../redact";
import { currentTraceId, span } from "../trace";
import { chunkDocument, sha256 } from "./chunk";
import { embedDocuments } from "../providers/embeddings";

export type SyncScope = { kind: "full" } | { kind: "source"; source: string } | { kind: "document"; id: string; deleted?: boolean };
export type SyncCounts = Record<string, { added: number; updated: number; unchanged: number; deleted: number; excluded: number; failed: number; acl_updated: number }>;

const tenant = config.tenant;
const MIN_WORDS = 40;

/** Govern a document before anything is stored. Returns null when it must be excluded. */
const govern = span("ingest.govern", "chain", async (doc: SourceDocument) => {
  const a = doc.access;
  if (!a || !a.allowedPrincipals?.length) return { doc: null, reason: "no_acl" };
  if (a.classification === "restricted" && !config.governance.ingestRestricted) return { doc: null, reason: "restricted" };
  if (config.mode === "public" && a.classification !== "public") return { doc: null, reason: "not_public" };
  if (a.retentionUntil && new Date(a.retentionUntil) < new Date() && !a.legalHold) return { doc: null, reason: "expired" };
  const { text, found } = redact(doc.content);
  return { doc: { ...doc, content: text, metadata: { ...doc.metadata, pii: found.length > 0 } }, reason: found.length ? "redacted" : "ok" };
});

const cleanAndChunk = span("ingest.clean_chunk", "chain", async (doc: SourceDocument) => {
  const content = doc.content.replace(/\r\n/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").normalize("NFC").trim();
  const words = content.split(/\s+/).filter(Boolean).length;
  if (words < MIN_WORDS && !doc.metadata.factPage) return { chunks: [], dropped: true };
  return { chunks: chunkDocument({ ...doc, content }), dropped: false };
});

async function upsertDocument(doc: SourceDocument, counts: SyncCounts[string]) {
  const prepared = (await cleanAndChunk(doc)) as { chunks: ReturnType<typeof chunkDocument>; dropped: boolean };
  if (prepared.dropped) {
    counts.excluded++;
    await sql`delete from chatbot_documents where tenant = ${tenant} and id = ${doc.id}`;
    return 0;
  }
  const chunks = prepared.chunks;
  const contentHash = sha256(chunks.map((c) => c.contentHash).join("|"));
  const level = CLASSIFICATION[doc.access.classification];
  const principals = doc.access.allowedPrincipals;
  const accessHash = sha256(`${level}|${[...principals].sort().join(",")}`);
  const [existing] = await sql<{ content_hash: string; access_hash: string }[]>`
    select content_hash, access_hash from chatbot_documents where tenant = ${tenant} and id = ${doc.id}`;

  if (existing?.content_hash === contentHash) {
    if (existing.access_hash !== accessHash) {
      await sql.begin(async (tx) => {
        await tx`update chatbot_documents set classification = ${level}, allowed_principals = ${principals}, access_hash = ${accessHash}, synced_at = now()
                 where tenant = ${tenant} and id = ${doc.id}`;
        await tx`update chatbot_chunks set classification = ${level}, allowed_principals = ${principals}
                 where tenant = ${tenant} and document_id = ${doc.id}`;
      });
      counts.acl_updated++;
    } else counts.unchanged++;
    return 0;
  }

  const { vectors, tokens } = (await embedDocuments(chunks.map((c) => c.contextualText))) as { vectors: number[][]; tokens: number };
  await sql.begin(async (tx) => {
    await tx`
      insert into chatbot_documents (tenant, id, source, type, title, url, language, priority, classification, allowed_principals,
        owner, trust, retention_until, legal_hold, metadata, content_hash, access_hash, updated_at, synced_at)
      values (${tenant}, ${doc.id}, ${doc.source}, ${doc.type}, ${doc.title}, ${doc.url}, ${doc.language ?? null}, ${doc.priority ?? 0},
        ${level}, ${principals}, ${doc.access.owner ?? null}, ${doc.access.trust ?? "high"}, ${doc.access.retentionUntil ?? null},
        ${doc.access.legalHold ?? false}, ${sql.json(doc.metadata)}, ${contentHash}, ${accessHash}, ${doc.updatedAt}, now())
      on conflict (tenant, id) do update set source = excluded.source, type = excluded.type, title = excluded.title, url = excluded.url,
        language = excluded.language, priority = excluded.priority, classification = excluded.classification,
        allowed_principals = excluded.allowed_principals, owner = excluded.owner, trust = excluded.trust,
        retention_until = excluded.retention_until, legal_hold = excluded.legal_hold, metadata = excluded.metadata,
        content_hash = excluded.content_hash, access_hash = excluded.access_hash, updated_at = excluded.updated_at, synced_at = now()`;
    await tx`delete from chatbot_chunks where tenant = ${tenant} and document_id = ${doc.id}`;
    for (const [i, c] of chunks.entries()) {
      await tx`
        insert into chatbot_chunks (tenant, id, document_id, idx, heading_path, text, contextual_text, token_count, content_hash,
          pipeline_version, embedding_model, classification, allowed_principals, trust, pii, embedding)
        values (${tenant}, ${`${doc.id}#${c.idx}`}, ${doc.id}, ${c.idx}, ${c.headingPath}, ${c.text}, ${c.contextualText}, ${c.tokenCount},
          ${c.contentHash}, ${config.chunking.pipelineVersion}, ${config.models.embedding.model}, ${level}, ${principals},
          ${doc.access.trust ?? "high"}, ${Boolean(doc.metadata.pii)}, ${toVector(vectors[i])}::vector)`;
    }
  });
  if (existing) counts.updated++;
  else counts.added++;
  return tokens;
}

async function syncConnector(connector: Connector, counts: SyncCounts, onlyId?: string) {
  const c = (counts[connector.name] ??= { added: 0, updated: 0, unchanged: 0, deleted: 0, excluded: 0, failed: 0, acl_updated: 0 });
  const listed = await span(`connector.list:${connector.name}`, "tool", () => connector.list())();
  const known = await sql<{ id: string; updated_at: Date }[]>`
    select id, updated_at from chatbot_documents where tenant = ${tenant} and source = ${connector.name}`;
  const knownAt = new Map(known.map((k) => [k.id, k.updated_at.toISOString()]));

  const wanted = onlyId ? listed.filter((l) => l.id === onlyId) : listed;
  const changed = wanted.filter((l) => knownAt.get(l.id) !== new Date(l.updatedAt).toISOString()).map((l) => l.id);
  c.unchanged += wanted.length - changed.length;

  let tokens = 0;
  for (let i = 0; i < changed.length; i += 25) {
    const batch = changed.slice(i, i + 25);
    const docs = await span(`connector.fetch:${connector.name}`, "tool", () => connector.fetch(batch))();
    for (const raw of docs) {
      try {
        const g = (await govern(raw)) as { doc: SourceDocument | null; reason: string };
        if (!g.doc) {
          c.excluded++;
          await sql`delete from chatbot_documents where tenant = ${tenant} and id = ${raw.id}`;
          continue;
        }
        tokens += await upsertDocument(g.doc, c);
      } catch (err) {
        c.failed++;
        console.error(`sync failed for ${raw.id}`, err);
      }
    }
  }

  if (!onlyId) {
    // reconcile: anything the source no longer lists is deleted (unless on legal hold)
    const live = new Set(listed.map((l) => l.id));
    const gone = known.map((k) => k.id).filter((id) => !live.has(id));
    if (gone.length) {
      const res = await sql`delete from chatbot_documents where tenant = ${tenant} and id in ${sql(gone)} and not legal_hold`;
      c.deleted += res.count;
    }
  }
  return tokens;
}

/** Entry point for CLI, cron and webhooks. */
export const runSync = span("chatbot.sync", "chain", async (scope: SyncScope, trigger: "cli" | "cron" | "webhook") => {
  const [run] = await sql<{ id: number }[]>`
    insert into chatbot_sync_runs (tenant, trigger, scope, trace_id)
    values (${tenant}, ${trigger}, ${scope.kind === "document" ? scope.id : scope.kind === "source" ? scope.source : "full"}, ${currentTraceId() ?? null})
    returning id`;
  const counts: SyncCounts = {};
  const errors: string[] = [];
  let tokens = 0;
  try {
    if (scope.kind === "document" && scope.deleted) {
      const res = await sql`delete from chatbot_documents where tenant = ${tenant} and id = ${scope.id} and not legal_hold`;
      counts[scope.id.split(":")[0]] = { added: 0, updated: 0, unchanged: 0, deleted: res.count, excluded: 0, failed: 0, acl_updated: 0 };
    } else {
      const source = scope.kind === "source" ? scope.source : scope.kind === "document" ? scope.id.split(":")[0] : undefined;
      for (const connector of enabledConnectors(source)) {
        tokens += await syncConnector(connector, counts, scope.kind === "document" ? scope.id : undefined);
      }
      // retention expiry
      await sql`delete from chatbot_documents where tenant = ${tenant} and retention_until < now() and not legal_hold`;
    }
  } catch (err) {
    errors.push(String(err));
    throw err;
  } finally {
    const { embeddingCost } = await import("../cost");
    await sql`update chatbot_sync_runs set finished_at = now(), counts = ${sql.json(counts)}, tokens = ${tokens},
              cost_usd = ${embeddingCost(tokens)}, errors = ${sql.json(errors)} where id = ${run.id}`;
    await sql`delete from chatbot_answer_cache where tenant = ${tenant}`.catch(() => undefined);
  }
  return { runId: run.id, counts, tokens };
});
