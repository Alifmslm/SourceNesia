"use client";

import type { ReactNode } from "react";
import { declineAgentRun, resumeAgentRun } from "@/actions/agent";
import { useErrorText } from "@/components/forms/use-error-text";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useFormSubmit } from "@/components/workspace/use-form-submit";

const ACTIONS = { decline: declineAgentRun, resume: resumeAgentRun };

/** One-button form for a buyer decision on a run. */
export function AgentDecisionButton({ runId, action, children }: { runId: string; action: keyof typeof ACTIONS; children: ReactNode }) {
  const err = useErrorText();
  const { state, onSubmit, pending } = useFormSubmit(ACTIONS[action]);
  const error = err(state.formError);
  return (
    <form onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="runId" value={runId} />
      {error && <Alert tone="error">{error}</Alert>}
      <Button type="submit" variant={action === "decline" ? "ghost" : "primary"} loading={pending}>
        {children}
      </Button>
    </form>
  );
}
