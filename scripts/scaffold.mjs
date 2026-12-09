#!/usr/bin/env node
// Scaffold a new chatbot service repository from this skill's templates.
//
//   node <skill>/scripts/scaffold.mjs --dest ../acme-chatbot --tenant acme --site-url https://acme.com \
//        [--widget-package @acme/chatbot-widget] [--title "Acme"] [--force]
//
// Creates: the service (apps/api, packages/core, packages/widget, db, scripts, docs) with every placeholder
// filled, chatbot.config.ts, the migration, the eval set, the decision record, the governance checklist and
// the website-side integration files (docs/host-integration). Then `git init`. Nothing is installed or pushed.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const skill = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : fallback;
};
const flag = (name) => args.includes(`--${name}`);

const dest = opt("dest");
const tenant = opt("tenant");
const siteUrl = opt("site-url");
if (!dest || !tenant || !siteUrl) {
  console.error("Usage: scaffold.mjs --dest <folder> --tenant <id> --site-url <https://site> [--widget-package @scope/name] [--title Name] [--force]");
  process.exit(1);
}
if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(tenant)) {
  console.error("--tenant must be lowercase letters, digits and dashes");
  process.exit(1);
}
let siteHost;
try {
  siteHost = new URL(siteUrl).host;
} catch {
  console.error("--site-url must be a full URL, e.g. https://example.com");
  process.exit(1);
}
const widgetPackage = opt("widget-package", `@${tenant}/chatbot-widget`);
const title = opt("title", tenant.replace(/(^|-)(\w)/g, (_, s, c) => (s ? " " : "") + c.toUpperCase()));
const target = resolve(dest);

if (existsSync(target) && readdirSync(target).length && !flag("force")) {
  console.error(`${target} exists and is not empty. Use --force to write into it (existing files with the same names are replaced).`);
  process.exit(1);
}

const replacements = [
  ["__TENANT_TITLE__", title],
  ["__TENANT__", tenant],
  ["__SITE_URL__", siteUrl.replace(/\/$/, "")],
  ["__SITE_HOST__", siteHost],
  ["__WIDGET_PACKAGE__", widgetPackage],
];
const TEXT = /\.(ts|tsx|mjs|js|json|md|yml|yaml|sql|html|example|jsonl)$|(^|\/)\.(gitignore|env\.example)$/;

function fill(file) {
  if (!TEXT.test(file)) return;
  let text = readFileSync(file, "utf8");
  for (const [from, to] of replacements) text = text.split(from).join(to);
  writeFileSync(file, text);
}
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else fill(p);
  }
}
function copy(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true });
}

// 1. the service
copy(join(skill, "templates/chatbot-service"), target);

// 2. config, schema, docs from the shared templates
const config = readFileSync(join(skill, "templates/chatbot.config.example.ts"), "utf8")
  .replaceAll('tenant: "promptatwork"', `tenant: "${tenant}"`)
  .replaceAll("https://promptatwork.com", siteUrl.replace(/\/$/, ""))
  .replaceAll("pk_promptatwork", `pk_${tenant}`)
  .replaceAll("promptatwork-chatbot-prod", `${tenant}-chatbot-prod`);
mkdirSync(join(target, "packages/core/src"), { recursive: true });
writeFileSync(join(target, "packages/core/src/chatbot.config.ts"), config);
copy(join(skill, "templates/schema.sql"), join(target, "db/migrations/001_init.sql"));
copy(join(skill, "templates/eval-set.example.jsonl"), join(target, "docs/chatbot/eval-set.jsonl"));
copy(join(skill, "templates/pipeline-decision.md"), join(target, "docs/chatbot/pipeline-decision.md"));
copy(join(skill, "templates/governance-checklist.md"), join(target, "docs/chatbot/governance-checklist.md"));
copy(join(skill, "templates/system-prompt.md"), join(target, "docs/chatbot/system-prompt.md"));
copy(join(skill, "templates/host-integration"), join(target, "docs/host-integration"));
walk(target);

// 3. git
try {
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: target });
} catch {
  /* git not available: skip */
}

console.log(`Chatbot service scaffolded in ${target}

Next:
  cd ${dest}
  npm install
  cp .env.example .env               # fill in the keys
  npm run db:up && npm run db:migrate
  # edit packages/core/src/chatbot.config.ts: persona, sources, mode, prices, allowed origins
  # fill packages/core/src/connectors/sanity.ts TYPES (or write the connectors your sources need)
  npm run sync -- --scope full
  npm run dev                        # http://localhost:4000

Website side: docs/host-integration/ (ChatbotWidget.tsx, token route, HTML snippet)
Guide: ${join(skill, "references/integration.md")}`);
