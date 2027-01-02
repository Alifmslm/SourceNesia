"use client";

import { Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef } from "react";
import { startAgentRun } from "@/actions/agent";
import { useErrorText } from "@/components/forms/use-error-text";
import { Button } from "@/components/ui/button";
import { invalidProps, useFormSubmit } from "@/components/workspace/use-form-submit";
import { MAX_AGENT_INPUT } from "@/lib/ai/brief";

const REJECTIONS = ["reject_gibberish", "reject_unclear", "reject_off_topic", "reject_prohibited"] as const;

/** Free-text request box. Once the request is understood, the run page shows each step the agent takes. */
export function AgentComposer() {
  const t = useTranslations("Agent");
  const err = useErrorText();
  const ref = useRef<HTMLTextAreaElement>(null);
  const { state, onSubmit, pending } = useFormSubmit(startAgentRun);

  const examples = [t("example1"), t("example2"), t("example3")];
  const rejected = REJECTIONS.find((r) => r === state.formError);
  const error = rejected ? undefined : err(state.errors?.request ?? state.formError);

  return (
    <form onSubmit={onSubmit} noValidate className="rounded-2xl border border-line bg-[linear-gradient(120deg,#F5F8EC,#FFF3D9)] p-4 md:p-6">
      <label htmlFor="request" className="text-[15px] font-semibold">
        {t("promptLabel")}
      </label>
      <textarea
        ref={ref}
        id="request"
        name="request"
        rows={4}
        maxLength={MAX_AGENT_INPUT}
        defaultValue={state.values?.request}
        placeholder={t("placeholder")}
        disabled={pending}
        {...invalidProps(state.errors, "request")}
        className="mt-3 w-full resize-y rounded-xl border border-line-strong bg-surface px-4 py-3 text-[15px] leading-relaxed outline-none placeholder:text-subtle focus-visible:border-bark-800 focus-visible:ring-2 focus-visible:ring-sun-400/70 disabled:opacity-60"
      />
      {error && (
        <p id="request-error" role="alert" className="mt-1.5 text-[13px] text-error">
          {error}
        </p>
      )}

      {rejected && !pending && (
        <div role="alert" className="mt-3 rounded-xl border border-sun-300 bg-surface px-4 py-3 text-sm">
          <p className="font-medium">{t(rejected)}</p>
          <p className="mt-2 text-muted">{t("rejectHelpTitle")}</p>
          <ul className="mt-1 list-disc pl-5 text-muted">
            <li>{t("rejectHelp1")}</li>
            <li>{t("rejectHelp2")}</li>
            <li>{t("rejectHelp3")}</li>
          </ul>
          <p className="mt-2">{t("rejectExample")}</p>
        </div>
      )}

      <div className="mt-3 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-xs font-medium text-muted">{t("examplesLabel")}</span>
          {examples.map((ex, i) => (
            <button
              key={i}
              type="button"
              disabled={pending}
              onClick={() => {
                if (ref.current) {
                  ref.current.value = ex;
                  ref.current.focus();
                }
              }}
              title={ex}
              className="max-w-[16rem] truncate rounded-full border border-line bg-surface/80 px-3 py-1 text-xs text-bark-700 transition-colors hover:border-line-strong hover:bg-surface"
            >
              {ex}
            </button>
          ))}
        </div>
        <Button type="submit" size="lg" loading={pending} className="shrink-0">
          {!pending && <Sparkles aria-hidden />} {t("run")}
        </Button>
      </div>

      {pending && (
        <p className="mt-4 flex items-center gap-2 text-[13px] text-muted" role="status">
          <span className="size-2 shrink-0 animate-pulse rounded-full bg-sun-500" aria-hidden />
          {t("running1")}
        </p>
      )}
    </form>
  );
}
