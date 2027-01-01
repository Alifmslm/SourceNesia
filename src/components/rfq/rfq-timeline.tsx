import { BadgeCheck, FileText, Inbox, ListChecks, Send } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils/cn";

const STEPS = ["DRAFT", "OPEN", "RESPONSES_RECEIVED", "UNDER_REVIEW", "ACCEPTED"] as const;
const STEP_ICONS = [FileText, Send, Inbox, ListChecks, BadgeCheck] as const;

/** RFQ completion summary and connected milestones with short stage descriptions. */
export function RfqTimeline({ status }: { status: string }) {
  const t = useTranslations("RfqTimeline");
  const closed = status === "CLOSED";
  const reached = closed ? 1 : Math.max(0, STEPS.indexOf(status as (typeof STEPS)[number]));
  const complete = status === "ACCEPTED" ? STEPS.length : reached;
  const percentage = Math.round((complete / STEPS.length) * 100);
  const trackProgress = (reached / (STEPS.length - 1)) * 100;
  // Offset the edge-to-edge track so its colored section ends at the current icon's center.
  const progressWidth = status === "ACCEPTED" ? "100%" : `calc(${trackProgress}% + ${88 - reached * 44}px)`;
  const currentLabel = closed ? t("CLOSED") : t(STEPS[reached]);

  return (
    <section aria-label={t("label")}>
      <div className="mb-6 flex items-end justify-between gap-4 border-b border-line pb-5">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">{t("label")}</p>
          <h2 className="mt-2 text-2xl font-semibold tracking-tight">{currentLabel}</h2>
          <p className="mt-1 text-sm text-muted">{t("completion", { complete, total: STEPS.length })}</p>
        </div>
        <p className={cn("font-serif text-4xl italic", status === "ACCEPTED" ? "text-success" : closed ? "text-bark-700" : "text-clay-700")}>{percentage}%</p>
      </div>

      <div className="overflow-x-auto pb-1">
        <div className="relative w-full min-w-[880px]">
          <span aria-hidden className="absolute inset-x-0 top-5 block h-0.5 bg-bark-100">
            <span className={cn("block h-full", closed ? "bg-bark-700" : "bg-success")} style={{ width: progressWidth }} />
          </span>
          <ol aria-label={t("label")} className="relative flex justify-between">
            {STEPS.map((step, index) => {
              const Icon = STEP_ICONS[index];
              const done = index < reached || (status === "ACCEPTED" && index === reached);
              const current = index === reached;
              return (
                <li key={step} aria-current={current ? "step" : undefined} className="relative z-10 w-44 shrink-0 text-center">
                  <span
                    className={cn(
                      "mx-auto grid size-10 place-items-center rounded-full",
                      done
                        ? closed
                          ? "bg-bark-700 text-white"
                          : "bg-success text-white"
                        : current
                          ? closed
                            ? "bg-bark-700 text-white"
                            : "border-2 border-dashed border-clay-400 bg-clay-100 text-clay-700"
                          : "bg-bark-50 text-bark-700",
                    )}
                  >
                    <Icon className="size-4" aria-hidden />
                  </span>
                  <p className={cn("mt-3 text-sm font-semibold", done && !closed ? "text-success" : current ? (closed ? "text-bark-800" : "text-clay-700") : "text-bark-700/60")}>
                    {t(step)}
                  </p>
                  <p className="mt-1 whitespace-nowrap text-[11px] leading-snug text-muted">{t(`${step}_DESCRIPTION`)}</p>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </section>
  );
}
