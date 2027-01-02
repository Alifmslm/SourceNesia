import "server-only";
import { sourcingBriefSchema, type ExtractContext } from "./brief";
import { buildUserPrompt, SYSTEM_PROMPT } from "./prompt";
import { modelFromEnv, TOOL_CALL_TIMEOUT_MS, type AiProvider, type ExtractionOutcome, type ToolCallOutcome, type ToolRequest } from "./provider";
import { briefJsonSchema } from "./schema";

/*
 * Gemini provider (Google AI Studio / Gemini Developer API).
 *   extract       structured output: buyer text ──▶ SourcingBrief, validated again by zod
 *   nextToolCall  function calling: run so far ──▶ one tool name and its arguments
 * Gemini only chooses; tools run in our code, and none of them can send an RFQ.
 */

export const DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-lite";
const API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

const REFUSAL_FINISH_REASONS = new Set(["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY"]);

function apiKey() {
  return process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim();
}

type GeminiResponse = {
  candidates?: {
    content?: { parts?: { text?: string; thought?: boolean; functionCall?: { name?: string; args?: unknown } }[] };
    finishReason?: string;
  }[];
  promptFeedback?: { blockReason?: string };
  modelVersion?: string;
};

type GeminiReply = { ok: true; parts: NonNullable<NonNullable<NonNullable<GeminiResponse["candidates"]>[number]["content"]>["parts"]>; model: string } | { ok: false; reason: "error" | "refusal" | "unparsed" };

async function callGemini(model: string, body: unknown, timeoutMs: number): Promise<GeminiReply> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey()! },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch (error) {
    console.error("[agent] Gemini request failed", error);
    return { ok: false, reason: "error" };
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    console.error(`[agent] Gemini API error ${response.status}: ${detail.slice(0, 200)}`);
    return { ok: false, reason: "error" };
  }

  let data: GeminiResponse;
  try {
    data = (await response.json()) as GeminiResponse;
  } catch {
    return { ok: false, reason: "unparsed" };
  }

  if (data.promptFeedback?.blockReason) return { ok: false, reason: "refusal" };
  const candidate = data.candidates?.[0];
  if (!candidate) return { ok: false, reason: "unparsed" };
  if (candidate.finishReason && REFUSAL_FINISH_REASONS.has(candidate.finishReason)) return { ok: false, reason: "refusal" };
  return { ok: true, parts: candidate.content?.parts ?? [], model: data.modelVersion ?? model };
}

async function nextGeminiToolCall({ system, user, tools }: ToolRequest, model: string): Promise<ToolCallOutcome> {
  const reply = await callGemini(
    model,
    {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.schema })) }],
      toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: tools.map((t) => t.name) } },
      generationConfig: { temperature: 0.2, maxOutputTokens: 2048, thinkingConfig: { thinkingBudget: 0 } },
    },
    TOOL_CALL_TIMEOUT_MS,
  );
  if (!reply.ok) return reply;
  // One step at a time: the next choice should see this step's result.
  const call = reply.parts.find((p) => p.functionCall?.name)?.functionCall;
  return call ? { ok: true, name: call.name!, args: call.args ?? {} } : { ok: false, reason: "unparsed" };
}

async function extractWithGemini(input: string, ctx: ExtractContext, model: string): Promise<ExtractionOutcome> {
  const reply = await callGemini(
    model,
    {
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: "user", parts: [{ text: buildUserPrompt(input, ctx) }] }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 4096,
        responseMimeType: "application/json",
        responseJsonSchema: briefJsonSchema,
        thinkingConfig: { thinkingBudget: 0 },
      },
    },
    45_000,
  );
  if (!reply.ok) return reply;

  const text = reply.parts.filter((p) => typeof p.text === "string" && !p.thought).map((p) => p.text).join("");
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

export const geminiProvider: AiProvider = {
  id: "gemini",
  name: "Gemini",
  defaultModel: DEFAULT_GEMINI_MODEL,
  configured: () => Boolean(apiKey()),
  model: () => modelFromEnv("GEMINI_MODEL", DEFAULT_GEMINI_MODEL),
  extract: (input, ctx) => extractWithGemini(input, ctx, modelFromEnv("GEMINI_MODEL", DEFAULT_GEMINI_MODEL)),
  nextToolCall: (request) => nextGeminiToolCall(request, modelFromEnv("GEMINI_MODEL", DEFAULT_GEMINI_MODEL)),
};
