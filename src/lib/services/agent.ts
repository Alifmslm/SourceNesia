import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { SourcingBrief } from "@/lib/ai/brief";
import type { RemovedKind } from "@/lib/ai/guard";
import { countryName } from "@/lib/catalog/regions";
import { db } from "@/lib/db";
import { rfqSchema } from "@/lib/validations/rfq";
import type { AgentState, Candidate, CapacityCheck, CertificationCheck, SupplierDetails } from "@/lib/agent/state";
import { certificationEvidence, type EvidenceLevel } from "./evidence";
import { visibleDocumentsWhere } from "./suppliers";

/*
 * Sourcing Agent — facts and storage. The agent (src/lib/agent) decides which of
 * these to ask for and when; the answers always come from here:
 *
 *   findCandidates ──▶ compareCapacity / compareCertifications ──▶ finalMatches ──▶ AgentRun.proposal
 *
 * There is no score. Ranking only orders suppliers; what the buyer sees is the
 * list of reasons and gaps, so every claim can be checked on the profile.
 */

export const MAX_MATCHES = 6;
export const MAX_PRESELECTED = 5;
export const AGENT_RUNS_PER_HOUR = 15;

const GENERIC_TERMS = new Set(["organic", "organik", "natural", "premium", "quality", "grade", "fresh", "pure", "high", "best", "export", "halal", "certified", "specialty", "products", "product"]);

export type MatchReason =
  | { code: "product"; product: string }
  | { code: "category" }
  | { code: "cert"; cert: string; level: EvidenceLevel }
  | { code: "moqFits"; moq: number; unit: string }
  | { code: "capacity"; amount: number; unit: string }
  | { code: "exportsTo"; country: string }
  | { code: "saved" };

export type MatchGap = { code: "certMissing"; cert: string } | { code: "moqAbove"; moq: number; unit: string } | { code: "noProduct" } | { code: "capacityLow"; amount: number; unit: string; months: number } | { code: "capacityUnknown" };

export type SupplierMatch = { supplierId: string; reasons: MatchReason[]; gaps: MatchGap[]; preselected: boolean };

export type AgentProposal = {
  version: 1;
  brief: SourcingBrief;
  matches: SupplierMatch[];
  model: string | null;
  fallbackReason?: "error" | "refusal" | "unparsed";
  fallbackStatus?: number;
  /** The model stopped answering partway, so rule-based steps finished the run. */
  plannerFallback?: boolean;
  /** What the input guard cut out before reading the request. */
  removed?: RemovedKind[];
  /** The buyer answered "flexible" for the delivery date. */
  deliveryFlexible?: boolean;
};

/** Details the buyer must give on the question card before suppliers are shown. */
export function missingAnswers(p: Pick<AgentProposal, "brief" | "deliveryFlexible">) {
  const b = p.brief;
  const missing: ("quantity" | "destination" | "delivery")[] = [];
  if (!b.quantity || !b.unit) missing.push("quantity");
  if (!b.destinationCountry) missing.push("destination");
  if (!b.deliveryDate && !p.deliveryFlexible) missing.push("delivery");
  return missing;
}

const toKg = (n: number, unit: string) => (unit === "ton" ? n * 1000 : unit === "kg" ? n : null);

/** Compare two amounts when the units allow it (same unit, or kg ↔ ton). */
function compare(a: number, aUnit: string, b: number, bUnit: string): number | null {
  if (aUnit === bUnit) return a - b;
  const ak = toKg(a, aUnit);
  const bk = toKg(b, bUnit);
  return ak !== null && bk !== null ? ak - bk : null;
}

const supplierSelect = (buyerId: string) =>
  ({
    id: true,
    companyName: true,
    province: true,
    yearEstablished: true,
    monthlyCapacity: true,
    capacityUnit: true,
    declaredCertifications: true,
    exportMarkets: true,
    categories: { select: { slug: true } },
    products: {
      where: { status: "PUBLISHED" },
      select: { name: true, description: true, moq: true, moqUnit: true, leadTimeDays: true, monthlyCapacity: true, capacityUnit: true },
    },
    documents: { where: visibleDocumentsWhere(), select: { id: true, certification: true, reviewStatus: true, expiryDate: true } },
    savedBy: { where: { buyerId }, select: { id: true } },
  }) satisfies Prisma.SupplierProfileSelect;

type SupplierRow = Prisma.SupplierProfileGetPayload<{ select: ReturnType<typeof supplierSelect> }>;

/** Words that describe quality or certification say nothing about *what* the product is. */
const productTerms = (terms: string[]) => terms.filter((t) => !GENERIC_TERMS.has(t));

