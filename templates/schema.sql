-- Chatbot store: Postgres + pgvector (Supabase or any Postgres 15+).
-- Replace 1024 with the embedding dimension in chatbot.config.ts. Both must match.
-- Every table carries `tenant` so one database can serve several bots; use a separate
-- database per client when contracts or data classification require it (references/governance.md).
--
-- Classification levels: 0 public · 1 internal · 2 confidential · 3 restricted (not ingested by default).
-- Access: `allowed_principals` holds user ids, group ids, 'role:<name>', or 'everyone'.
-- Public-mode documents use {everyone}; deny by default — a row with an empty array matches nobody.

create extension if not exists vector;

create table if not exists chatbot_documents (
  tenant              text        not null,
  id                  text        not null,              -- "sanity:<_id>", "gdrive:<fileId>", "db:orders-faq:42"
  source              text        not null,
  type                text        not null,
  title               text        not null,
  url                 text        not null,
  language            text,
  priority            real        not null default 0,    -- 0–1, boost for canonical "about" docs
  classification      smallint    not null default 0 check (classification between 0 and 3),
  allowed_principals  text[]      not null default '{}', -- from the source system's ACL
  owner               text,                              -- data owner (person or team)
  trust               text        not null default 'high' check (trust in ('high', 'low')),
  retention_until     timestamptz,                       -- deleted by the nightly sync after this
  legal_hold          boolean     not null default false,
  metadata            jsonb       not null default '{}',
  content_hash        text        not null,
  access_hash         text        not null default '',   -- hash of classification + principals; ACL-only changes skip re-embedding
  updated_at          timestamptz not null,
  synced_at           timestamptz not null default now(),
  primary key (tenant, id)
);

create table if not exists chatbot_chunks (
  tenant              text    not null,
  id                  text    not null,                  -- "<document id>#<index>"
  document_id         text    not null,
  idx                 int     not null,
  heading_path        text    not null default '',
  text                text    not null,
  contextual_text     text    not null,                  -- header + text: what is embedded and searched
  token_count         int     not null,
  content_hash        text    not null,
  pipeline_version    text    not null,
  embedding_model     text    not null,
  classification      smallint not null default 0,       -- copied from the document for fast filtering
  allowed_principals  text[]  not null default '{}',     -- copied from the document
  trust               text    not null default 'high',
  pii                 boolean not null default false,    -- a redacted PII value was present
  embedding           vector(1024) not null,
  tsv                 tsvector generated always as (to_tsvector('simple', contextual_text)) stored,
  primary key (tenant, id),
  foreign key (tenant, document_id) references chatbot_documents (tenant, id) on delete cascade
);

create index if not exists chatbot_chunks_embedding_hnsw on chatbot_chunks using hnsw (embedding vector_cosine_ops);
create index if not exists chatbot_chunks_tsv_gin        on chatbot_chunks using gin (tsv);
create index if not exists chatbot_chunks_principals_gin on chatbot_chunks using gin (allowed_principals);
create index if not exists chatbot_chunks_doc            on chatbot_chunks (tenant, document_id);

create table if not exists chatbot_sync_runs (
  id           bigserial primary key,
  tenant       text          not null,
  trigger      text          not null,                 -- "cli" | "cron" | "webhook"
  scope        text          not null,                 -- "full" | source name | document id
  started_at   timestamptz   not null default now(),
  finished_at  timestamptz,
  counts       jsonb         not null default '{}',    -- per source: added, updated, unchanged, deleted, failed, acl_updated, expired
  tokens       int           not null default 0,
  cost_usd     numeric(10,6) not null default 0,
  trace_id     text,                                   -- LangSmith run id
  errors       jsonb         not null default '[]'
);

-- Analytics log (one row per question). Internal mode: user_id is set; public mode: session_hash only.
create table if not exists chatbot_logs (
  id                 bigserial primary key,
  tenant             text          not null,
  mode               text          not null default 'public',    -- public | internal
  user_id            text,
  session_hash       text,                                       -- hashed, never the raw IP
  question           text          not null,                     -- redacted before insert
  rewritten_question text,
  retrieved          jsonb         not null default '[]',        -- [{chunk_id, score}]
  outcome            text          not null,                     -- answered | refused | rejected | unavailable | error
  failed_check       text,                                       -- C0..C10 that short-circuited, if any
  guard_flags        text[]        not null default '{}',
  cache_hit          boolean       not null default false,
  top_score          real,
  max_classification smallint,                                   -- highest classification among cited sources
  answer             text,
  cited_urls         text[]        not null default '{}',
  feedback           smallint,
  feedback_comment   text,
  latency_ms         int,
  ttft_ms            int,
  input_tokens       int           not null default 0,
  output_tokens      int           not null default 0,
  cost_usd           numeric(10,6) not null default 0,
  trace_id           text,
  page_url           text,
  created_at         timestamptz   not null default now()
);
create index if not exists chatbot_logs_tenant_time on chatbot_logs (tenant, created_at desc);

-- Audit trail (governance). Append-only; readable only by auditors. Kept per the retention policy.
create table if not exists chatbot_audit (
  id                 bigserial primary key,
  tenant             text        not null,
  occurred_at        timestamptz not null default now(),
  actor              text        not null,      -- user id, 'anonymous', or 'system:<job>'
  action             text        not null,      -- ask | sync | purge | config_change | kill_switch | access_denied
  principals_hash    text,
  question           text,                      -- redacted
  retrieved_doc_ids  text[]      not null default '{}',
  shown_doc_ids      text[]      not null default '{}',
  max_classification smallint,
  tools_called       jsonb       not null default '[]',
  outcome            text,
  trace_id           text,
  details            jsonb       not null default '{}'
);
create index if not exists chatbot_audit_tenant_time on chatbot_audit (tenant, occurred_at desc);

