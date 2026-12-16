import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { BoardThreadState } from "@t3tools/shared/board";
import { msg } from "gt-react";

export * from "@t3tools/shared/board";

export const BOARD_COLUMNS = [
  { id: "backlog", label: msg("Backlog") },
  { id: "todo", label: msg("To do") },
  { id: "in_progress", label: msg("In progress") },
  { id: "review", label: msg("Review") },
  { id: "qa", label: msg("QA") },
  { id: "blocked", label: msg("Blocked") },
  { id: "done", label: msg("Done") },
  { id: "closed", label: msg("Closed") },
] as const;

export function threadState(
  thread:
    | Pick<
        EnvironmentThreadShell,
        | "runtime"
        | "latestRun"
        | "hasPendingApprovals"
        | "hasPendingUserInput"
        | "hasActionableProposedPlan"
        | "worktreePath"
        | "branch"
        | "title"
      >
    | undefined,
): BoardThreadState | undefined {
  if (thread === undefined) return undefined;
  return {
    status: thread.runtime?.status ?? thread.latestRun?.status ?? "idle",
    runId: thread.latestRun?.runId ?? null,
    needsInput:
      thread.hasPendingApprovals || thread.hasPendingUserInput || thread.hasActionableProposedPlan,
    worktreePath: thread.worktreePath ?? null,
    branch: thread.branch ?? null,
    title: thread.title,
  };
}
