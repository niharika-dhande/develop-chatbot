"use client";
// React / Next.js wrapper. Registers the web component on the client and renders it.
import { createElement, useEffect } from "react";

export type ChatbotProps = {
  apiUrl: string;
  siteKey: string;
  tokenUrl?: string; // internal mode: same-origin route returning { token }
  title?: string;
  greeting?: string;
  accent?: string;
  position?: "left" | "right";
  disclaimer?: string;
};

export function Chatbot({ apiUrl, siteKey, tokenUrl, title, greeting, accent, position, disclaimer }: ChatbotProps) {
  useEffect(() => {
    void import("./index"); // defines <rag-chatbot> in the browser only
  }, []);
  return createElement("rag-chatbot", {
    "api-url": apiUrl,
    "site-key": siteKey,
    "token-url": tokenUrl,
    title,
    greeting,
    accent,
    position,
    disclaimer,
  });
}
