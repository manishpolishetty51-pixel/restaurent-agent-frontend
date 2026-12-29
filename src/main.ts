import "./style.css";
import { questionFor } from "./demo";
import { parseTools, StreamEvent, type Gemini, type Jev, type Question, type State, type ToolResult } from "./schemas";

/*
 * Backend: restaurent-agent (FastAPI), a guided flow: cuisine -> restaurant -> date -> party size -> availability.
 * Jev is the agent: it reads each answer, the backend runs the matching tool, and Jev replies.
 *   POST /chat   { message, history: [{role, content}], state? }
 *                -> { jev: { source, available, understood: {question_id, choice, confidence, method},
 *                            reply, tool_calls: [{name, args, output}],
 *                            next_question: {id, text, choices: [{key, label, message}]} },
 *                     state }   <- sent back unchanged with the next request
 *   GET  /health -> { status: "ok" }
 * The user can click a choice (sends its `message`) or type freely.
 */

function $<T extends HTMLElement>(id: string): T {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} missing`);
  return e as T;
}
const chat = $("chat");
const form = $<HTMLFormElement>("form");
const input = $<HTMLInputElement>("input");
const apiUrl = $<HTMLInputElement>("apiUrl");
const health = $("health");
const sendBtn = form.querySelector("button") as HTMLButtonElement;

apiUrl.value = import.meta.env.VITE_API_URL ?? "http://localhost:8000";

type Turn = { role: "user" | "assistant"; content: string };
const history: Turn[] = [];
let state: State | null = null; // echoed back to the backend on every request

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
const jsonBlock = (v: unknown) => el("pre", "", JSON.stringify(v, null, 2));
const scrollDown = () => { chat.scrollTop = chat.scrollHeight; };
const base = () => apiUrl.value.replace(/\/+$/, "");

// ---------- Backend ----------
/** POST /chat/stream and call `onEvent` for each newline-delimited JSON event as it arrives. */
async function ask(message: string, onEvent: (e: StreamEvent) => void): Promise<void> {
  const res = await fetch(`${base()}/chat/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, history, state }),
  });
  if (!res.ok || !res.body) {
    const detail = await res.json().then((j: { detail?: unknown }) => (typeof j.detail === "string" ? j.detail : null), () => null);
    throw new Error(detail ?? `Backend returned ${res.status}`);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  const newline = String.fromCharCode(10);
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += value;
    let nl: number;
    while ((nl = buf.indexOf(newline)) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) onEvent(StreamEvent.parse(JSON.parse(line)));
    }
    if (done) break;
  }
}

async function checkHealth(): Promise<void> {
  try {
    const r = await fetch(`${base()}/health`);
    const ok = r.ok && ((await r.json()) as { status?: string }).status === "ok";
    health.className = ok ? "dot ok" : "dot bad";
    health.title = ok ? "Backend online" : "Backend unhealthy";
  } catch {
    health.className = "dot bad";
    health.title = "Backend unreachable";
  }
}

// ---------- Rendering ----------
function renderTool(t: ToolResult): HTMLElement {
  const box = el("div", "tool");

  if (!t.ok) {
    box.append(el("div", "tool-name", `🔧 ${t.name}`));
    box.append(el("div", "msg bot err", `Unexpected tool output (${t.issues})`), jsonBlock(t.raw));
    return box;
  }

  const c = t.call;
  const args = Object.entries(c.args).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ");
  box.append(el("div", "tool-name", `🔧 ${c.name}(${args})`));
  const grid = el("div", "cards");

  // Exhaustive switch: adding a tool to the schema without a renderer is a compile error.
  switch (c.name) {
    case "search_restaurants_by_cuisine": {
      if (!c.output.length) { box.append(el("div", "msg bot", "No restaurants found for that cuisine.")); break; }
      for (const r of c.output) {
        const card = el("div", "card");
        card.append(el("h3", "", r.name), el("div", "meta", `⭐ ${r.rating}  ·  ${r.price}`));
        grid.append(card);
      }
      box.append(grid);
      break;
    }
    case "get_restaurant_details": {
      if ("error" in c.output) { box.append(el("div", "msg bot err", c.output.error)); break; }
      const card = el("div", "card");
      const dl = el("dl");
      for (const [k, v] of Object.entries(c.output)) dl.append(el("dt", "", k), el("dd", "", String(v)));
      card.append(dl);
      grid.append(card);
      box.append(grid);
      break;
    }
    case "check_reservation_availability": {
      const ok = c.output.startsWith("✓");
      const card = el("div", "card");
      card.append(el("span", `badge ${ok ? "ok" : "bad"}`, ok ? "Available" : "Unavailable"), el("div", "meta", c.output));
      grid.append(card);
      box.append(grid);
      break;
    }
    case "get_specialities": {
      if ("error" in c.output) { box.append(el("div", "msg bot err", c.output.error)); break; }
      const { matched_dish, cuisines } = c.output;
      if (matched_dish) {
        // A single dish: just the dish and the restaurants that serve it.
        for (const group of cuisines) {
          for (const d of group.dishes) {
            const card = el("div", "card hit");
            card.append(el("h3", "", d.dish), el("div", "meta", `${group.cuisine} speciality · served at ${d.restaurants.length} restaurant${d.restaurants.length === 1 ? "" : "s"}`));
            for (const r of d.restaurants) {
              const line = el("div", "dish-restaurant");
              line.append(el("strong", "", r.name), el("div", "meta", [`⭐ ${r.rating}`, r.price, r.hours, r.address].filter(Boolean).join("  ·  ")));
              card.append(line);
            }
            grid.append(card);
          }
        }
        box.append(grid);
        break;
      }
      for (const group of cuisines) {
        box.append(el("div", "group-title", `${group.cuisine} specialities`));
        const cards = el("div", "cards");
        for (const d of group.dishes) {
          const card = el("div", "card");
          card.append(el("h3", "", d.dish), el("div", "meta", `Served at: ${d.restaurants.map((r) => r.name).join(", ")}`));
          cards.append(card);
        }
        box.append(cards);
      }
      break;
    }
    default: {
      const _never: never = c;
      void _never;
    }
  }
  return box;
}

