import { BadgeCheck, FileText, Inbox, ListChecks, Send } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils/cn";

const STEPS = ["DRAFT", "OPEN", "RESPONSES_RECEIVED", "UNDER_REVIEW", "ACCEPTED"] as const;
const STEP_ICONS = [FileText, Send, Inbox, ListChecks, BadgeCheck] as const;

/** Completion summary and milestone icons for the RFQ lifecycle. */
export function RfqTimeline({ status }: { status: string }) {
  const t = useTranslations("RfqTimeline");
  const closed = status === "CLOSED";
  const reached = closed ? 1 : Math.max(0, STEPS.indexOf(status as (typeof STEPS)[number]));
  const complete = status === "ACCEPTED" ? STEPS.length : reached;
  const percentage = Math.round((complete / STEPS.length) * 100);
  const currentLabel = closed ? t("CLOSED") : t(STEPS[reached]);

  return (
    <section aria-label={t("label")}>
      <div className="flex items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">{t("label")}</p>
          <h2 className="mt-2 text-2xl font-semibold tracking-tight">{currentLabel}</h2>
          <p className="mt-1 text-sm text-muted">{t("completion", { complete, total: STEPS.length })}</p>
        </div>
        <p className={cn("font-serif text-4xl italic", closed ? "text-muted" : "text-sage-700")}>{percentage}%</p>
      </div>

      <div
        role="progressbar"
        aria-label={t("label")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percentage}
        aria-valuetext={`${percentage}% · ${currentLabel}`}
        className="mt-5 h-2.5 overflow-hidden rounded-full bg-surface-2"
      >
        <div className={cn("h-full rounded-full", closed ? "bg-line-strong" : "bg-sage-400")} style={{ width: `${percentage}%` }} />
      </div>

      <ol className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-5">
        {STEPS.map((step, index) => {
          const Icon = STEP_ICONS[index];
          const done = index < reached || (status === "ACCEPTED" && index === reached);
          const current = index === reached;
          return (
            <li key={step} aria-current={current ? "step" : undefined} className="flex items-center gap-1.5 text-xs">
              <span
                className={cn(
                  "grid size-5 shrink-0 place-items-center rounded-md",
                  done ? "bg-sage-100 text-sage-800" : closed && current ? "bg-surface-2 text-muted" : current ? "bg-sun-100 text-bark-900" : "bg-surface-2 text-subtle",
                )}
              >
                <Icon className="size-3" aria-hidden />
              </span>
              <span className={done || current ? "font-medium text-ink" : "text-subtle"}>{t(step)}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
