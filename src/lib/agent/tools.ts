import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { toJsonSchema } from "@/lib/ai/schema";
import type { ToolSpec } from "@/lib/ai/provider";
import { db } from "@/lib/db";
import { MAX_PRESELECTED, compareCapacity, compareCertifications, describeSuppliers, findCandidates, finalMatches, type AgentProposal } from "@/lib/services/agent";
import { TOOL_NAMES, ineligibleReason, type AgentState, type Candidate, type StepResult, type ToolName, type ToolOutputs } from "./state";

/*
 * The only things an agent run can do. A model picks a name and arguments; this
 * file decides whether that is allowed and runs it:
 *
 *   name ──▶ known tool? ──▶ available now? ──▶ arguments valid (zod)? ──▶ execute
 *
 * There is deliberately no tool that sends an RFQ. request_human_approval ends
 * the run, and sending happens in writeRfq, which needs the buyer's approval row.
 * buyerId and runId come from the signed-in session, never from the model.
 */

export type ToolContext = { buyerId: string; runId: string; proposal: AgentProposal };

/** A problem the planner can fix by choosing differently. The message goes back to the model. */
export class ToolError extends Error {}

const MAX_CANDIDATES = 8;
const MAX_SEARCHES = 3;

const refs = z.array(z.string().max(8)).min(1).max(MAX_CANDIDATES).describe("Supplier refs from search_suppliers, e.g. [\"S1\", \"S2\"]. Pass all the suppliers to check in one call.");

type Tool<N extends ToolName, S extends z.ZodType> = {
  effect: "plan" | "read" | "draft" | "approval";
  description: string;
  input: S;
  /** Hides the tool when it cannot do anything useful yet. */
  available: (state: AgentState) => boolean;
  execute: (input: z.infer<S>, state: AgentState, ctx: ToolContext) => Promise<ToolOutputs[N]>;
};
const tool = <N extends ToolName, S extends z.ZodType>(_name: N, t: Tool<N, S>) => t;

function resolve(state: AgentState, wanted: string[]): Candidate[] {
  return [...new Set(wanted)].map((ref) => {
    const found = state.candidates.find((c) => c.ref === ref);
    if (!found) throw new ToolError(`Unknown supplier ref "${ref.slice(0, 8)}". Use only refs returned by search_suppliers.`);
    return found;
  });
}

const working = (s: AgentState) => s.plan.length > 0 && !s.drafted;