/** Jev's answer: tool results, its reply, how it read the user's last answer, then the next question. Clicking a choice sends its `message`; typing works too. */
function renderJev(jev: Jev | null, q: Question): HTMLElement {
  const box = el("div", "answer jev");
  box.append(el("div", "source-tag", jev?.source ?? "Jev"));
  if (jev) {
    parseTools(jev.tool_calls).forEach((t) => box.append(renderTool(t)));
    if (jev.reply) box.append(el("div", "answer-text", jev.reply));
    const u = jev.understood;
    if (!jev.available) {
      box.append(el("div", "badge bad", "Jev unavailable, matched by text"));
    } else {
      const pct = u.confidence === null ? "" : ` · ${Math.round(u.confidence * 100)}%`;
      box.append(el("div", "badge", `understood ${u.question_id}: ${u.choice ?? "no match"}${pct}`));
    }
  }
  const opts = el("div", "options");
  opts.append(el("div", "options-prompt", q.text));
  const row = el("div", "chips-row");
  for (const c of q.choices) {
    const b = el("button", c.key === "restart" ? "own" : "", c.label);
    b.type = "button";
    b.title = c.description ?? "";
    b.addEventListener("click", () => void send(c.message));
    row.append(b);
  }
  opts.append(row);
  box.append(opts);
  return box;
}

/** Gemini's follow-up, shown after Jev's block. */
function renderGemini(g: Gemini): HTMLElement {
  const box = el("div", "answer gemini");
  box.append(el("div", "source-tag", g.source), el("div", "answer-text", g.reply));
  return box;
}

/** True when Jev's answer is the details of one dish (the get_specialities tool with a matched dish). */
function isDishAnswer(jev: Jev): boolean {
  return parseTools(jev.tool_calls).some(
    (t) => t.ok && t.call.name === "get_specialities" && !("error" in t.call.output) && t.call.output.matched_dish !== null,
  );
}

// ---------- Events ----------
async function send(text: string): Promise<void> {
  text = text.trim();
  if (!text) return;
  document.querySelectorAll(".options").forEach((n) => n.remove()); // old choices are stale now (the Jev label and understanding stay)
  chat.append(el("div", "msg user", text));
  input.value = "";
  const typing = el("div", "msg bot typing", "Thinking…");
  chat.append(typing);
  scrollDown();
  sendBtn.disabled = true;
  try {
    let reply = "";
    let dishTurn = false; // this turn answers a single dish
    await ask(text, (e) => {
      if (e.type === "jev") {
        state = e.state;
        reply = e.jev.reply;
        dishTurn = isDishAnswer(e.jev);
        // A new dish replaces the previous dish's details (and Gemini's comment on them).
        if (dishTurn) document.querySelectorAll("[data-dish-turn]").forEach((n) => n.remove());
        const block = renderJev(e.jev, e.jev.next_question);
        if (dishTurn) block.dataset.dishTurn = "1";
        chat.insertBefore(block, typing);
      } else if (e.type === "gemini") {
        const block = renderGemini(e.gemini);
        if (dishTurn) block.dataset.dishTurn = "1";
        chat.insertBefore(block, typing);
      } else {
        chat.insertBefore(el("div", "msg bot err", e.detail), typing);
      }
      scrollDown();
    });
    history.push({ role: "user", content: text }, { role: "assistant", content: reply });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    chat.append(el("div", "msg bot err", `${msg} (is the backend running at ${base()}?)`));
  } finally {
    typing.remove();
    sendBtn.disabled = false;
    input.focus();
    scrollDown();
  }
}

form.addEventListener("submit", (e) => { e.preventDefault(); void send(input.value); });
apiUrl.addEventListener("change", () => void checkHealth());

chat.append(el("div", "msg bot", "Hi! I can find restaurants by cuisine, show details, and check reservation availability."));
chat.append(renderJev(null, questionFor({ asking: "cuisine" }))); // the backend's first question (flow.py START)
void checkHealth();
