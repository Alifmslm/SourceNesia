import { ineligibleReason, requiredChecks, type AgentState, type ToolName } from "./state";

export type PlannedCall = { name: ToolName; args: Record<string, unknown>; note: string | null };

/*
 * Chooses the next tool with fixed rules. It runs when no AI model is connected
 * and takes over when a model stops answering, so every run can finish. The UI
 * labels these steps as rule-based.
 */
export function nextOfflineCall(state: AgentState, maxSelected: number): PlannedCall {
  const need = requiredChecks(state.brief);
  const call = (name: ToolName, args: Record<string, unknown> = {}): PlannedCall => ({ name, args, note: null });

  if (!state.plan.length) {
    const steps: ToolName[] = [
      "search_suppliers",
      ...(need.capacity ? (["check_supplier_capacity"] as const) : []),
      ...(need.certifications ? (["check_supplier_certifications"] as const) : []),
      "create_rfq_draft",
      "request_human_approval",
    ];
    return call("set_plan", { steps: steps.map((tool) => ({ tool, goal: "" })) });
  }
  if (state.drafted) return call("request_human_approval");
  // "coconut sugar" first; the loose words "coconut" and "sugar" only when that finds no product.
  const all = state.brief.searchTerms.length ? state.brief.searchTerms.slice(0, 6) : [state.brief.productName];
  const phrases = all.filter((t) => t.includes(" "));
  if (!state.searches) return call("search_suppliers", { terms: phrases.length ? phrases : all, include_same_category: true });
  const untried = all.filter((t) => !state.terms.includes(t.toLowerCase()));
  if (state.searches === 1 && untried.length && !state.candidates.some((c) => c.product)) return call("search_suppliers", { terms: untried, include_same_category: true });
  const unchecked = (done: Record<string, unknown>) => state.candidates.filter((c) => !(c.ref in done)).map((c) => c.ref);
  const capacity = need.capacity ? unchecked(state.capacity) : [];
  if (capacity.length) return call("check_supplier_capacity", { suppliers: capacity });
  const certifications = need.certifications ? unchecked(state.certifications) : [];
  if (certifications.length) return call("check_supplier_certifications", { suppliers: certifications });
  const suppliers = state.candidates.filter((c) => !ineligibleReason(state, c)).map((c) => c.ref);
  return call("create_rfq_draft", { suppliers: suppliers.slice(0, maxSelected) });
}
