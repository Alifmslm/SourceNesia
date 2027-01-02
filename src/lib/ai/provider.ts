import "server-only";
import type { ExtractContext, SourcingBrief } from "./brief";

export type AiProviderId = "gemini" | "claude" | "grok";

export type ExtractionOutcome = { ok: true; brief: SourcingBrief; model: string } | { ok: false; reason: "error" | "refusal" | "unparsed" };

export type ToolSpec = { name: string; description: string; schema: Record<string, unknown> };
export type ToolRequest = { system: string; user: string; tools: ToolSpec[] };
/** The model's choice, unchecked: the tool registry validates the name and the arguments. */
export type ToolCallOutcome = { ok: true; name: string; args: unknown } | { ok: false; reason: "error" | "refusal" | "unparsed" };

/** How long one "choose the next tool" call may take. */
export const TOOL_CALL_TIMEOUT_MS = 20_000;

/**
 * One adapter per model family, with two jobs: read free text into a
 * SourcingBrief, and choose the next tool for a run. The provider name and model
 * are kept for display and stored on the AgentRun.
 */
export type AiProvider = {
  id: AiProviderId;
  name: string;
  defaultModel: string;
  configured: () => boolean;
  model: () => string;
  extract: (input: string, ctx: ExtractContext) => Promise<ExtractionOutcome>;
  nextToolCall: (request: ToolRequest) => Promise<ToolCallOutcome>;
};

/** AI_MODEL overrides any provider; the provider-specific variable, then the default, come next. */
export function modelFromEnv(providerVar: string, fallback: string) {
  return process.env.AI_MODEL?.trim() || process.env[providerVar]?.trim() || fallback;
}