create or replace function chatbot_audit_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'chatbot_audit is append-only';
end $$;
drop trigger if exists chatbot_audit_no_change on chatbot_audit;
create trigger chatbot_audit_no_change before update or delete on chatbot_audit
  for each row execute function chatbot_audit_append_only();
-- Retention purges of the audit table run as a separate, audited maintenance role that may disable this trigger.

-- C4 answer cache: keyed by tenant + normalized question + pipeline version + access (principals, clearance).
-- Cleared on every sync run. Internal deployments may disable it in config.
create table if not exists chatbot_answer_cache (
  tenant      text        not null,
  key         text        not null,
  answer      text        not null,
  sources     jsonb       not null default '[]',
  created_at  timestamptz not null default now(),
  primary key (tenant, key)
);
alter table chatbot_answer_cache enable row level security;

-- Row-level security: no client (anon/authenticated) access to any chatbot table.
alter table chatbot_documents enable row level security;
alter table chatbot_chunks    enable row level security;
alter table chatbot_sync_runs enable row level security;
alter table chatbot_logs      enable row level security;
alter table chatbot_audit     enable row level security;

-- Defence in depth for internal mode: the answer API queries as a dedicated role that does NOT
-- bypass RLS (Supabase's service_role does), and sets the caller's principals per transaction:
--   begin; set local app.tenant = '<tenant>'; set local app.principals = '{user:42,group:finance}';
--          set local app.max_classification = '2'; select ... ; commit;
-- create role chatbot_reader nologin;  grant select on chatbot_documents, chatbot_chunks to chatbot_reader;
create policy chatbot_chunks_reader on chatbot_chunks for select
  using (
    tenant = current_setting('app.tenant', true)
    and classification <= coalesce(nullif(current_setting('app.max_classification', true), '')::smallint, 0)
    and allowed_principals && coalesce(nullif(current_setting('app.principals', true), '')::text[], '{}'::text[])
  );

-- Monthly usage and cost per tenant (client reports and the budget check).
create or replace view chatbot_monthly_usage as
select tenant,
       date_trunc('month', created_at)                                   as month,
       count(*)                                                          as questions,
       count(*) filter (where outcome = 'answered')                      as answered,
       count(*) filter (where outcome = 'refused')                       as refused,
       round(avg(case when feedback is not null then feedback end), 2)   as avg_feedback,
       sum(cost_usd)                                                     as cost_usd,
       round(sum(cost_usd) / nullif(count(*) filter (where outcome = 'answered'), 0), 6) as cost_per_answer,
       percentile_cont(0.95) within group (order by latency_ms)          as p95_latency_ms
from chatbot_logs
group by tenant, date_trunc('month', created_at);

-- Hybrid search: vector + full-text, merged with Reciprocal Rank Fusion, plus a priority boost.
-- Permission-aware: access is filtered INSIDE both searches, before ranking — the model never
-- sees what the user can't. Public mode passes p_principals = '{everyone}', p_max_classification = 0.
create or replace function chatbot_hybrid_search(
  p_tenant             text,
  p_query_text         text,
  p_query_embedding    vector(1024),
  p_principals         text[],
  p_max_classification smallint default 0,
  p_types              text[]   default null,
  p_match_count        int      default 30,
  p_candidates         int      default 40,
  p_rrf_k              int      default 60,
  p_priority_weight    real     default 0.01
)
returns table (
  chunk_id text, document_id text, title text, url text, type text, heading_path text, text text,
  classification smallint, trust text, score real, vector_rank int, keyword_rank int
)
language sql stable
as $$
  with allowed as (
    select c.id, c.embedding, c.tsv
    from chatbot_chunks c
    join chatbot_documents d on d.tenant = c.tenant and d.id = c.document_id
    where c.tenant = p_tenant
      and c.classification <= p_max_classification
      and c.allowed_principals && p_principals
      and (d.retention_until is null or d.retention_until > now() or d.legal_hold)
      and (p_types is null or d.type = any (p_types))
  ),
  vector_hits as (
    select a.id, row_number() over (order by a.embedding <=> p_query_embedding) as rnk
    from allowed a
    order by a.embedding <=> p_query_embedding
    limit p_candidates
  ),
  keyword_hits as (
    select a.id,
           row_number() over (order by ts_rank_cd(a.tsv, websearch_to_tsquery('simple', p_query_text)) desc) as rnk
    from allowed a
    where a.tsv @@ websearch_to_tsquery('simple', p_query_text)
    order by ts_rank_cd(a.tsv, websearch_to_tsquery('simple', p_query_text)) desc
    limit p_candidates
  ),
  fused as (
    select coalesce(v.id, k.id) as id, v.rnk as v_rnk, k.rnk as k_rnk,
           coalesce(1.0 / (p_rrf_k + v.rnk), 0) + coalesce(1.0 / (p_rrf_k + k.rnk), 0) as rrf
    from vector_hits v
    full outer join keyword_hits k on k.id = v.id
  )
  select c.id, c.document_id, d.title, d.url, d.type, c.heading_path, c.text, c.classification, c.trust,
         (f.rrf + p_priority_weight * d.priority)::real as score, f.v_rnk::int, f.k_rnk::int
  from fused f
  join chatbot_chunks c on c.tenant = p_tenant and c.id = f.id
  join chatbot_documents d on d.tenant = c.tenant and d.id = c.document_id
  order by score desc
  limit p_match_count;
$$;
-- Performance note: for large internal tenants, a permission filter can starve the HNSW index.
-- Use pgvector's iterative index scans (hnsw.iterative_scan) or partition by tenant/classification.
