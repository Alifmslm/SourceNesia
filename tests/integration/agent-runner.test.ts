import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import type { SourcingBrief } from "../../src/lib/ai/brief";
import { getE2eDatabaseUrl } from "../e2e/support/env";

/*
 * Runs the real agent loop against the seeded test database. Only the AI model is
 * replaced: fetch is stubbed with replies a provider could send, including wrong
 * and hostile ones. Needs `pnpm test:e2e:prepare` first.
 */
process.env.DATABASE_URL = getE2eDatabaseUrl();
for (const k of ["AI_PROVIDER", "AI_MODEL", "ANTHROPIC_API_KEY", "XAI_API_KEY", "GROK_API_KEY"]) delete process.env[k];
process.env.GEMINI_API_KEY = "test-key";

type Modules = {
  db: (typeof import("../../src/lib/db"))["db"];
  runner: typeof import("../../src/lib/agent/runner");
  agent: typeof import("../../src/lib/services/agent");
  rfq: typeof import("../../src/lib/services/rfq-write");
  tools: typeof import("../../src/lib/agent/tools");
  state: typeof import("../../src/lib/agent/state");
  ai: typeof import("../../src/lib/ai");
};
let m: Modules;
let buyerId: string;
let otherBuyerId: string;
const created: string[] = [];
const realFetch = globalThis.fetch;
const realError = console.error;

before(async () => {
  m = {
    db: (await import("../../src/lib/db")).db,
    runner: await import("../../src/lib/agent/runner"),
    agent: await import("../../src/lib/services/agent"),
    rfq: await import("../../src/lib/services/rfq-write"),
    tools: await import("../../src/lib/agent/tools"),
    state: await import("../../src/lib/agent/state"),
    ai: await import("../../src/lib/ai"),
  };
  const buyers = await m.db.buyerProfile.findMany({ take: 2, orderBy: { id: "asc" }, select: { id: true } });
  [buyerId, otherBuyerId] = buyers.map((b) => b.id);
});
afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});
after(async () => {
  const runs = await m.db.agentRun.findMany({ where: { id: { in: created } }, select: { approvedRfqId: true } });
  await m.db.rfq.deleteMany({ where: { id: { in: runs.flatMap((r) => r.approvedRfqId ?? []) } } });
  await m.db.agentRun.deleteMany({ where: { id: { in: created } } });
  await m.db.$disconnect();
});

const date = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const brief = (patch: Partial<SourcingBrief> = {}): SourcingBrief => ({
  intent: "sourcing", ignoredText: null, extraProducts: [], title: "Runner test", productName: "Coconut sugar", category: "coconut-natural" as SourcingBrief["category"],
  specifications: "Organic coconut sugar", quantity: 5, unit: "ton", destinationCountry: "JP", deliveryDate: date(150), packaging: null, requiredCertifications: [], notes: null,
  searchTerms: ["coconut sugar"], openQuestions: [], ...patch,
});
async function newRun(provider: string, patch: Partial<SourcingBrief> = {}) {
  const run = await m.db.agentRun.create({ data: { buyerId, input: "test", provider, status: "RUNNING", proposal: { version: 1, brief: brief(patch), matches: [], model: null } } });
  created.push(run.id);
  return run.id;
}
const load = (id: string) => m.db.agentRun.findUniqueOrThrow({ where: { id }, include: { steps: { orderBy: { seq: "asc" } }, approval: true } });

