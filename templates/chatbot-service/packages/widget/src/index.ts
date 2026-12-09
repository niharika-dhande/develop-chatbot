// <rag-chatbot> — a dependency-free web component. Works on any site (script tag) and in React
// (./react). Talks only to the chatbot API contract (docs/CONTRACT.md). No secrets here.

type Source = { n: number; title: string; url: string };
type Event =
  | { type: "meta"; traceId?: string }
  | { type: "delta"; text: string }
  | { type: "replace"; text: string }
  | { type: "sources"; sources: Source[]; banner?: string }
  | { type: "done"; outcome: string; logId: number | null };

const STYLE = `
:host { --accent: #2563eb; --bg: #ffffff; --fg: #0f172a; --muted: #475569; --line: #e2e8f0; --bubble: #f1f5f9;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif; position: fixed; bottom: 20px; right: 20px; z-index: 2147483000; }
:host([position="left"]) { right: auto; left: 20px; }
@media (prefers-color-scheme: dark) { :host { --bg: #0f172a; --fg: #f8fafc; --muted: #94a3b8; --line: #334155; --bubble: #1e293b; } }
button { font: inherit; cursor: pointer; }
.launcher { width: 56px; height: 56px; border-radius: 50%; border: 0; background: var(--accent); color: #fff; box-shadow: 0 8px 24px rgba(0,0,0,.2); }
.launcher:focus-visible, button:focus-visible, textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.panel { position: absolute; bottom: 72px; right: 0; width: min(400px, calc(100vw - 40px)); height: min(600px, calc(100vh - 120px));
  display: flex; flex-direction: column; background: var(--bg); color: var(--fg); border: 1px solid var(--line); border-radius: 16px;
  box-shadow: 0 24px 64px rgba(0,0,0,.25); overflow: hidden; }
:host([position="left"]) .panel { right: auto; left: 0; }
.panel[hidden] { display: none; }
header { display: flex; align-items: center; justify-content: space-between; padding: 12px 16px; border-bottom: 1px solid var(--line); font-weight: 600; }
header button { border: 0; background: none; color: var(--muted); width: 36px; height: 36px; font-size: 20px; }
.log { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.msg { max-width: 88%; padding: 10px 12px; border-radius: 12px; line-height: 1.5; font-size: 14px; white-space: pre-wrap; word-wrap: break-word; }
.user { align-self: flex-end; background: var(--accent); color: #fff; }
.bot { align-self: flex-start; background: var(--bubble); }
.banner { display: inline-block; font-size: 11px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: #9a3412; background: #ffedd5; border-radius: 6px; padding: 2px 6px; margin-bottom: 6px; }
.sources { margin-top: 8px; font-size: 12px; color: var(--muted); }
.sources a { color: var(--accent); }
sup a { color: var(--accent); text-decoration: none; font-size: 11px; }
.feedback { display: flex; gap: 6px; margin-top: 6px; }
.feedback button { border: 1px solid var(--line); background: none; color: var(--muted); border-radius: 8px; padding: 2px 8px; font-size: 12px; }
form { display: flex; gap: 8px; padding: 12px; border-top: 1px solid var(--line); }
textarea { flex: 1; resize: none; height: 44px; border: 1px solid var(--line); border-radius: 10px; padding: 10px; font: inherit; font-size: 14px; background: var(--bg); color: var(--fg); }
form button { border: 0; border-radius: 10px; background: var(--accent); color: #fff; padding: 0 16px; min-height: 44px; }
form button:disabled { opacity: .5; cursor: default; }
.foot { padding: 0 12px 10px; font-size: 11px; color: var(--muted); }
`;

