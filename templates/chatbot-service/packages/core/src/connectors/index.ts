// Registry: config.sources (in priority order) → connector instances.
// Add internal connectors (Drive, Confluence, meetings, tickets) here; each must return access per document.
import { config } from "../config";
import { sanityConnector } from "./sanity";
import type { Connector } from "./types";
import { websiteConnector } from "./website";

const ALL: Record<string, Connector> = {
  sanity: sanityConnector,
  website: websiteConnector,
};

export function enabledConnectors(only?: string): Connector[] {
  return (config.sources as readonly { name: string; enabled: boolean }[])
    .filter((s) => s.enabled && (!only || s.name === only))
    .map((s) => {
      const c = ALL[s.name];
      if (!c) throw new Error(`No connector registered for source "${s.name}"`);
      return c;
    });
}

export * from "./types";
