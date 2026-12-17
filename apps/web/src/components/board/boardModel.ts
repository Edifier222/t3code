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

export { threadState } from "@t3tools/client-runtime/lazos-home";
