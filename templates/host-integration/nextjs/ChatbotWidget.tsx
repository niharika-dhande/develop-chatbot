// Website repo (Next.js App Router): components/ChatbotWidget.tsx
// Render <ChatbotWidget /> once in app/layout.tsx. Loads the versioned widget from the CDN
// (or from the local chatbot API in development) and places the <rag-chatbot> element.
//
// .env.local
//   NEXT_PUBLIC_CHATBOT_API_URL=http://localhost:4000           # production: https://chatbot.<site>
//   NEXT_PUBLIC_CHATBOT_SITE_KEY=pk_<tenant>
//   NEXT_PUBLIC_CHATBOT_WIDGET_VERSION=local                     # production: an exact version, e.g. 1.0.0
"use client";

import Script from "next/script";
import { createElement } from "react";

const API_URL = process.env.NEXT_PUBLIC_CHATBOT_API_URL;
const SITE_KEY = process.env.NEXT_PUBLIC_CHATBOT_SITE_KEY;
const VERSION = process.env.NEXT_PUBLIC_CHATBOT_WIDGET_VERSION ?? "1.0.0";
const PACKAGE = "__WIDGET_PACKAGE__";

export default function ChatbotWidget({ tokenUrl }: { tokenUrl?: string }) {
  if (!API_URL || !SITE_KEY) return null; // not configured in this environment
  const src = VERSION === "local" ? `${API_URL}/v1/widget.js` : `https://cdn.jsdelivr.net/npm/${PACKAGE}@${VERSION}/dist/widget.js`;
  return (
    <>
      <Script src={src} strategy="lazyOnload" />
      {createElement("rag-chatbot", {
        "api-url": API_URL,
        "site-key": SITE_KEY,
        "token-url": tokenUrl, // internal mode: "/api/chatbot-token"
        title: "Ask __TENANT_TITLE__",
        greeting: "Hi! Ask me anything about this site.",
        accent: "#2563eb",
      })}
    </>
  );
}
