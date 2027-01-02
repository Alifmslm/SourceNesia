import assert from "node:assert/strict";
import { test } from "node:test";
import { nextOfflineCall } from "../../src/lib/agent/offline-planner";
import { applyStep, ineligibleReason, initialState, type Candidate } from "../../src/lib/agent/state";
import { extractOffline } from "../../src/lib/ai/offline";

const ctx = { buyerCountry: "US", locale: "en", today: new Date("2026-01-15T00:00:00Z") };
const candidate = (n: number, product: string | null = "Coconut sugar"): Candidate => ({ ref: `S${n}`, supplierId: `id${n}`, name: `Supplier ${n}`, province: "Bali", product, exportsToDestination: false, saved: false });

test("the plan only contains checks the request needs", () => {
  const tools = (text: string) => (nextOfflineCall(initialState(extractOffline(text, ctx)), 5).args.steps as { tool: string }[]).map((s) => s.tool);
  assert.ok(tools("5 tons coconut sugar to Japan, organic certified").includes("check_supplier_certifications"));
  assert.ok(!tools("5 tons coconut sugar to Japan").includes("check_supplier_certifications"));
});

test("a supplier needs every check to pass before it can be recommended", () => {
  let s = initialState(extractOffline("5 tons coconut sugar to Japan, organic certified", ctx));
  s = applyStep(s, { tool: "search_suppliers", output: { terms: ["coconut sugar"], newCandidates: 3, candidates: [candidate(1), candidate(2), candidate(3, null)] } });
  assert.match(ineligibleReason(s, candidate(1))!, /capacity not checked/);
  const check = (ref: string, status: "enough" | "too_low") => ({ ref, name: ref, status, monthly: null, monthsNeeded: null, monthsAvailable: 1 });
  s = applyStep(s, { tool: "check_supplier_capacity", output: { suppliers: [check("S1", "enough"), check("S2", "too_low"), check("S3", "enough")] } });
  assert.match(ineligibleReason(s, candidate(1))!, /certifications not checked/);
  s = applyStep(s, { tool: "check_supplier_certifications", output: { required: ["organic"], suppliers: ["S1", "S2", "S3"].map((ref) => ({ ref, name: ref, certifications: [], allFound: true })) } });
  assert.equal(ineligibleReason(s, candidate(1)), null);
  assert.match(ineligibleReason(s, candidate(2))!, /too low/);
  assert.match(ineligibleReason(s, candidate(3, null))!, /no matching product/);
});

test("finding the same supplier twice does not duplicate it", () => {
  const found = { tool: "search_suppliers" as const, output: { terms: ["sugar"], newCandidates: 1, candidates: [candidate(1)] } };
  const s = applyStep(applyStep(initialState(extractOffline("sugar", ctx)), found), found);
  assert.equal(s.candidates.length, 1);
  assert.equal(s.searches, 2);
});

test("loose words are searched only when the exact product is not found", () => {
  const brief = extractOffline("I need 5 tons of organic coconut sugar shipped to Japan", ctx);
  assert.equal(brief.productName, "Organic coconut sugar");
  let s = applyStep(initialState(brief), { tool: "set_plan", output: { steps: [{ tool: "search_suppliers", goal: "" }] } });
  assert.deepEqual(nextOfflineCall(s, 5).args.terms, ["coconut sugar"]);
  const found = (product: string | null) => ({ tool: "search_suppliers" as const, output: { terms: ["coconut sugar"], newCandidates: 1, candidates: [candidate(1, product)] } });
  assert.equal(nextOfflineCall(applyStep(s, found("Coconut sugar")), 5).name, "check_supplier_capacity");
  s = applyStep(s, found(null));
  assert.equal(nextOfflineCall(s, 5).name, "search_suppliers");
  assert.equal(applyStep(s, found("Coconut nectar")).candidates[0].product, "Coconut nectar");
});
