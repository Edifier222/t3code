import { createFileRoute } from "@tanstack/react-router";

import { BrainPage } from "../components/brain/BrainPage";

const validId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 512;

export const Route = createFileRoute("/_chat/brain")({
  // Home links straight to one proposal; the page keeps its selection here too.
  validateSearch: (
    raw: Record<string, unknown>,
  ): { entity?: string; proposal?: string; learning?: true } => ({
    ...(validId(raw.entity) ? { entity: raw.entity } : {}),
    ...(validId(raw.proposal) ? { proposal: raw.proposal } : {}),
    ...(raw.learning === true || raw.learning === "true" ? { learning: true as const } : {}),
  }),
  component: BrainPage,
});
