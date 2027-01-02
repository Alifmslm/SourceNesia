import "server-only";
import { sourcingBriefSchema, type ExtractContext } from "./brief";
import { buildUserPrompt, SYSTEM_PROMPT } from "./prompt";
import { modelFromEnv, TOOL_CALL_TIMEOUT_MS, type AiProvider, type ExtractionOutcome, type ToolCallOutcome, type ToolRequest } from "./provider";
import { briefJsonSchema } from "./schema";

/*
 * Grok provider (xAI). xAI exposes an OpenAI-compatible Chat Completions API with
 * JSON Schema structured outputs (extract) and function calling (nextToolCall).
 * Like every provider it only chooses; tools run in our code, and none can send an RFQ.
 */

export const DEFAULT_GROK_MODEL = "grok-4.7";
const API_URL = "https://api.x.ai/v1/chat/completions";

function apiKey() {
  return process.env.XAI_API_KEY?.trim() || process.env.GROK_API_KEY?.trim();
}

type GrokResponse = {
  model?: string;
  choices?: {
    message?: { content?: string | null; refusal?: string | null; tool_calls?: { function?: { name?: string; arguments?: string } }[] };
    finish_reason?: string | null;
  }[];
};

type GrokReply = { ok: true; choice: NonNullable<GrokResponse["choices"]>[number]; model: string } | { ok: false; reason: "error" | "refusal" | "unparsed" };

async function callGrok(model: string, system: string, user: string, options: Record<string, unknown>, timeoutMs: number): Promise<GrokReply> {
  let response: Response;
  try {
    response = await fetch(API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey()}` },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        ...options,
      }),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch (error) {
    console.error("[agent] Grok request failed", error);
    return { ok: false, reason: "error" };
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    console.error(`[agent] Grok API error ${response.status}: ${detail.slice(0, 200)}`);
    return { ok: false, reason: "error" };
  }

  let data: GrokResponse;
  try {
    data = (await response.json()) as GrokResponse;
  } catch {
    return { ok: false, reason: "unparsed" };
  }

  const choice = data.choices?.[0];
  if (!choice) return { ok: false, reason: "unparsed" };
  if (choice.message?.refusal || choice.finish_reason === "content_filter") return { ok: false, reason: "refusal" };
  return { ok: true, choice, model: data.model ?? model };
}

async function nextGrokToolCall({ system, user, tools }: ToolRequest, model: string): Promise<ToolCallOutcome> {
  const reply = await callGrok(
    model,
    system,
    user,
    {
      max_tokens: 2048,
      tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.schema } })),
      tool_choice: "required",
      parallel_tool_calls: false,
    },
    TOOL_CALL_TIMEOUT_MS,
  );
  if (!reply.ok) return reply;
  const call = reply.choice.message?.tool_calls?.[0]?.function;
  if (!call?.name) return { ok: false, reason: "unparsed" };
  try {
    return { ok: true, name: call.name, args: JSON.parse(call.arguments || "{}") };
  } catch {
    return { ok: false, reason: "unparsed" };
  }
}

async function extractWithGrok(input: string, ctx: ExtractContext, model: string): Promise<ExtractionOutcome> {
  const reply = await callGrok(
    model,
    SYSTEM_PROMPT,
    buildUserPrompt(input, ctx),
    {
      max_tokens: 4096,
      response_format: {
        type: "json_schema",
        json_schema: { name: "sourcing_brief", schema: briefJsonSchema, strict: true },
      },
    },
    45_000,
  );
  if (!reply.ok) return reply;

  const text = reply.choice.message?.content?.trim();
  if (!text) return { ok: false, reason: "unparsed" };

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, reason: "unparsed" };
  }
  const parsed = sourcingBriefSchema.safeParse(json);
  if (!parsed.success) return { ok: false, reason: "unparsed" };
  return { ok: true, brief: parsed.data, model: reply.model };
}

export const grokProvider: AiProvider = {
  id: "grok",
  name: "Grok",
  defaultModel: DEFAULT_GROK_MODEL,
  configured: () => Boolean(apiKey()),
  model: () => modelFromEnv("GROK_MODEL", modelFromEnv("XAI_MODEL", DEFAULT_GROK_MODEL)),
  extract: (input, ctx) => extractWithGrok(input, ctx, modelFromEnv("GROK_MODEL", modelFromEnv("XAI_MODEL", DEFAULT_GROK_MODEL))),
  nextToolCall: (request) => nextGrokToolCall(request, modelFromEnv("GROK_MODEL", modelFromEnv("XAI_MODEL", DEFAULT_GROK_MODEL))),
};