function sessionId(): string {
  const key = "rag-chatbot-session";
  try {
    const existing = localStorage.getItem(key);
    if (existing) return existing;
    const id = crypto.randomUUID();
    localStorage.setItem(key, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

export class RagChatbot extends HTMLElement {
  static observedAttributes = ["accent"];
  private root = this.attachShadow({ mode: "open" });
  private history: { role: "user" | "assistant"; content: string }[] = [];
  private busy = false;
  private els!: { panel: HTMLElement; log: HTMLElement; form: HTMLFormElement; input: HTMLTextAreaElement; send: HTMLButtonElement; launcher: HTMLButtonElement };

  connectedCallback() {
    const title = this.getAttribute("title") ?? "Ask us";
    this.root.innerHTML = `<style>${STYLE}</style>
      <div class="panel" role="dialog" hidden>
        <header><span></span><button type="button" aria-label="Close chat">×</button></header>
        <div class="log" aria-live="polite"></div>
        <form><textarea aria-label="Your question" placeholder="Ask a question…" maxlength="1000"></textarea><button type="submit">Send</button></form>
        <div class="foot"></div>
      </div>
      <button class="launcher" type="button" aria-label="Open chat" aria-expanded="false"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg></button>`;
    const $ = <T extends Element>(s: string) => this.root.querySelector(s) as T;
    this.els = {
      panel: $(".panel"), log: $(".log"), form: $("form"), input: $("textarea"), send: $("form button"), launcher: $(".launcher"),
    };
    $<HTMLElement>("header span").textContent = title;
    this.els.panel.setAttribute("aria-label", title);
    $<HTMLElement>(".foot").textContent =
      this.getAttribute("disclaimer") ?? "AI assistant — answers come from this website and may be incomplete. Check the linked sources.";
    this.applyAccent();
    this.els.launcher.addEventListener("click", () => this.toggle());
    $<HTMLButtonElement>("header button").addEventListener("click", () => this.toggle(false));
    this.root.addEventListener("keydown", (e) => {
      if ((e as KeyboardEvent).key === "Escape") this.toggle(false);
    });
    this.els.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        this.els.form.requestSubmit();
      }
    });
    this.els.form.addEventListener("submit", (e) => {
      e.preventDefault();
      const q = this.els.input.value.trim();
      if (q && !this.busy) void this.ask(q);
    });
    const greeting = this.getAttribute("greeting");
    if (greeting) this.bubble("bot").textContent = greeting;
  }

  attributeChangedCallback() {
    if (this.els) this.applyAccent();
  }

  private applyAccent() {
    const accent = this.getAttribute("accent");
    if (accent && /^#[0-9a-f]{3,8}$/i.test(accent)) this.style.setProperty("--accent", accent);
  }

  private toggle(open = this.els.panel.hidden) {
    this.els.panel.hidden = !open;
    this.els.launcher.setAttribute("aria-expanded", String(open));
    if (open) this.els.input.focus();
    else this.els.launcher.focus();
  }

  private bubble(kind: "user" | "bot"): HTMLElement {
    const div = document.createElement("div");
    div.className = `msg ${kind}`;
    this.els.log.append(div);
    this.els.log.scrollTop = this.els.log.scrollHeight;
    return div;
  }

  private async token(): Promise<string | null> {
    const url = this.getAttribute("token-url");
    if (!url) return null;
    const res = await fetch(url, { credentials: "same-origin" });
    if (!res.ok) throw new Error("not signed in");
    return ((await res.json()) as { token: string }).token;
  }

  /** Text with [n] markers → text nodes + superscript links (no innerHTML of model output). */
  private render(target: HTMLElement, text: string, sources: Source[], banner?: string) {
    target.replaceChildren();
    if (banner) {
      const b = document.createElement("div");
      b.className = "banner";
      b.textContent = banner;
      target.append(b);
    }
    const byN = new Map(sources.map((s) => [s.n, s]));
    for (const part of text.split(/(\[\d+\])/)) {
      const m = /^\[(\d+)\]$/.exec(part);
      const src = m ? byN.get(Number(m[1])) : undefined;
      if (src) {
        const sup = document.createElement("sup");
        const a = document.createElement("a");
        a.href = src.url;
        a.target = "_blank";
        a.rel = "noopener";
        a.textContent = `[${src.n}]`;
        sup.append(a);
        target.append(sup);
      } else target.append(document.createTextNode(m ? "" : part));
    }
    if (sources.length) {
      const list = document.createElement("div");
      list.className = "sources";
      list.append("Sources: ");
      sources.forEach((s, i) => {
        const a = document.createElement("a");
        a.href = s.url;
        a.target = "_blank";
        a.rel = "noopener";
        a.textContent = `${s.n}. ${s.title}`;
        list.append(a, i < sources.length - 1 ? " · " : "");
      });
      target.append(list);
    }
  }

  private feedback(target: HTMLElement, logId: number) {
    const wrap = document.createElement("div");
    wrap.className = "feedback";
    for (const [label, score] of [["Helpful", 1], ["Not helpful", -1]] as const) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.addEventListener("click", () => {
        void fetch(`${this.getAttribute("api-url")}/v1/feedback`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-site-key": this.getAttribute("site-key") ?? "" },
          body: JSON.stringify({ logId, score }),
        });
        wrap.replaceChildren(document.createTextNode("Thanks for the feedback."));
      });
      wrap.append(b);
    }
    target.append(wrap);
  }

  private async ask(question: string) {
    this.busy = true;
    this.els.send.disabled = true;
    this.els.input.value = "";
    this.bubble("user").textContent = question;
    const out = this.bubble("bot");
    out.textContent = "…";
    let text = "";
    let sources: Source[] = [];
    let banner: string | undefined;
    let logId: number | null = null;
    try {
      const token = await this.token();
      const res = await fetch(`${this.getAttribute("api-url")}/v1/chat`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-site-key": this.getAttribute("site-key") ?? "",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ question, history: this.history.slice(-6), sessionId: sessionId(), pageUrl: location.href }),
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const e = JSON.parse(line) as Event;
          if (e.type === "delta") text += e.text;
          else if (e.type === "replace") text = e.text;
          else if (e.type === "sources") ({ sources, banner } = e);
          else if (e.type === "done") logId = e.logId;
          this.render(out, text || "…", sources, banner);
          this.els.log.scrollTop = this.els.log.scrollHeight;
        }
      }
      this.history.push({ role: "user", content: question }, { role: "assistant", content: text });
      if (logId) this.feedback(out, logId);
    } catch {
      out.textContent = "Sorry, the assistant is unavailable right now.";
    } finally {
      this.busy = false;
      this.els.send.disabled = false;
      this.els.input.focus();
    }
  }
}

if (typeof window !== "undefined" && !customElements.get("rag-chatbot")) customElements.define("rag-chatbot", RagChatbot);
