import { createFileRoute } from "@tanstack/react-router";

import { RecordPage } from "../components/record/RecordPage";

export const Route = createFileRoute("/_chat/record")({
  component: RecordPage,
});
