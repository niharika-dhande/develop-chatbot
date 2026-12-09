// Website repo (Next.js App Router): app/api/chatbot-token/route.ts — INTERNAL MODE ONLY.
// The website vouches for its logged-in user with a 5-minute signed token. The chatbot verifies it
// (packages/core/src/auth/embed-token.ts) and takes identity, groups, roles and clearance only from it.
//
//   npm install jose
//   CHATBOT_EMBED_SECRET=<same 32+ byte secret as the chatbot>   # server-only, never NEXT_PUBLIC_
import { SignJWT } from "jose";
import { NextResponse } from "next/server";

const TENANT = "__TENANT__";
const ISSUER = "__SITE_URL__"; // must equal siteUrl in the chatbot's config

// Replace with the site's real session lookup (NextAuth/Auth.js, Clerk, Supabase Auth, the login-feature kit…).
async function getCurrentUser(): Promise<{ id: string; groups: string[]; roles: string[]; clearance?: string } | null> {
  return null;
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "not signed in" }, { status: 401 });

  const secret = process.env.CHATBOT_EMBED_SECRET;
  if (!secret) return NextResponse.json({ error: "chatbot not configured" }, { status: 500 });

  const token = await new SignJWT({ tenant: TENANT, groups: user.groups, roles: user.roles, clearance: user.clearance })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuer(ISSUER)
    .setAudience("chatbot")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(secret));

  return NextResponse.json({ token }, { headers: { "cache-control": "no-store" } });
}
