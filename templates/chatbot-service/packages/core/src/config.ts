// Typed access to chatbot.config.ts (copied from the skill's templates by the scaffold)
// plus the few env vars core needs. Server-only.
import { chatbotConfig } from "./chatbot.config";

export const config = chatbotConfig;
export type Config = typeof chatbotConfig;

export const CLASSIFICATION = { public: 0, internal: 1, confidential: 2, restricted: 3 } as const;
export type Classification = keyof typeof CLASSIFICATION;

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable: ${name}`);
  return value;
}
