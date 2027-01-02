import { Check, CircleAlert, CircleDashed, LoaderCircle } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { Card } from "@/components/ui/card";
import { providerDisplayName } from "@/lib/ai";
import { TOOL_NAMES, type StepResult, type ToolName } from "@/lib/agent/state";
import { getLabel } from "@/lib/i18n/server-labels";
import { cn } from "@/lib/utils/cn";
import { formatNumber } from "@/lib/utils/format";

type Step = { id: string; seq: number; tool: string; actor: string; note: string | null; input: unknown; output: unknown; error: string | null; durationMs: number };

/**
 * What the agent did, step by step: the tool, what came back, and who chose it.
 * Everything shown is a stored tool call. The model's private reasoning is
 * neither requested nor kept.
 */
export async function AgentActivity({ steps, running }: { steps: Step[]; running: boolean }) {
  const [t, cert, unit, locale] = await Promise.all([getTranslations("AgentActivity"), getLabel("Certification"), getLabel("Units"), getLocale()]);
  const isTool = (name: string): name is ToolName => (TOOL_NAMES as readonly string[]).includes(name);
  const toolLabel = (name: string) => (isTool(name) || name === "send_rfq" || name === "decline" ? t(`tool_${name}`) : name);
  const names = (list: { name: string }[]) => list.map((s) => s.name).join(", ");

  const summary = (step: Step): string | null => {
    if (step.tool === "send_rfq") return t("sent", { count: (step.output as { suppliers: number }).suppliers });
    if (step.tool === "decline" || !step.output) return null;
    const r = { tool: step.tool, output: step.output } as StepResult;
    switch (r.tool) {
      case "set_plan":
        return null;
      case "search_suppliers":
        return t("found", { count: r.output.candidates.length, terms: r.output.terms.join(", ") });
      case "get_supplier_details":
        return t("details", { names: names(r.output.suppliers) });
      case "check_supplier_capacity": {
        const low = r.output.suppliers.filter((s) => s.status === "too_low");
        return [
          t("capacityOk", { ok: r.output.suppliers.filter((s) => s.status === "enough").length, total: r.output.suppliers.length }),
          ...low.slice(0, 3).map((s) => t("capacityLow", { name: s.name, amount: formatNumber(s.monthly!.amount, locale), unit: unit(s.monthly!.unit), months: formatNumber(s.monthsNeeded!, locale) })),
        ].join(" ");
      }
      case "check_supplier_certifications":
        return t("certs", { ok: r.output.suppliers.filter((s) => s.allFound).length, total: r.output.suppliers.length, certs: r.output.required.map((c) => cert(c)).join(", ") });
      case "create_rfq_draft":
        return r.output.selected.length ? t("draft", { names: names(r.output.selected) }) : t("draftNone");
      case "request_human_approval":
        return t("waiting");
    }
  };

  const planStep = steps.find((s) => s.tool === "set_plan" && s.output);
  const plan = planStep ? (planStep.output as { steps: { tool: string; goal: string }[] }).steps : [];
  // Each finished call ticks the next open plan item for the same tool.
  const finished = steps.filter((s) => !s.error).map((s) => s.tool);
  const planned = plan.map((p) => {
    const i = finished.indexOf(p.tool);
    if (i >= 0) finished.splice(i, 1);
    return { ...p, done: i >= 0 };
  });

  return (
    <Card className="p-5">
      <h2 className="text-[15px] font-semibold">{t("title")}</h2>

      {planned.length > 0 && (
        <div className="mt-3 border-b border-line pb-4">
          <h3 className="text-xs font-medium text-muted">{t("plan")}</h3>
          <ol className="mt-2 space-y-1.5 text-sm" data-testid="agent-plan">
            {planned.map((p, i) => (
              <li key={i} className={cn("flex items-start gap-2", !p.done && "text-muted")}>
                {p.done ? <Check className="mt-0.5 size-4 shrink-0 text-sage-700" aria-hidden /> : <CircleDashed className="mt-0.5 size-4 shrink-0" aria-hidden />}
                <span className="min-w-0 break-words">
                  {p.goal || toolLabel(p.tool)}
                  <span className="sr-only"> ({p.done ? t("done") : t("open")})</span>
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}

      <ol className="mt-4 space-y-4" aria-live="polite" data-testid="agent-steps">
        {steps.map((s) => {
          const text = summary(s);
          return (
            <li key={s.id} className="flex gap-3 text-sm">
              <span className={cn("mt-0.5 grid size-5 shrink-0 place-items-center rounded-full", s.error ? "bg-warning-soft text-warning" : "bg-sage-50 text-sage-700")}>
                {s.error ? <CircleAlert className="size-3.5" aria-hidden /> : <Check className="size-3.5" aria-hidden />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium">{toolLabel(s.tool)}</p>
                {s.note && <p className="break-words text-muted">{s.note}</p>}
                {text && <p className="break-words">{text}</p>}
                {s.error && <p className="text-muted">{t("error")}</p>}
                <details className="mt-1 text-xs text-muted">
                  <summary className="cursor-pointer select-none hover:text-ink">
                    {s.actor === "buyer" ? t("byYou") : s.actor === "offline" ? t("byRules") : t("byModel", { model: providerDisplayName(s.actor) })} · {t("technical")}
                  </summary>
                  <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-surface-2 p-3 font-mono text-[11px] leading-relaxed">
                    {JSON.stringify({ tool: s.tool, input: s.input, ...(s.error ? { error: s.error } : { output: s.output }), durationMs: s.durationMs }, (k, v) => (k === "supplierId" ? undefined : v), 2)}
                  </pre>
                </details>
              </div>
            </li>
          );
        })}
        {running && (
          <li className="flex items-center gap-3 text-sm text-muted">
            <LoaderCircle className="size-5 shrink-0 animate-spin" aria-hidden /> {t("working")}
          </li>
        )}
      </ol>
    </Card>
  );
}