/** The product that best matches: a name with any term, or a description with the main one. */
function matchingProduct(s: SupplierRow, searchTerms: string[]) {
  const terms = productTerms(searchTerms);
  // Terms are ordered most specific first, so the first hit is the closest product.
  for (const t of terms) {
    const hit = s.products.find((p) => p.name.toLowerCase().includes(t));
    if (hit) return hit;
  }
  return s.products.find((p) => !!terms[0] && p.description.toLowerCase().includes(terms[0]));
}

const exportsTo = (s: SupplierRow, country: string | null) => !!country && s.exportMarkets.some((m) => m.toLowerCase() === countryName(country, "en").toLowerCase());

function statedCapacity(s: SupplierRow, searchTerms: string[]) {
  const product = matchingProduct(s, searchTerms);
  if (product?.monthlyCapacity && product.capacityUnit) return { amount: product.monthlyCapacity, unit: product.capacityUnit };
  return s.monthlyCapacity && s.capacityUnit ? { amount: s.monthlyCapacity, unit: s.capacityUnit } : null;
}

/** A buyer without a fixed date is assumed to accept deliveries spread over a year. */
const FLEXIBLE_MONTHS = 12;

/** Can the stated monthly output cover the quantity before the delivery date? Unknown when it is not stated or the units differ. */
export function capacityFit(brief: Pick<SourcingBrief, "quantity" | "unit" | "deliveryDate">, monthly: { amount: number; unit: string } | null, now = new Date()) {
  const monthsAvailable = brief.deliveryDate ? Math.max(1, Math.floor((new Date(`${brief.deliveryDate}T23:59:59Z`).getTime() - now.getTime()) / (30 * 86_400_000))) : FLEXIBLE_MONTHS;
  const ratio = monthly && brief.quantity && brief.unit ? (monthly.unit === brief.unit ? brief.quantity / monthly.amount : (toKg(brief.quantity, brief.unit) ?? NaN) / (toKg(monthly.amount, monthly.unit) ?? NaN)) : NaN;
  if (!Number.isFinite(ratio)) return { status: "unknown" as const, monthly, monthsNeeded: null, monthsAvailable };
  const monthsNeeded = Math.ceil(ratio);
  return { status: monthsNeeded > monthsAvailable ? ("too_low" as const) : ("enough" as const), monthly, monthsNeeded, monthsAvailable };
}

/** Each required certification with its evidence, or why it does not count. */
function certificationStatus(s: SupplierRow, required: readonly string[]) {
  const evidence = certificationEvidence(s.declaredCertifications, s.documents);
  return required.map((cert) => {
    const e = evidence.find((x) => x.key === cert);
    return { cert, status: !e ? ("missing" as const) : e.expired ? ("expired" as const) : e.level };
  });
}
const certificationCounts = (status: ReturnType<typeof certificationStatus>[number]["status"]) => status !== "missing" && status !== "expired" && status !== "rejected";

/* ---- Tool back ends. Each answers from published profile data only. ---- */

/** Published suppliers with a matching product, then (optionally) others in the same category. */
export async function findCandidates(brief: SourcingBrief, buyerId: string, includeCategory: boolean): Promise<Omit<Candidate, "ref">[]> {
  const terms = productTerms(brief.searchTerms).slice(0, 6);
  const productWhere: Prisma.ProductWhereInput[] = [
    ...terms.map((t) => ({ name: { contains: t, mode: "insensitive" as const } })),
    ...(terms[0] ? [{ description: { contains: terms[0], mode: "insensitive" as const } }] : []),
  ];
  const where: Prisma.SupplierProfileWhereInput[] = [
    ...(productWhere.length ? [{ products: { some: { status: "PUBLISHED" as const, OR: productWhere } } }] : []),
    ...(includeCategory ? [{ categories: { some: { slug: brief.category } } }] : []),
  ];
  if (!where.length) return [];
  const rows = await db.supplierProfile.findMany({ where: { status: "PUBLISHED", OR: where }, select: supplierSelect(buyerId), orderBy: { companyName: "asc" } });
  const found = rows.map((s) => ({
    supplierId: s.id,
    name: s.companyName.slice(0, 80),
    province: s.province,
    product: matchingProduct(s, terms)?.name.slice(0, 120) ?? null,
    exportsToDestination: exportsTo(s, brief.destinationCountry),
    saved: s.savedBy.length > 0,
  }));
  return [...found.filter((c) => c.product), ...found.filter((c) => !c.product)];
}

