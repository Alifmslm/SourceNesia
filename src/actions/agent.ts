"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { getLocale } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { runAgent } from "@/lib/agent/runner";
import { extractBrief } from "@/lib/ai";
import { MAX_AGENT_INPUT, MIN_AGENT_INPUT } from "@/lib/ai/brief";
import { isGibberish, sanitizeRequest } from "@/lib/ai/guard";
import { hasProductSignal } from "@/lib/ai/offline";
import { requireBuyer } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { AGENT_RUNS_PER_HOUR, agentRunsLastHour, briefIsComplete, briefToRfqValues, isInterrupted, missingAnswers, readProposal, type AgentProposal } from "@/lib/services/agent";
import { writeRfq } from "@/lib/services/rfq-write";
import type { FormState } from "@/lib/validations/form";
import { COUNTRY_CODES } from "@/lib/catalog/regions";
import { UNITS } from "@/lib/catalog/options";
import { MAX_INVITED_SUPPLIERS, rfqSchema } from "@/lib/validations/rfq";

/*
 * Sourcing Agent, human in the loop:
 *
 *   1. startAgentRun         buyer text ──▶ brief ──▶ run stored ──▶ runAgent in the background   [nothing sent]
 *   2. answerAgentQuestions  missing details ──▶ runAgent
 *   3. approveAgentRun       buyer ticks suppliers + clicks approve ──▶ RFQ (origin AGENT) + invites
 *      declineAgentRun       buyer says no ──▶ the proposal can never be sent
 *
 * writeRfq is the only path from a run to a supplier's inbox, and it has to claim
 * the run's PENDING approval row, which only exists once the agent asked for it.
 */
export async function startAgentRun(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireBuyer();
  const buyerId = user.buyerProfile.id;
  const input = String(formData.get("request") ?? "").trim();
  const values = { request: input };

  if (input.length < MIN_AGENT_INPUT) return { ok: false, errors: { request: ["agentTooShort"] }, values };
  if (input.length > MAX_AGENT_INPUT) return { ok: false, errors: { request: ["tooLong"] }, values };

  // Guard first: noise is turned away here without a model call.
  const { text, removed } = sanitizeRequest(input);
  if (isGibberish(text, hasProductSignal(text))) return { ok: false, formError: "reject_gibberish", values };

  // Record the attempt before calling the model, so parallel submits cannot slip past the hourly limit.
  const attempt = await db.agentRun.create({ data: { buyerId, input, provider: "pending", proposal: {} }, select: { id: true } });
  if ((await agentRunsLastHour(buyerId)) > AGENT_RUNS_PER_HOUR) {
    await db.agentRun.delete({ where: { id: attempt.id } });
    return { ok: false, formError: "agentRateLimited", values };
  }

  const [buyer, locale] = await Promise.all([db.buyerProfile.findUniqueOrThrow({ where: { id: buyerId }, select: { country: true } }), getLocale()]);
  const result = await extractBrief(text, { buyerCountry: buyer.country, locale, today: new Date() });
  const { intent } = result.brief;
  if (intent !== "sourcing") {
    await db.agentRun.update({ where: { id: attempt.id }, data: { provider: result.provider, status: "REJECTED", proposal: { version: 0, rejected: intent } } });
    return { ok: false, formError: `reject_${intent}`, values };
  }

  const proposal: AgentProposal = {
    version: 1,
    brief: result.brief,
    matches: [],
    model: result.model,
    removed,
    ...(result.fallbackReason ? { fallbackReason: result.fallbackReason } : {}),
    ...(result.fallbackStatus ? { fallbackStatus: result.fallbackStatus } : {}),
  };
  const needsAnswers = missingAnswers(proposal).length > 0;
  await db.agentRun.update({ where: { id: attempt.id }, data: { provider: result.provider, proposal, status: needsAnswers ? "WAITING_INPUT" : "RUNNING" } });
  // The buyer watches the steps on the run page while this continues.
  if (!needsAnswers) after(() => runAgent(attempt.id, buyerId));

  revalidatePath("/buyer/agent");
  redirect({ href: `/buyer/agent/${attempt.id}`, locale });
  return { ok: true };
}