type Call = { name: string; args: unknown } | "http500" | "text";
/** Gemini that answers with the given calls in order, then repeats the last one. */
function gemini(calls: Call[], seen: string[] = []) {
  let i = 0;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    seen.push(String(init.body));
    const c = calls[Math.min(i++, calls.length - 1)];
    if (c === "http500") return new Response("down", { status: 500 });
    const parts = c === "text" ? [{ text: "I will send it now." }] : [{ functionCall: c }];
    return Response.json({ candidates: [{ content: { parts }, finishReason: "STOP" }] });
  }) as typeof fetch;
  return seen;
}
const PLAN = { name: "set_plan", args: { note: "First a plan.", steps: [{ tool: "search_suppliers", goal: "Find coconut sugar makers" }, { tool: "create_rfq_draft", goal: "Prepare the RFQ" }] } };
const SEARCH = { name: "search_suppliers", args: { note: "Look for the product.", terms: ["coconut sugar"], include_same_category: false } };
const CAPACITY = { name: "check_supplier_capacity", args: { note: "Check volume.", suppliers: ["S1"] } };
const DRAFT = { name: "create_rfq_draft", args: { note: "S1 fits.", suppliers: ["S1"] } };
const APPROVAL = { name: "request_human_approval", args: { note: "Your decision." } };

test("the model chooses the steps, and its run waits for the buyer", async () => {
  const seen = gemini([PLAN, SEARCH, CAPACITY, DRAFT, APPROVAL]);
  const id = await newRun("gemini");
  await m.runner.runAgent(id, buyerId);
  const run = await load(id);
  assert.deepEqual(run.steps.map((s) => [s.tool, s.actor, s.error]), [PLAN, SEARCH, CAPACITY, DRAFT, APPROVAL].map((c) => [c.name, "gemini", null]));
  assert.equal(run.steps[1].note, "Look for the product.");
  assert.equal(run.status, "WAITING_APPROVAL");
  assert.equal(run.approval?.status, "PENDING");
  assert.equal(run.approvedRfqId, null);
  const proposal = m.agent.readProposal(run.proposal)!;
  assert.equal(proposal.matches.filter((x) => x.preselected).length, 1);

  // Later turns carry earlier results, but never database ids. Forced function calling stays on.
  const last = JSON.parse(seen[4]);
  const text: string = last.contents[0].parts[0].text;
  assert.match(text, /check_supplier_capacity/);
  for (const match of proposal.matches) assert.ok(!text.includes(match.supplierId));
  assert.equal(last.toolConfig.functionCallingConfig.mode, "ANY");
  // Only tools that make sense now are offered.
  assert.deepEqual(JSON.parse(seen[0]).tools[0].functionDeclarations.map((t: { name: string }) => t.name), ["set_plan"]);
  assert.deepEqual(last.tools[0].functionDeclarations.map((t: { name: string }) => t.name), ["request_human_approval"]);
});

test("forbidden tools, invented suppliers and bad arguments are refused, and rules finish the run", async () => {
  gemini([PLAN, { name: "send_rfq", args: { suppliers: ["S1"] } }, { name: "create_rfq_draft", args: { suppliers: ["S9"] } }, { name: "search_suppliers", args: { terms: "DROP TABLE" } }]);
  const id = await newRun("gemini");
  await m.runner.runAgent(id, buyerId);
  const run = await load(id);
  const errors = run.steps.filter((s) => s.error);
  assert.equal(errors.length, m.runner.MAX_FAILURES);
  assert.match(errors[0].error!, /not available/);
  assert.equal(run.status, "WAITING_APPROVAL");
  assert.equal(run.approvedRfqId, null);
  assert.equal(m.agent.readProposal(run.proposal)!.plannerFallback, true);
  assert.ok(run.steps.filter((s) => s.seq > errors.at(-1)!.seq).every((s) => s.actor === "offline" && !s.error));
});

test("an unchecked or invented supplier cannot be picked, and the model can correct itself", async () => {
  gemini([PLAN, SEARCH, DRAFT, { name: "create_rfq_draft", args: { suppliers: ["S77"] } }, CAPACITY, DRAFT, APPROVAL]);
  const id = await newRun("gemini");
  await m.runner.runAgent(id, buyerId);
  const run = await load(id);
  assert.match(run.steps[2].error!, /capacity not checked yet/);
  assert.match(run.steps[3].error!, /Unknown supplier ref/);
  assert.equal(run.status, "WAITING_APPROVAL");
  assert.ok(!m.agent.readProposal(run.proposal)!.plannerFallback);
});