export const TOOLS = {
  set_plan: tool("set_plan", {
    effect: "plan",
    description: "Split the request into 3 to 6 ordered steps before doing anything else. Each step names the tool it will use and its goal for this request.",
    input: z.object({
      steps: z
        .array(z.object({ tool: z.enum(TOOL_NAMES).exclude(["set_plan"]), goal: z.string().max(200).describe("What this step should find out or produce, max 12 words, in the buyer's language.") }))
        .min(2)
        .max(7),
    }),
    available: (s) => !s.plan.length,
    execute: async ({ steps }) => ({ steps: steps.map((s) => ({ tool: s.tool, goal: s.goal.trim().slice(0, 120) })) }),
  }),

  search_suppliers: tool("search_suppliers", {
    effect: "read",
    description: `Search published Indonesian suppliers by product keywords. Returns refs (S1, S2...) used by the other tools. At most ${MAX_SEARCHES} searches per run; search again with broader or different words when nothing useful came back.`,
    input: z.object({
      terms: z.array(z.string().trim().min(2).max(60)).min(1).max(6).describe("Short English product keywords, most specific first. No quantities, countries or certifications."),
      include_same_category: z.boolean().describe("Also list suppliers in the same category without a matching product."),
    }),
    available: (s) => working(s) && s.searches < MAX_SEARCHES,
    execute: async (input, state, ctx) => {
      const terms = input.terms.map((t) => t.toLowerCase());
      const known = new Map(state.candidates.map((c) => [c.supplierId, c]));
      const rows = await findCandidates({ ...state.brief, searchTerms: terms }, ctx.buyerId, input.include_same_category);
      let next = state.candidates.length;
      const candidates = rows.flatMap((r) => {
        const old = known.get(r.supplierId);
        if (old) return [{ ...old, product: old.product ?? r.product }];
        return next < MAX_CANDIDATES ? [{ ref: `S${++next}`, ...r }] : [];
      });
      return { terms, newCandidates: next - state.candidates.length, candidates };
    },
  }),

  get_supplier_details: tool("get_supplier_details", {
    effect: "read",
    description: "Read published facts of suppliers: products, minimum order, lead time, export markets, and what is missing from the profile. Optional; use it when it helps to choose.",
    input: z.object({ suppliers: refs }),
    available: (s) => working(s) && s.candidates.length > 0,
    execute: async ({ suppliers }, state) => ({ suppliers: await describeSuppliers(resolve(state, suppliers)) }),
  }),

  check_supplier_capacity: tool("check_supplier_capacity", {
    effect: "read",
    description: "Compare each supplier's stated monthly capacity with the requested quantity and delivery date. Required before a supplier can be selected when a quantity is given.",
    input: z.object({ suppliers: refs }),
    available: (s) => working(s) && s.candidates.length > 0 && !!s.brief.quantity,
    execute: async ({ suppliers }, state) => ({ suppliers: await compareCapacity(state, resolve(state, suppliers)) }),
  }),

  check_supplier_certifications: tool("check_supplier_certifications", {
    effect: "read",
    description: "Check the certifications the buyer requires against each supplier's profile and documents, with the evidence level. Required before a supplier can be selected when certifications are requested.",
    input: z.object({ suppliers: refs }),
    available: (s) => working(s) && s.candidates.length > 0 && s.brief.requiredCertifications.length > 0,
    execute: async ({ suppliers }, state) => ({ required: state.brief.requiredCertifications, suppliers: await compareCertifications(state, resolve(state, suppliers)) }),
  }),

  create_rfq_draft: tool("create_rfq_draft", {
    effect: "draft",
    description: `Prepare the RFQ draft from the brief with the suppliers to recommend (at most ${MAX_PRESELECTED}). Nothing is sent. Pass an empty list only when no supplier qualifies.`,
    input: z.object({ suppliers: z.array(z.string().max(8)).max(MAX_PRESELECTED).describe("Refs of suppliers that passed every required check, best first.") }),
    available: (s) => working(s) && s.searches > 0,
    execute: async ({ suppliers }, state, ctx) => {
      const selected = resolve(state, suppliers);
      const refused = selected.flatMap((c) => {
        const reason = ineligibleReason(state, c);
        return reason ? [`${c.ref}: ${reason}`] : [];
      });
      if (refused.length) throw new ToolError(`These suppliers cannot be selected. ${refused.join("; ")}.`);
      const open = state.candidates.filter((c) => {
        const reason = ineligibleReason(state, c);
        return !reason || reason.endsWith("not checked yet");
      });
      if (!selected.length && open.length) throw new ToolError(`Some suppliers still qualify or are not checked yet: ${open.map((c) => c.ref).join(", ")}.`);

      const matches = await finalMatches(state, ctx.buyerId, selected);
      ctx.proposal.matches = matches;
      await db.agentRun.update({ where: { id: ctx.runId }, data: { proposal: ctx.proposal as Prisma.InputJsonValue } });
      return { title: state.brief.title, selected: selected.map(({ ref, name }) => ({ ref, name })), considered: state.candidates.length };
    },
  }),

  request_human_approval: tool("request_human_approval", {
    effect: "approval",
    description: "Hand the draft to the buyer, who decides whether it is sent and to whom. This ends your work.",
    input: z.object({}),
    available: (s) => s.drafted && !s.approvalRequested,
    execute: async (_input, _state, ctx) => {
      await db.agentApproval.upsert({ where: { runId: ctx.runId }, create: { runId: ctx.runId, action: "send_rfq" }, update: {} });
      return { action: "send_rfq", status: "waiting" };
    },
  }),
} satisfies { [N in ToolName]: Tool<N, z.ZodType> };

const NOTE = z.string().describe("One short sentence telling the buyer why you take this step now, max 20 words, in the buyer's language. Do not state facts about suppliers that a tool did not return.");

export function availableTools(state: AgentState): ToolName[] {
  return TOOL_NAMES.filter((n) => TOOLS[n].available(state));
}

/** What a model is shown: the tools it may use right now, each with a "note" for the buyer. */
export function toolSpecs(state: AgentState): ToolSpec[] {
  return availableTools(state).map((name) => ({
    name,
    description: TOOLS[name].description,
    schema: toJsonSchema((TOOLS[name].input as z.ZodObject).extend({ note: NOTE })),
  }));
}

/** Runs one call after checking it. Throws ToolError for anything the caller got wrong. */
export async function executeTool(name: string, args: unknown, state: AgentState, ctx: ToolContext): Promise<{ input: Record<string, unknown>; result: StepResult }> {
  const allowed = availableTools(state);
  if (!(allowed as string[]).includes(name)) throw new ToolError(`Tool "${name.slice(0, 40)}" is not available now. Available: ${allowed.join(", ")}.`);
  const t = TOOLS[name as ToolName] as unknown as Tool<ToolName, z.ZodType>;
  const parsed = t.input.safeParse(args);
  if (!parsed.success) throw new ToolError(`Invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ").slice(0, 300)}`);
  const output = await t.execute(parsed.data, state, ctx);
  return { input: parsed.data as Record<string, unknown>, result: { tool: name, output } as StepResult };
}
