import type { SourcingBrief } from "@/lib/ai/brief";
import type { EvidenceLevel } from "@/lib/services/evidence";

/*
 * What a run knows so far. Never stored on its own: it is rebuilt by replaying
 * the successful AgentStep rows, so a run interrupted at any point can continue.
 */

export const TOOL_NAMES = ["set_plan", "search_suppliers", "get_supplier_details", "check_supplier_capacity", "check_supplier_certifications", "create_rfq_draft", "request_human_approval"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export type Candidate = { ref: string; supplierId: string; name: string; province: string; product: string | null; exportsToDestination: boolean; saved: boolean };
export type CapacityCheck = { ref: string; name: string; status: "enough" | "too_low" | "unknown"; monthly: { amount: number; unit: string } | null; monthsNeeded: number | null; monthsAvailable: number };
export type CertificationCheck = { ref: string; name: string; certifications: { cert: string; status: EvidenceLevel | "missing" | "expired" }[]; allFound: boolean };
export type SupplierDetails = {
  ref: string;
  name: string;
  yearEstablished: number | null;
  exportMarkets: string[];
  products: { name: string; minimumOrder: number; unit: string; leadTimeDays: number | null }[];
  notOnProfile: string[];
};

export type ToolOutputs = {
  set_plan: { steps: { tool: ToolName; goal: string }[] };
  search_suppliers: { terms: string[]; newCandidates: number; candidates: Candidate[] };
  get_supplier_details: { suppliers: SupplierDetails[] };
  check_supplier_capacity: { suppliers: CapacityCheck[] };
  check_supplier_certifications: { required: string[]; suppliers: CertificationCheck[] };
  create_rfq_draft: { title: string; selected: { ref: string; name: string }[]; considered: number };
  request_human_approval: { action: "send_rfq"; status: "waiting" };
};

export type StepResult = { [T in ToolName]: { tool: T; output: ToolOutputs[T] } }[ToolName];

export type AgentState = {
  brief: SourcingBrief;
  deliveryFlexible: boolean;
  plan: ToolOutputs["set_plan"]["steps"];
  terms: string[];
  searches: number;
  candidates: Candidate[];
  capacity: Record<string, CapacityCheck["status"]>;
  certifications: Record<string, boolean>;
  drafted: boolean;
  approvalRequested: boolean;
};

export function initialState(brief: SourcingBrief, deliveryFlexible = false): AgentState {
  return { brief, deliveryFlexible, plan: [], terms: [], searches: 0, candidates: [], capacity: {}, certifications: {}, drafted: false, approvalRequested: false };
}

export function applyStep(state: AgentState, step: StepResult): AgentState {
  switch (step.tool) {
    case "set_plan":
      return { ...state, plan: step.output.steps };
    case "search_suppliers": {
      const known = new Set(state.candidates.map((c) => c.supplierId));
      const found = new Map(step.output.candidates.map((c) => [c.supplierId, c]));
      return {
        ...state,
        searches: state.searches + 1,
        terms: [...new Set([...state.terms, ...step.output.terms])],
        // A later search may find the product of a supplier first listed for its category only.
        candidates: [...state.candidates.map((c) => ({ ...c, product: c.product ?? found.get(c.supplierId)?.product ?? null })), ...step.output.candidates.filter((c) => !known.has(c.supplierId))],
      };
    }
    case "get_supplier_details":
      return state;
    case "check_supplier_capacity":
      return { ...state, capacity: { ...state.capacity, ...Object.fromEntries(step.output.suppliers.map((s) => [s.ref, s.status])) } };
    case "check_supplier_certifications":
      return { ...state, certifications: { ...state.certifications, ...Object.fromEntries(step.output.suppliers.map((s) => [s.ref, s.allFound])) } };
    case "create_rfq_draft":
      return { ...state, drafted: true };
    case "request_human_approval":
      return { ...state, approvalRequested: true };
  }
}

/** Checks a supplier must have been through before it can be picked for the draft. */
export function requiredChecks(brief: SourcingBrief) {
  return { capacity: !!brief.quantity && !!brief.unit, certifications: brief.requiredCertifications.length > 0 };
}

/** Why a candidate cannot be picked, or null when it can. The server applies this whatever the model chose. */
export function ineligibleReason(state: AgentState, c: Candidate): string | null {
  const need = requiredChecks(state.brief);
  if (!c.product) return "no matching product";
  if (need.capacity && !(c.ref in state.capacity)) return "capacity not checked yet";
  if (need.certifications && !(c.ref in state.certifications)) return "certifications not checked yet";
  if (state.capacity[c.ref] === "too_low") return "capacity too low for the quantity and delivery date";
  if (need.certifications && !state.certifications[c.ref]) return "a required certification is missing or expired";
  return null;
}