test("a model that goes down or only talks is replaced partway, and finished steps are kept", async () => {
  console.error = () => {};
  for (const broken of ["http500", "text"] as const) {
    gemini([PLAN, SEARCH, broken]);
    const id = await newRun("gemini");
    await m.runner.runAgent(id, buyerId);
    const run = await load(id);
    assert.deepEqual(run.steps.slice(0, 3).map((s) => [s.tool, s.actor]), [["set_plan", "gemini"], ["search_suppliers", "gemini"], ["check_supplier_capacity", "offline"]]);
    assert.equal(run.status, "WAITING_APPROVAL");
  }
});

test("a model that never finishes hits the step limit", async () => {
  gemini([PLAN, SEARCH, CAPACITY]);
  const id = await newRun("gemini");
  await m.runner.runAgent(id, buyerId);
  const run = await load(id);
  assert.equal(run.steps.filter((s) => s.actor === "gemini").length, m.runner.MAX_MODEL_STEPS);
  assert.equal(run.status, "WAITING_APPROVAL");
});

test("rule-based runs work without any model, and impossible volumes are not recommended", async () => {
  globalThis.fetch = (() => assert.fail("no model call expected")) as typeof fetch;
  const ok = await newRun("offline", { requiredCertifications: ["organic"] as SourcingBrief["requiredCertifications"] });
  await m.runner.runAgent(ok, buyerId);
  const run = await load(ok);
  assert.deepEqual(run.steps.map((s) => s.tool), ["set_plan", "search_suppliers", "check_supplier_capacity", "check_supplier_certifications", "create_rfq_draft", "request_human_approval"]);
  const recommended = m.agent.readProposal(run.proposal)!.matches.filter((x) => x.preselected);
  assert.ok(recommended.length > 0);
  for (const x of recommended) assert.ok(x.reasons.some((r) => r.code === "product" && /coconut sugar/i.test(r.product)));

  const huge = await newRun("offline", { quantity: 900_000 });
  await m.runner.runAgent(huge, buyerId);
  const matches = m.agent.readProposal((await load(huge)).proposal)!.matches;
  assert.ok(matches.length > 0);
  assert.ok(matches.every((x) => !x.preselected || x.gaps.some((g) => g.code === "capacityUnknown")));
  assert.ok(matches.some((x) => x.gaps.some((g) => g.code === "capacityLow")));
});

test("no match still ends at the buyer, with nothing recommended", async () => {
  const id = await newRun("offline", { productName: "Zeppelin hull", searchTerms: ["zeppelin hull"], category: "other-products" as SourcingBrief["category"] });
  await m.runner.runAgent(id, buyerId);
  const run = await load(id);
  assert.equal(run.status, "WAITING_APPROVAL");
  assert.ok(m.agent.readProposal(run.proposal)!.matches.every((x) => !x.preselected));
});

test("two processes cannot execute the same run, and an interrupted run continues", async () => {
  const id = await newRun("offline");
  await Promise.all([m.runner.runAgent(id, buyerId), m.runner.runAgent(id, buyerId), m.runner.runAgent(id, buyerId)]);
  const run = await load(id);
  assert.equal(run.steps.length, new Set(run.steps.map((s) => s.tool)).size);

  // Put the run back to how a stopped process would leave it: two steps done, lock expired.
  await m.db.agentApproval.delete({ where: { runId: id } });
  await m.db.agentStep.deleteMany({ where: { runId: id, seq: { gt: 2 } } });
  await m.db.agentRun.update({ where: { id }, data: { status: "RUNNING", lockedUntil: new Date(Date.now() - 1000) } });
  assert.equal(m.agent.isInterrupted(await load(id)), true);
  const kept = (await load(id)).steps.map((s) => s.id);
  await m.runner.runAgent(id, buyerId);
  const resumed = await load(id);
  assert.equal(resumed.status, "WAITING_APPROVAL");
  assert.deepEqual(resumed.steps.slice(0, 2).map((s) => s.id), kept);
});

