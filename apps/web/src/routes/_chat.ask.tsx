import { createFileRoute } from "@tanstack/react-router";

import { AskPage } from "../components/ask/AskPage";

export const Route = createFileRoute("/_chat/ask")({
  component: AskPage,
});
