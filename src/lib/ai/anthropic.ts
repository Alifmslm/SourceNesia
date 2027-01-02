import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { sourcingBriefSchema, type ExtractContext } from "./brief";
import { buildUserPrompt, SYSTEM_PROMPT } from "./prompt";
import { modelFromEnv, TOOL_CALL_TIMEOUT_MS, type AiProvider, type ExtractionOutcome, type ToolCallOutcome, type ToolRequest } from "./provider";

/*
 * Claude provider.
 *   extract       structured output: buyer text ──▶ SourcingBrief, validated again by zod
 *   nextToolCall  tool use: run so far ──▶ one tool name and its arguments
 * Claude only chooses; tools run in our code, and none of them can send an RFQ.
 */

export const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";

let client: Anthropic | null = null;
function getClient() {
  client ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: 45_000, maxRetries: 1 });
  return client;
}

async function extractWithClaude(input: string, ctx: ExtractContext, model: string): Promise<ExtractionOutcome> {
  try {
    const response = await getClient().beta.messages.parse({
      model,
      max_tokens: 4000,
      // If the model declines, the API retries on a fallback model it picks per refusal category.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: betaZodOutputFormat(sourcingBriefSchema) },
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: buildUserPrompt(input, ctx) }],
    });
    if (response.stop_reason === "refusal") return { ok: false, reason: "refusal" };
    const parsed = response.parsed_output ? sourcingBriefSchema.safeParse(response.parsed_output) : null;
    if (!parsed?.success) return { ok: false, reason: "unparsed" };
    return { ok: true, brief: parsed.data, model: response.model };
  } catch (error) {
    if (error instanceof Anthropic.APIError) console.error(`[agent] Claude API error ${error.status}: ${error.message}`);
    else console.error("[agent] Claude request failed", error);
    return { ok: false, reason: "error" };
  }
}

async function nextClaudeToolCall({ system, user, tools }: ToolRequest, model: string): Promise<ToolCallOutcome> {
  try {
    const response = await getClient().beta.messages.create(
      {
        model,
        max_tokens: 4000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "low" },
        system,
        messages: [{ role: "user", content: user }],
        tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: { type: "object" as const, ...t.schema }, strict: true })),
        // Current Claude models reject a forced tool choice; the system prompt asks for exactly one call.
        tool_choice: { type: "auto", disable_parallel_tool_use: true },
      },
      { timeout: TOOL_CALL_TIMEOUT_MS, maxRetries: 0 },
    );
    if (response.stop_reason === "refusal") return { ok: false, reason: "refusal" };
    const call = response.content.find((b) => b.type === "tool_use");
    if (response.stop_reason !== "tool_use" || !call) return { ok: false, reason: "unparsed" };
    return { ok: true, name: call.name, args: call.input };
  } catch (error) {
    if (error instanceof Anthropic.APIError) console.error(`[agent] Claude API error ${error.status}: ${error.message}`);
    else console.error("[agent] Claude request failed", error);
    return { ok: false, reason: "error" };
  }
}

export const claudeProvider: AiProvider = {
  id: "claude",
  name: "Claude",
  defaultModel: DEFAULT_CLAUDE_MODEL,
  configured: () => Boolean(process.env.ANTHROPIC_API_KEY?.trim()),
  model: () => modelFromEnv("ANTHROPIC_MODEL", DEFAULT_CLAUDE_MODEL),
  extract: (input, ctx) => extractWithClaude(input, ctx, modelFromEnv("ANTHROPIC_MODEL", DEFAULT_CLAUDE_MODEL)),
  nextToolCall: (request) => nextClaudeToolCall(request, modelFromEnv("ANTHROPIC_MODEL", DEFAULT_CLAUDE_MODEL)),
};