async function loadCandidates(candidates: Candidate[], buyerId = "") {
  const rows = await db.supplierProfile.findMany({ where: { id: { in: candidates.map((c) => c.supplierId) }, status: "PUBLISHED" }, select: supplierSelect(buyerId) });
  const byId = new Map(rows.map((r) => [r.id, r]));
  return candidates.flatMap((c) => {
    const row = byId.get(c.supplierId);
    return row ? [{ c, row }] : [];
  });
}

export async function describeSuppliers(candidates: Candidate[]): Promise<SupplierDetails[]> {
  return (await loadCandidates(candidates)).map(({ c, row }) => ({
    ref: c.ref,
    name: c.name,
    yearEstablished: row.yearEstablished,
    exportMarkets: row.exportMarkets.slice(0, 10),
    products: row.products.slice(0, 5).map((p) => ({ name: p.name.slice(0, 120), minimumOrder: p.moq, unit: p.moqUnit, leadTimeDays: p.leadTimeDays })),
    notOnProfile: [...(row.yearEstablished ? [] : ["year established"]), ...(row.monthlyCapacity ? [] : ["monthly capacity"]), ...(row.exportMarkets.length ? [] : ["export markets"]), ...(row.documents.length ? [] : ["documents"])],
  }));
}

export async function compareCapacity(state: AgentState, candidates: Candidate[]): Promise<CapacityCheck[]> {
  const rows = new Map((await loadCandidates(candidates)).map(({ c, row }) => [c.ref, row]));
  // A supplier that unpublished meanwhile still gets an answer, so the run can move on.
  return candidates.map((c) => {
    const row = rows.get(c.ref);
    return { ref: c.ref, name: c.name, ...capacityFit(state.brief, row ? statedCapacity(row, state.terms) : null) };
  });
}

export async function compareCertifications(state: AgentState, candidates: Candidate[]): Promise<CertificationCheck[]> {
  const rows = new Map((await loadCandidates(candidates)).map(({ c, row }) => [c.ref, row]));
  return candidates.map((c) => {
    const row = rows.get(c.ref);
    const certifications = row ? certificationStatus(row, state.brief.requiredCertifications) : state.brief.requiredCertifications.map((cert) => ({ cert, status: "missing" as const }));
    return { ref: c.ref, name: c.name, certifications, allFound: certifications.every((x) => certificationCounts(x.status)) };
  });
}

/** The list the buyer decides on: recommended suppliers first, each with reasons and gaps read fresh from the database. */
export async function finalMatches(state: AgentState, buyerId: string, selected: Candidate[]): Promise<SupplierMatch[]> {
  const { brief } = state;
  const chosen = new Set(selected.map((c) => c.supplierId));
  const ordered = [...selected, ...state.candidates.filter((c) => !chosen.has(c.supplierId))];
  const matches = (await loadCandidates(ordered, buyerId)).map(({ row: s }) => {
    const reasons: MatchReason[] = [];
    const gaps: MatchGap[] = [];
    const product = matchingProduct(s, state.terms);

    if (product) reasons.push({ code: "product", product: product.name });
    else {
      if (s.categories.some((c) => c.slug === brief.category)) reasons.push({ code: "category" });
      gaps.push({ code: "noProduct" });
    }
    for (const { cert, status } of certificationStatus(s, brief.requiredCertifications)) {
      if (certificationCounts(status)) reasons.push({ code: "cert", cert, level: status as EvidenceLevel });
      else gaps.push({ code: "certMissing", cert });
    }
    if (product && brief.quantity && brief.unit) {
      const diff = compare(product.moq, product.moqUnit, brief.quantity, brief.unit);
      if (diff !== null) (diff <= 0 ? reasons : gaps).push({ code: diff <= 0 ? "moqFits" : "moqAbove", moq: product.moq, unit: product.moqUnit } as MatchReason & MatchGap);
    }
    const fit = capacityFit(brief, statedCapacity(s, state.terms));
    if (fit.status === "too_low") gaps.push({ code: "capacityLow", ...fit.monthly!, months: fit.monthsNeeded! });
    else if (fit.monthly) reasons.push({ code: "capacity", ...fit.monthly });
    else gaps.push({ code: "capacityUnknown" });
    if (exportsTo(s, brief.destinationCountry)) reasons.push({ code: "exportsTo", country: brief.destinationCountry! });
    if (s.savedBy.length) reasons.push({ code: "saved" });
    return { supplierId: s.id, reasons, gaps, preselected: chosen.has(s.id) };
  });
  // Recommended first, then suppliers that at least sell the product.
  const rank = (m: SupplierMatch) => (m.preselected ? 0 : m.reasons.some((r) => r.code === "product") ? 1 : 2);
  return matches.sort((a, b) => rank(a) - rank(b)).slice(0, MAX_MATCHES);
}

