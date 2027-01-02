import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { providerForRun } from "@/lib/ai";
import { db } from "@/lib/db";
import { MAX_PRESELECTED, readProposal } from "@/lib/services/agent";
import { nextOfflineCall } from "./offline-planner";
import { buildToolRequest, splitNote } from "./prompt";
import { applyStep, initialState, type StepResult } from "./state";
import { executeTool, ToolError } from "./tools";

/*
 * Executes an agent run, one tool call at a time:
 *
 *   claim lock ──▶ planner picks a tool ──▶ registry checks and runs it ──▶ AgentStep row ──┐
 *                        ▲                                                                  │
 *                        └────────────────── until approval is requested ◀──────────────────┘
 *
 * The planner is the AI model that read the request. After MAX_FAILURES problems
 * in a row, MAX_MODEL_STEPS steps or MODEL_BUDGET_MS, the rule-based planner
 * finishes the run from wherever it is.
 */
export const MAX_MODEL_STEPS = 12;
export const MAX_FAILURES = 3;
const MAX_TOTAL_STEPS = 24;
const MODEL_BUDGET_MS = 60_000;
// Longer than any single step, so a live run never looks abandoned.
const LOCK_MS = 45_000;

class LockLostError extends Error {}

export async function runAgent(runId: string, buyerId: string): Promise<void> {
  const now = new Date();
  let lock = new Date(now.getTime() + LOCK_MS);
  const { count } = await db.agentRun.updateMany({
    where: { id: runId, buyerId, status: { in: ["RUNNING", "FAILED"] }, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
    data: { status: "RUNNING", lockedUntil: lock },
  });
  if (count !== 1) return;

  /** Writes only while this process still holds the lock. */
  const whileLocked = async (data: Prisma.AgentRunUpdateManyMutationInput) => {
    const { count } = await db.agentRun.updateMany({ where: { id: runId, lockedUntil: lock }, data });
    if (count !== 1) throw new LockLostError();
  };

  try {
    const run = await db.agentRun.findUniqueOrThrow({ where: { id: runId }, include: { steps: { orderBy: { seq: "asc" } } } });
    const proposal = readProposal(run.proposal);
    if (!proposal) throw new Error("run has no proposal");

    const steps: { tool: string; input: unknown; output: unknown; error: string | null }[] = run.steps;
    let state = initialState(proposal.brief, proposal.deliveryFlexible);
    for (const s of run.steps) if (!s.error) state = applyStep(state, { tool: s.tool, output: s.output } as StepResult);

    let model = proposal.plannerFallback ? null : providerForRun(run.provider);
    const deadline = Date.now() + MODEL_BUDGET_MS;
    let failures = 0;

    while (!state.approvalRequested) {
      if (steps.length >= MAX_TOTAL_STEPS) throw new Error("step limit reached");
      if (model && (failures >= MAX_FAILURES || steps.length >= MAX_MODEL_STEPS || Date.now() > deadline)) {
        model = null;
        proposal.plannerFallback = true;
        await whileLocked({ proposal: proposal as Prisma.InputJsonValue });
      }
      const next = new Date(Date.now() + LOCK_MS);
      await whileLocked({ lockedUntil: next });
      lock = next;

      const started = Date.now();
      let call: { name: string; args: unknown; note: string | null };
      if (model) {
        const choice = await model.nextToolCall(buildToolRequest(state, steps, new Date()));
        if (!choice.ok) {
          failures = choice.reason === "refusal" ? MAX_FAILURES : failures + 1;
          continue;
        }
        call = { name: choice.name, ...splitNote(choice) };
      } else {
        call = nextOfflineCall(state, MAX_PRESELECTED);
      }

      const record = { runId, seq: steps.length + 1, tool: call.name.slice(0, 60), actor: model?.id ?? "offline", note: call.note };
      try {
        const { input, result } = await executeTool(call.name, call.args, state, { buyerId, runId, proposal });
        await db.agentStep.create({ data: { ...record, input: input as Prisma.InputJsonValue, output: result.output as Prisma.InputJsonValue, durationMs: Date.now() - started } });
        steps.push({ tool: result.tool, input, output: result.output, error: null });
        state = applyStep(state, result);
        failures = 0;
      } catch (error) {
        // Rule-based steps are ours: an error there is a bug, not something to retry.
        if (!(error instanceof ToolError) || !model) throw error;
        const input = JSON.stringify(call.args ?? {}).length <= 2000 ? (call.args ?? {}) : {};
        await db.agentStep.create({ data: { ...record, input: input as Prisma.InputJsonValue, error: error.message, durationMs: Date.now() - started } });
        steps.push({ tool: record.tool, input, output: null, error: error.message });
        failures++;
      }
    }
    await whileLocked({ status: "WAITING_APPROVAL", lockedUntil: null });
  } catch (error) {
    if (error instanceof LockLostError) return;
    console.error(`[agent] run ${runId} failed`, error);
    await db.agentRun.updateMany({ where: { id: runId, lockedUntil: lock }, data: { status: "FAILED", lockedUntil: null } });
  }
}
