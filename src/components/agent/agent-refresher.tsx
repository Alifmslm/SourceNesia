"use client";

import { useEffect } from "react";
import { useRouter } from "@/i18n/navigation";

/** Re-reads the page while the agent works in the background, so its steps appear as they happen. */
export function AgentRefresher() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, 1500);
    return () => clearInterval(timer);
  }, [router]);
  return null;
}
