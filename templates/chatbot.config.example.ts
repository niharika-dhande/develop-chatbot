// chatbot.config.ts — the only file that changes per application/client
// (plus the connectors its stack needs). Server-only: never import from client code.

export const chatbotConfig = {
  tenant: "promptatwork", // one per client; every DB row and query is scoped to it
  siteUrl: "https://promptatwork.com",
  mode: "public" as "public" | "internal", // internal = SSO, ACLs, classification, audit (references/governance.md)

  // Security and governance (compulsory; most fields matter only in internal mode).
  governance: {
    killSwitch: false, // true → every request gets messages.unavailable; flip without a deploy (env or DB flag)
    defaultClassification: "public", // internal deployments: "internal"; applied only when a source has no label
    ingestRestricted: false, // "restricted" data needs written sign-off and an isolated deployment
    redactPii: ["email", "phone", "government_id", "bank_account", "card_number"],
    principalsCacheSeconds: 300,
    auditRetentionDays: 365,
    logRetentionDays: 90,
    vendors: {
      // processor register: what leaves your infrastructure, where, and on what terms
      anthropic: { purpose: "answers, rewrite", region: "<region>", noTraining: true, zeroRetention: false },
      voyage: { purpose: "embeddings, rerank", region: "<region>", noTraining: true, zeroRetention: false },
      langsmith: { purpose: "tracing, evals", region: "<us|eu|self-hosted>", hideInputsOutputs: false },
    },
  },

  // Internal mode only: how a verified session becomes principals and a clearance level.
  access: {
    identityProvider: "app-session", // "app-session" | "oidc" (Google Workspace, Entra ID, Okta)
    principalsFrom: ["user", "groups", "roles"],
    defaultClearance: "internal", // highest classification a signed-in user may see unless a role grants more
    clearanceByRole: { "role:finance": "confidential", "role:leadership": "confidential" },
  },

  persona: {
    botName: "PromptAtWork Assistant",
    ownerName: "Niharika Dhande", // who the site is about; the bot speaks about them in third person
    description: "answers questions about Niharika Dhande's AI training, AI solutions work, courses, AI Lab projects and blog",
    tone: "friendly, clear and concise; no hype",
    languages: "reply in the visitor's language (English, Hindi or Hinglish); keep names and titles as written",
    fallback: {
      message: "I couldn't find that on this website. You can ask Niharika directly.",
      linkLabel: "Contact",
      url: "https://promptatwork.com/contact",
    },
  },

  // Order = priority when two sources hold the same content. Structured sources first.
  sources: [
    { name: "sanity", enabled: true },
    { name: "testimonials", enabled: false }, // Supabase, status = 'PUBLISHED' — enable after writing its connector
    {
      name: "website",
      enabled: true,
      sitemapUrl: "https://promptatwork.com/sitemap.xml",
      excludePaths: ["/blog/", "/training/", "/ai-lab/", "/portfolio/", "/studio", "/api", "/cover-letter"], // covered by Sanity or private
      renderJavaScript: false,
      maxPages: 500,
    },
  ],

  models: {
    answer: "claude-sonnet-5-5",
    rewrite: "claude-haiku-5-5",
    judge: "claude-sonnet-5-5", // eval only
    embedding: { provider: "voyage", model: "<voyage embedding model>", dimension: 1024 }, // must match schema.sql
    rerank: { provider: "voyage", model: "<voyage rerank model>", enabled: true },
  },

  chunking: { targetTokens: 400, maxTokens: 800, overlapRatio: 0.15, pipelineVersion: "1" },

  retrieval: {
    candidates: 40, // per side (vector, keyword)
    rerankTop: 30,
    keep: 8,
    minScore: 0.35, // calibrate with the eval set (references/evaluation.md)
    maxContextTokens: 3000,
    priorityWeight: 0.01,
  },

  generation: {
    temperature: 0.2,
    maxTokens: 600,
    historyTurns: 6,
    streamMode: "live" as "live" | "buffered", // "buffered" = release only after citation + output checks (C9, C10)
  },

  // C6: words in the question that narrow the search to one content type (retried without filter if empty).
  typeHints: {
    course: ["course", "workshop", "training", "bootcamp", "handbook"],
    blog: ["blog", "article", "post"],
    project: ["case study", "project", "built", "architecture"],
  },

  cache: { enabled: true, singleTurnOnly: true }, // C4: cleared on every sync run

  // Fixed replies for short-circuits (never model-generated).
  messages: {
    rateLimited: "You're asking quickly! Please try again in a minute.",
    invalidInput: "Please ask a shorter question.",
    unavailable: "The assistant is resting for today. Please use the Contact page.",
    error: "Something went wrong. Please try again, or use the Contact page.",
  },

  // Compulsory: tracing + cost (references/observability.md).
  observability: {
    langsmith: { enabled: true, project: "promptatwork-chatbot-prod" }, // LANGSMITH_* env vars hold the key
    onlineEvalSampleRate: 0.1,
    alerts: { budgetWarnRatio: 0.8, errorRate: 0.02, p95LatencyMs: 3000 },
  },

  // USD per million tokens (rerank: per million tokens of query+documents). Fill from the providers' current price pages.
  pricing: {
    "claude-sonnet-5-5": { input: 0, output: 0 },
    "claude-haiku-5-5": { input: 0, output: 0 },
    embedding: { input: 0 },
    rerank: { input: 0 },
  },

  limits: {
    maxQuestionChars: 1000,
    perIpPerMinute: 10,
    perIpPerDay: 100,
    dailyBudgetUsd: 5, // over budget → widget shows "temporarily unavailable"
  },

  security: {
    siteKey: "pk_promptatwork", // public tenant id sent by the widget as X-Site-Key (not a secret)
    allowedOrigins: ["https://promptatwork.com", "http://localhost:3000"],
    logRetentionDays: 90,
  },

  widget: {
    placement: "floating-button", // or "inline" on a /ask page
    greeting: "Hi! Ask me about Niharika's training, AI solutions work, courses or AI Lab projects.",
    suggestedQuestions: ["Who is Niharika and what does she do?", "Which courses can I take?", "What has she built with RAG?"],
    disclaimer: "Answers come from this website and may be incomplete — check the linked page.",
  },
} as const;

export type ChatbotConfig = typeof chatbotConfig;
