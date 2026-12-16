import { createFileRoute } from "@tanstack/react-router";

import { RepliesPage } from "../components/replies/RepliesPage";

export const Route = createFileRoute("/_chat/replies")({
  component: RepliesPage,
});
