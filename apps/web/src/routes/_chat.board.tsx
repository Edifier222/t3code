import { createFileRoute } from "@tanstack/react-router";

import { BoardPage } from "../components/board/BoardPage";

export const Route = createFileRoute("/_chat/board")({
  // Today's "Send to Board" opens the To-do's card, or a new card from it.
  validateSearch: (raw: Record<string, unknown>): { todo?: string } =>
    typeof raw.todo === "string" && raw.todo.length > 0 && raw.todo.length <= 200
      ? { todo: raw.todo }
      : {},
  component: BoardPage,
});
