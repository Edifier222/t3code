import { createFileRoute } from "@tanstack/react-router";

import { RepliesPage } from "../components/replies/RepliesPage";

export const Route = createFileRoute("/_chat/replies")({
  // `reply` opens the page at that reply, as Home's links do.
  validateSearch: (raw: Record<string, unknown>): { reply?: string } =>
    typeof raw.reply === "string" && raw.reply.length > 0 && raw.reply.length <= 512
      ? { reply: raw.reply }
      : {},
  component: RepliesPage,
});