test("another buyer cannot run it, and nobody can send it before approval was requested", async () => {
  const id = await newRun("offline");
  await m.runner.runAgent(id, otherBuyerId);
  assert.equal((await load(id)).steps.length, 0);

  const supplier = await m.db.supplierProfile.findFirstOrThrow({ where: { status: "PUBLISHED" }, select: { id: true } });
  const { rfqSchema } = await import("../../src/lib/validations/rfq");
  const input = rfqSchema.parse({ ...m.agent.briefToRfqValues(brief(), "JP", [supplier.id]), intent: "submit" });
  const send = (who = buyerId) => m.rfq.writeRfq({ buyerId: who, rfqId: null, input, agentRunId: id });
  assert.equal((await send()).ok, false);

  await m.runner.runAgent(id, buyerId);
  assert.equal((await send(otherBuyerId)).ok, false);

  // Even with the run in the right status, sending needs a PENDING approval row.
  await m.db.agentApproval.update({ where: { runId: id }, data: { status: "DECLINED" } });
  const before = await m.db.rfq.count({ where: { buyerId } });
  assert.equal((await send()).ok, false);
  assert.equal(await m.db.rfq.count({ where: { buyerId } }), before);

  await m.db.agentApproval.update({ where: { runId: id }, data: { status: "PENDING" } });
  const results = await Promise.all([send(), send(), send()]);
  assert.equal(results.filter((r) => r.ok).length, 1);
  const sent = await load(id);
  assert.equal(sent.status, "COMPLETED");
  assert.equal(sent.approval?.status, "APPROVED");
  assert.equal(sent.steps.at(-1)?.tool, "send_rfq");
  assert.equal(sent.steps.at(-1)?.actor, "buyer");
});

test("no tool can send, and every provider adapter reads a tool call", async () => {
  assert.ok(Object.keys(m.tools.TOOLS).every((n) => !n.includes("send")));
  const request = { system: "s", user: "u", tools: m.tools.toolSpecs(m.state.initialState(brief())) };

  process.env.XAI_API_KEY = "test-key";
  let body: Record<string, unknown> = {};
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    body = JSON.parse(String(init.body));
    return Response.json({ choices: [{ message: { tool_calls: [{ function: { name: "set_plan", arguments: '{"steps":[]}' } }] } }] });
  }) as typeof fetch;
  assert.deepEqual(await m.ai.providerForRun("grok")!.nextToolCall(request), { ok: true, name: "set_plan", args: { steps: [] } });
  assert.equal(body.tool_choice, "required");

  process.env.ANTHROPIC_API_KEY = "test-key";
  // The SDK client keeps the fetch it was created with, so one stub serves both replies.
  let stop_reason = "tool_use";
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    body = JSON.parse(String(init.body));
    const content = [{ type: "tool_use", id: "t1", name: "set_plan", input: { steps: [] } }];
    return Response.json({ id: "msg_1", type: "message", role: "assistant", model: "x", content, stop_reason, usage: { input_tokens: 1, output_tokens: 1 } });
  }) as typeof fetch;
  const provider = m.ai.providerForRun("claude")!;
  assert.deepEqual(await provider.nextToolCall(request), { ok: true, name: "set_plan", args: { steps: [] } });
  // Forced tool choice is rejected by current Claude models.
  assert.deepEqual(body.tool_choice, { type: "auto", disable_parallel_tool_use: true });
  // A call in a response that stopped for another reason must not run.
  stop_reason = "max_tokens";
  assert.deepEqual(await provider.nextToolCall(request), { ok: false, reason: "unparsed" });
});
