import { z } from "zod";

// ---- Tool output schemas (mirror restaurent-agent/tools.py) ----
export const RestaurantSummary = z.object({
  name: z.string(),
  rating: z.number(),
  price: z.string(),
});

export const RestaurantDetails = z.object({
  cuisine: z.string(),
  rating: z.number(),
  address: z.string(),
  phone: z.string(),
  hours: z.string(),
  speciality: z.string(),
});

/** In a single-dish answer the restaurants also carry address and hours. */
const SpecialityRestaurant = RestaurantSummary.extend({
  address: z.string().optional(),
  hours: z.string().optional(),
});

export const Specialities = z.object({
  query: z.string(),
  matched_dish: z.string().nullable(),
  cuisines: z.array(
    z.object({
      cuisine: z.string(),
      dishes: z.array(z.object({ dish: z.string(), restaurants: z.array(SpecialityRestaurant) })),
    }),
  ),
});

export const ToolError = z.object({ error: z.string() });

/** The backend sends every tool result as a string; list/dict results are JSON text. */
const jsonText = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((v) => {
    if (typeof v !== "string") return v;
    try { return JSON.parse(v); } catch { return v; }
  }, schema);

// ---- Tool calls: discriminated union on `name`; the backend sends name + args + output ----
export const ToolCall = z.discriminatedUnion("name", [
  z.object({
    name: z.literal("search_restaurants_by_cuisine"),
    args: z.object({ cuisine_type: z.string() }),
    output: jsonText(z.array(RestaurantSummary)),
  }),
  z.object({
    name: z.literal("get_restaurant_details"),
    args: z.object({ restaurant_name: z.string() }),
    output: jsonText(z.union([RestaurantDetails, ToolError])),
  }),
  z.object({
    name: z.literal("check_reservation_availability"),
    args: z.object({
      restaurant_name: z.string(),
      date: z.string(),
      party_size: z.number(),
    }),
    output: z.string(),
  }),
  z.object({
    name: z.literal("get_specialities"),
    args: z.object({ query: z.string() }),
    output: jsonText(z.union([Specialities, ToolError])),
  }),
]);
export type ToolCall = z.infer<typeof ToolCall>;

// ---- Jev's question format (flow.py): clicking a choice sends its `message` ----
export const Choice = z.object({
  key: z.string(),
  label: z.string(),
  description: z.string().optional(),
  message: z.string(),
});
export const Question = z.object({
  id: z.string(), // cuisine | restaurant | date | party
  type: z.string(),
  text: z.string(),
  choices: z.array(Choice),
});
export type Question = z.infer<typeof Question>;

// ---- `jev`: the agent. Its reading of the user's answer, its reply and tool calls, and the next question (jev_decision.py, flow.py) ----
export const Jev = z.object({
  source: z.string().default("Jev"),
  available: z.boolean(),
  understood: z.object({
    question_id: z.string(),
    choice: z.string().nullable(),
    confidence: z.number().nullable(),
    method: z.string(), // "jev" | "fallback"
  }),
  reply: z.string(),
  tool_calls: z.array(z.unknown()),
  next_question: Question,
});
export type Jev = z.infer<typeof Jev>;

/** Opaque conversation state: echoed back to the backend on the next request. */
export const State = z.record(z.string(), z.unknown());
export type State = z.infer<typeof State>;

// ---- Full /chat response (main.py ChatResponse) ----
export const ChatResponse = z.object({
  jev: Jev,
  state: State,
});
export type ChatResponse = z.infer<typeof ChatResponse>;

export type ToolResult =
  | { ok: true; call: ToolCall }
  | { ok: false; name: string; raw: unknown; issues: string };

/** Validate each tool call; one that does not match its schema is still shown, as raw JSON. */
export function parseTools(calls: unknown[]): ToolResult[] {
  return calls.map((raw): ToolResult => {
    const parsed = ToolCall.safeParse(raw);
    if (parsed.success) return { ok: true, call: parsed.data };
    const name = (raw as { name?: unknown } | null)?.name;
    return {
      ok: false,
      name: typeof name === "string" ? name : "unknown_tool",
      raw,
      issues: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; "),
    };
  });
}

// ---- Gemini's follow-up, sent after Jev's answer (main.py gemini_follow_up) ----
export const Gemini = z.object({
  source: z.string().default("Google Gemini"),
  reply: z.string(),
});
export type Gemini = z.infer<typeof Gemini>;

/** One line of POST /chat/stream: Jev's answer first, then Gemini's follow-up. */
export const StreamEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("jev"), jev: Jev, state: State }),
  z.object({ type: z.literal("gemini"), gemini: Gemini }),
  z.object({ type: z.literal("error"), detail: z.string() }),
]);
export type StreamEvent = z.infer<typeof StreamEvent>;