/** The question card: fills the gaps in the brief from the buyer's own answers (no model call). */
export async function answerAgentQuestions(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireBuyer();
  const buyerId = user.buyerProfile.id;
  const runId = String(formData.get("runId") ?? "");
  const run = await db.agentRun.findFirst({ where: { id: runId, buyerId }, select: { id: true, proposal: true, status: true } });
  const proposal = run && readProposal(run.proposal);
  if (!run || !proposal) return { ok: false, formError: "notFound" };
  if (run.status !== "WAITING_INPUT") return { ok: false, formError: "agentAlreadyApproved" };

  const field = (name: string) => String(formData.get(name) ?? "").trim();
  const brief = { ...proposal.brief };
  let deliveryFlexible = proposal.deliveryFlexible;

  for (const missing of missingAnswers(proposal)) {
    if (missing === "quantity") {
      const quantity = Number(field("quantity"));
      const unit = UNITS.find((u) => u === field("unit"));
      if (!Number.isInteger(quantity) || quantity <= 0 || quantity >= 1e9 || !unit) return { ok: false, formError: "answerAll" };
      Object.assign(brief, { quantity, unit });
    } else if (missing === "destination") {
      const country = COUNTRY_CODES.find((c) => c === field("destinationCountry"));
      if (!country) return { ok: false, formError: "answerAll" };
      brief.destinationCountry = country;
    } else {
      const choice = field("delivery");
      const days = ({ "1m": 30, "3m": 90, "6m": 180 } as Record<string, number>)[choice];
      const date = field("deliveryDate");
      if (choice === "flexible") deliveryFlexible = true;
      else if (days) brief.deliveryDate = new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
      else if (choice === "date" && /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= new Date().toISOString().slice(0, 10)) brief.deliveryDate = date;
      else return { ok: false, formError: "answerAll" };
    }
  }

  brief.openQuestions = [];
  const next: AgentProposal = { ...proposal, brief, deliveryFlexible, matches: [] };
  const { count } = await db.agentRun.updateMany({ where: { id: run.id, status: "WAITING_INPUT" }, data: { proposal: next, status: "RUNNING" } });
  if (count) after(() => runAgent(run.id, buyerId));
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function approveAgentRun(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireBuyer();
  const buyerId = user.buyerProfile.id;
  const runId = String(formData.get("runId") ?? "");
  const supplierIds = formData.getAll("supplierIds").map(String).slice(0, MAX_INVITED_SUPPLIERS);

  const run = await db.agentRun.findFirst({ where: { id: runId, buyerId }, select: { id: true, proposal: true, approvedRfqId: true, status: true } });
  const proposal = run && readProposal(run.proposal);
  if (!run || !proposal) return { ok: false, formError: "notFound" };
  if (run.status === "DECLINED") return { ok: false, formError: "agentDeclined" };
  if (run.approvedRfqId || run.status !== "WAITING_APPROVAL") return { ok: false, formError: "agentAlreadyApproved" };
  if (supplierIds.length === 0) return { ok: false, errors: { supplierIds: ["pickSupplier"] }, formError: "fixErrors" };
  // Only suppliers the agent proposed can be invited from this screen.
  const proposed = new Set(proposal.matches.map((m) => m.supplierId));
  if (supplierIds.some((id) => !proposed.has(id))) return { ok: false, formError: "fixErrors" };

  const buyer = await db.buyerProfile.findUniqueOrThrow({ where: { id: buyerId }, select: { country: true } });
  if (missingAnswers(proposal).length || !briefIsComplete(proposal.brief, buyer.country)) return { ok: false, formError: "agentIncomplete" };
  const parsed = rfqSchema.safeParse({ ...briefToRfqValues(proposal.brief, buyer.country, supplierIds), intent: "submit" });
  // A brief with gaps (e.g. no quantity) cannot be sent as is; the buyer completes it in the RFQ form.
  if (!parsed.success) return { ok: false, formError: "agentIncomplete" };

  const result = await writeRfq({ buyerId, rfqId: null, input: parsed.data, agentRunId: run.id });
  if (!result.ok) return { ok: false, errors: result.errors, formError: result.formError };

  revalidatePath("/", "layout");
  redirect({ href: `/buyer/rfqs/${result.id}?notice=submitted`, locale: await getLocale() });
  return { ok: true };
}

/** The buyer says no: the approval is closed for good, so this proposal can never be sent. */
export async function declineAgentRun(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireBuyer();
  const runId = String(formData.get("runId") ?? "");
  const declined = await db.$transaction(async (tx) => {
    // Waits for a simultaneous approval, then finds the run already linked.
    const { count } = await tx.agentRun.updateMany({ where: { id: runId, buyerId: user.buyerProfile.id, status: "WAITING_APPROVAL", approvedRfqId: null }, data: { status: "DECLINED" } });
    if (!count) return false;
    await tx.agentApproval.updateMany({ where: { runId, status: "PENDING" }, data: { status: "DECLINED", decidedAt: new Date() } });
    await tx.agentStep.create({ data: { runId, seq: (await tx.agentStep.count({ where: { runId } })) + 1, tool: "decline", actor: "buyer", input: {}, output: {} } });
    return true;
  });
  if (!declined) return { ok: false, formError: "agentAlreadyApproved" };
  revalidatePath("/", "layout");
  return { ok: true };
}

/** Continues a run that stopped partway. Finished steps are kept; runAgent's lock prevents two at once. */
export async function resumeAgentRun(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireBuyer();
  const buyerId = user.buyerProfile.id;
  const run = await db.agentRun.findFirst({ where: { id: String(formData.get("runId") ?? ""), buyerId } });
  if (!run) return { ok: false, formError: "notFound" };
  if (isInterrupted(run)) {
    await db.agentRun.updateMany({ where: { id: run.id, status: "FAILED" }, data: { status: "RUNNING" } });
    after(() => runAgent(run.id, buyerId));
  }
  revalidatePath("/", "layout");
  return { ok: true };
}
