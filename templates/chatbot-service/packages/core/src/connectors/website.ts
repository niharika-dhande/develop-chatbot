// Website crawl connector: sitemap first, robots.txt and noindex respected, main content only.
import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import { config } from "../config";
import { PUBLIC_ACCESS, type Connector, type SourceDocument } from "./types";

type WebsiteSource = { name: "website"; enabled: boolean; sitemapUrl: string; excludePaths: readonly string[]; maxPages: number };
const settings = (config.sources as readonly { name: string }[]).find((s) => s.name === "website") as WebsiteSource | undefined;

const USER_AGENT = `${config.tenant}-chatbot-sync/1.0 (+${config.siteUrl})`;
const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });

async function get(url: string): Promise<Response> {
  return fetch(url, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(15_000) });
}

async function disallowedPaths(origin: string): Promise<string[]> {
  const res = await get(`${origin}/robots.txt`).catch(() => null);
  if (!res?.ok) return [];
  const lines = (await res.text()).split("\n").map((l) => l.trim());
  const out: string[] = [];
  let applies = false;
  for (const line of lines) {
    const [k, ...rest] = line.split(":");
    const v = rest.join(":").trim();
    if (/^user-agent$/i.test(k)) applies = v === "*" || USER_AGENT.toLowerCase().includes(v.toLowerCase());
    else if (applies && /^disallow$/i.test(k) && v) out.push(v);
  }
  return out;
}

async function sitemapEntries(url: string): Promise<{ loc: string; lastmod?: string }[]> {
  const res = await get(url);
  if (!res.ok) return [];
  const { document } = parseHTML(await res.text());
  const nested = [...document.querySelectorAll("sitemap > loc")].map((n) => n.textContent ?? "");
  if (nested.length) return (await Promise.all(nested.map(sitemapEntries))).flat();
  return [...document.querySelectorAll("url")].map((u) => ({
    loc: u.querySelector("loc")?.textContent?.trim() ?? "",
    lastmod: u.querySelector("lastmod")?.textContent?.trim() || undefined,
  }));
}

export const websiteConnector: Connector = {
  name: "website",
  async list() {
    if (!settings?.enabled) return [];
    const origin = new URL(settings.sitemapUrl).origin;
    const blocked = [...(await disallowedPaths(origin)), ...settings.excludePaths];
    const entries = await sitemapEntries(settings.sitemapUrl);
    return entries
      .filter((e) => e.loc.startsWith(origin))
      .filter((e) => !blocked.some((p) => new URL(e.loc).pathname.startsWith(p)))
      .slice(0, settings.maxPages)
      .map((e) => ({ id: `web:${new URL(e.loc).pathname}`, updatedAt: e.lastmod ?? new Date(0).toISOString() }));
  },
  async fetch(ids) {
    if (!settings) return [];
    const origin = new URL(settings.sitemapUrl).origin;
    const out: SourceDocument[] = [];
    for (const id of ids) {
      const url = origin + id.replace(/^web:/, "");
      const res = await get(url).catch(() => null);
      if (!res?.ok || !(res.headers.get("content-type") ?? "").includes("text/html")) continue;
      if ((res.headers.get("x-robots-tag") ?? "").includes("noindex")) continue;
      const { document } = parseHTML(await res.text());
      if ((document.querySelector('meta[name="robots"]')?.getAttribute("content") ?? "").includes("noindex")) continue;
      const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? url;
      document.querySelectorAll("script, style, noscript, nav, header, footer, aside, form, iframe, [role=dialog]").forEach((n) => n.remove());
      const main = document.querySelector("main") ?? document.querySelector("article") ?? document.body;
      const title = document.querySelector("h1")?.textContent?.trim() || document.title || url;
      out.push({
        id,
        source: "website",
        type: "page",
        title,
        url: canonical,
        content: turndown.turndown(main?.innerHTML ?? ""),
        updatedAt: res.headers.get("last-modified") ? new Date(res.headers.get("last-modified")!).toISOString() : new Date().toISOString(),
        metadata: {},
        access: PUBLIC_ACCESS,
      });
      await new Promise((r) => setTimeout(r, 250)); // polite crawl
    }
    return out;
  },
};