export function readProposal(json: Prisma.JsonValue): AgentProposal | null {
  const p = json as AgentProposal | null;
  return p && p.version === 1 && p.brief ? p : null;
}

export async function listAgentRuns(buyerId: string, take = 8) {
  const runs = await db.agentRun.findMany({
    where: { buyerId },
    orderBy: { createdAt: "desc" },
    // Rejected attempts are stored for the rate limit but not listed.
    take: take + AGENT_RUNS_PER_HOUR * 2,
    select: { id: true, input: true, provider: true, status: true, proposal: true, approvedRfqId: true, createdAt: true },
  });
  const shown = runs.filter((r) => readProposal(r.proposal)).slice(0, take);
  const rfqIds = shown.flatMap((r) => (r.approvedRfqId ? [r.approvedRfqId] : []));
  const rfqs = rfqIds.length ? await db.rfq.findMany({ where: { id: { in: rfqIds }, buyerId }, select: { id: true, status: true } }) : [];
  const status = new Map(rfqs.map((r) => [r.id, r.status]));
  return shown.map(({ proposal, ...r }) => {
    const p = readProposal(proposal);
    return { ...r, title: p?.brief.title ?? r.input.slice(0, 80), matchCount: p?.matches.length ?? 0, rfqStatus: r.approvedRfqId ? (status.get(r.approvedRfqId) ?? null) : null };
  });
}

/** One run with its proposal and the current state of every matched supplier. */
export async function getAgentRun(buyerId: string, runId: string) {
  const run = await db.agentRun.findFirst({ where: { id: runId, buyerId }, include: { steps: { orderBy: { seq: "asc" } } } });
  if (!run) return null;
  const proposal = readProposal(run.proposal);
  if (!proposal) return null;

  const ids = proposal.matches.map((m) => m.supplierId);
  const [suppliers, rfq] = await Promise.all([
    db.supplierProfile.findMany({
      where: { id: { in: ids }, status: "PUBLISHED" },
      select: { id: true, slug: true, companyName: true, province: true, logoFileId: true, isDemo: true, businessType: true },
    }),
    run.approvedRfqId ? db.rfq.findFirst({ where: { id: run.approvedRfqId, buyerId }, select: { id: true, status: true, title: true } }) : null,
  ]);
  const byId = new Map(suppliers.map((s) => [s.id, s]));
  // A supplier that unpublished since the run simply drops out of the list.
  const matches = proposal.matches.flatMap((m) => {
    const supplier = byId.get(m.supplierId);
    return supplier ? [{ ...m, supplier }] : [];
  });
  return { run, proposal, matches, rfq, interrupted: isInterrupted(run) };
}

/** A run nobody is working on any more: it failed, or its process was stopped mid-way. */
export function isInterrupted(run: { status: string; lockedUntil: Date | null; updatedAt: Date }, now = Date.now()) {
  if (run.status === "FAILED") return true;
  return run.status === "RUNNING" && (run.lockedUntil ? run.lockedUntil.getTime() : run.updatedAt.getTime() + 30_000) < now;
}

export async function agentRunsLastHour(buyerId: string) {
  return db.agentRun.count({ where: { buyerId, createdAt: { gte: new Date(Date.now() - 3600_000) } } });
}

/** Brief → the string values the RFQ form and rfqSchema expect. Missing fields stay empty for the buyer to fill. */
export function briefToRfqValues(brief: SourcingBrief, buyerCountry: string, supplierIds: string[]) {
  return {
    category: brief.category,
    title: brief.title,
    productName: brief.productName,
    specifications: brief.specifications,
    quantity: brief.quantity ? String(brief.quantity) : "",
    unit: brief.unit ?? "kg",
    destinationCountry: brief.destinationCountry ?? buyerCountry,
    deliveryDate: brief.deliveryDate ?? "",
    packaging: brief.packaging ?? "",
    requiredCertifications: brief.requiredCertifications as string[],
    notes: brief.notes ?? "",
    visibility: "INVITED" as const,
    supplierIds,
  };
}

/** A brief can be sent as is only when every required RFQ field came from the buyer (destination included). */
export function briefIsComplete(brief: SourcingBrief, buyerCountry: string) {
  return !!brief.destinationCountry && rfqSchema.safeParse({ ...briefToRfqValues(brief, buyerCountry, ["x"]), intent: "submit" }).success;
}
