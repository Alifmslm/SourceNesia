import "server-only";
import { isProhibited } from "@/lib/ai/guard";
import { db } from "@/lib/db";
import { createNotifications } from "@/lib/services/notifications";
import type { RfqInput } from "@/lib/validations/rfq";

export type RfqWriteResult = { ok: true; id: string; submitted: boolean } | { ok: false; formError: string; errors?: Record<string, string[]> };

class AgentRunTakenError extends Error {}

/**
 * The one place an RFQ is written, shared by the manual form and the Sourcing
 * Agent's approval. Ownership is checked here, invitees are always re-read from
 * the database (only published suppliers), and an agent run can be linked once:
 * the link is claimed inside the transaction, so simultaneous approvals of the
 * same proposal leave exactly one RFQ. Submitting an agent RFQ also has to
 * turn the run's PENDING approval into APPROVED, in the same transaction.
 */
export async function writeRfq({ buyerId, rfqId, input, agentRunId }: { buyerId: string; rfqId: string | null; input: RfqInput; agentRunId?: string | null }): Promise<RfqWriteResult> {
  if (rfqId) {
    const draft = await db.rfq.findFirst({ where: { id: rfqId, buyerId, status: "DRAFT" }, select: { id: true } });
    if (!draft) return { ok: false, formError: "notFound" };
  }
  const run = agentRunId ? await db.agentRun.findFirst({ where: { id: agentRunId, buyerId, approvedRfqId: null, status: "WAITING_APPROVAL" }, select: { id: true } }) : null;
  if (agentRunId && !run) return { ok: false, formError: "agentAlreadyApproved" };
  if (isProhibited(`${input.title}\n${input.productName}`)) return { ok: false, formError: "prohibitedItem" };

  const { category, supplierIds, intent, visibility, ...data } = input;
  const submit = intent === "submit";
  const cat = await db.category.findUniqueOrThrow({ where: { slug: category }, select: { id: true } });

  // Who receives the RFQ — only published suppliers, whatever ids were posted.
  const invitees =
    visibility === "INVITED"
      ? await db.supplierProfile.findMany({ where: { id: { in: supplierIds }, status: "PUBLISHED" }, select: { id: true } })
      : submit
        ? await db.supplierProfile.findMany({ where: { status: "PUBLISHED", categories: { some: { id: cat.id } } }, select: { id: true } })
        : [];
  if (submit && visibility === "INVITED" && invitees.length === 0) return { ok: false, errors: { supplierIds: ["pickSupplier"] }, formError: "fixErrors" };
  if (submit && invitees.length === 0) return { ok: false, formError: "noSuppliersInCategory" };

  const fields = {
    ...data,
    categoryId: cat.id,
    visibility,
    ...(run ? { origin: "AGENT" as const } : {}),
    ...(submit ? { status: "OPEN" as const, submittedAt: new Date() } : {}),
  };

  const write = db.$transaction(async (tx) => {
    const rfq = rfqId
      ? await tx.rfq.update({ where: { id: rfqId }, data: fields, select: { id: true } })
      : await tx.rfq.create({ data: { ...fields, buyerId }, select: { id: true } });
    // While a draft, the invite list is replaced wholesale; drafts are never visible to suppliers.
    await tx.rfqInvite.deleteMany({ where: { rfqId: rfq.id } });
    if (invitees.length) await tx.rfqInvite.createMany({ data: invitees.map((s) => ({ rfqId: rfq.id, supplierId: s.id })), skipDuplicates: true });
    if (run) {
      // Waits for a competing transaction, then sees its link and matches nothing.
      const { count } = await tx.agentRun.updateMany({ where: { id: run.id, approvedRfqId: null }, data: { approvedRfqId: rfq.id } });
      if (count !== 1) throw new AgentRunTakenError();
    }
    if (submit) {
      // Also covers a proposal that was first saved as a draft RFQ and is sent now.
      const linked = await tx.agentRun.findFirst({ where: { approvedRfqId: rfq.id, buyerId }, select: { id: true } });
      if (linked) {
        const { count } = await tx.agentApproval.updateMany({ where: { runId: linked.id, action: "send_rfq", status: "PENDING" }, data: { status: "APPROVED", decidedAt: new Date() } });
        if (count !== 1) throw new AgentRunTakenError();
        await tx.agentRun.update({ where: { id: linked.id }, data: { status: "COMPLETED" } });
        const seq = (await tx.agentStep.count({ where: { runId: linked.id } })) + 1;
        await tx.agentStep.create({ data: { runId: linked.id, seq, tool: "send_rfq", actor: "buyer", input: { rfqId: rfq.id }, output: { suppliers: invitees.length } } });
      }
    }
    return rfq.id;
  });
  const id = await write.catch((e: unknown) => {
    if (e instanceof AgentRunTakenError) return null;
    throw e;
  });
  if (id === null) return { ok: false, formError: "agentAlreadyApproved" };

  // Submitted RFQs notify every invited supplier (new invites only — re-read
  // so a resubmitted draft that changed its invite list still matches reality).
  if (submit && invitees.length) {
    const [buyer, suppliers] = await Promise.all([
      db.buyerProfile.findUnique({ where: { id: buyerId }, select: { companyName: true } }),
      db.supplierProfile.findMany({
        where: { id: { in: invitees.map((s) => s.id) }, rfqInvites: { some: { rfqId: id } } },
        select: { user: { select: { id: true } } },
      }),
    ]);
    await createNotifications({
      recipientIds: suppliers.map((s) => s.user.id),
      kind: "invite_received",
      actorName: buyer?.companyName ?? "",
      title: input.title,
      href: `/supplier/rfqs/${id}`,
    });
  }
  return { ok: true, id, submitted: submit };
}
