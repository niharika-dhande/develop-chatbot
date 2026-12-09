// C0 identity. Internal mode: the website signs a short-lived JWT for the logged-in user
// (templates/host-integration/nextjs/api-chatbot-token-route.ts); we verify it here and take
// identity ONLY from it. Public mode: everyone gets principals ["everyone"], clearance public.
import { jwtVerify } from "jose";
import { CLASSIFICATION, config, requireEnv } from "../config";

export type Identity = {
  userId: string | null;
  principals: string[];
  maxClassification: number; // 0–3
};

export const PUBLIC_IDENTITY: Identity = { userId: null, principals: ["everyone"], maxClassification: CLASSIFICATION.public };

export class AuthError extends Error {}

export async function resolveIdentity(authorization: string | undefined): Promise<Identity> {
  if (config.mode === "public") return PUBLIC_IDENTITY;
  const token = authorization?.replace(/^Bearer\s+/i, "");
  if (!token) throw new AuthError("missing token");
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(requireEnv("CHATBOT_EMBED_SECRET")), {
      audience: "chatbot",
      issuer: config.siteUrl,
      clockTolerance: 30,
    });
    if (payload.tenant !== config.tenant || typeof payload.sub !== "string") throw new AuthError("wrong tenant");
    const groups = Array.isArray(payload.groups) ? (payload.groups as string[]) : [];
    const roles = Array.isArray(payload.roles) ? (payload.roles as string[]) : [];
    // Clearance: the highest of the default, any role mapping in config, and an explicit claim from the host.
    const byRole = config.access.clearanceByRole as Record<string, keyof typeof CLASSIFICATION>;
    const levels = [
      CLASSIFICATION[config.access.defaultClearance as keyof typeof CLASSIFICATION],
      ...roles.map((r) => CLASSIFICATION[byRole[`role:${r}`]] ?? 0),
      typeof payload.clearance === "string" ? (CLASSIFICATION[payload.clearance as keyof typeof CLASSIFICATION] ?? 0) : 0,
    ];
    return {
      userId: payload.sub,
      principals: ["everyone", `user:${payload.sub}`, ...groups.map((g) => `group:${g}`), ...roles.map((r) => `role:${r}`)],
      // never above confidential: restricted data is only served by a separately approved deployment
      maxClassification: Math.min(Math.max(...levels), CLASSIFICATION.confidential),
    };
  } catch (err) {
    if (err instanceof AuthError) throw err;
    throw new AuthError("invalid token");
  }
}
