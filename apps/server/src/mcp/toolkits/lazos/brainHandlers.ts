import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { pendingSummary } from "@t3tools/shared/lazosLearning";
import * as Effect from "effect/Effect";

import * as BrainService from "../../../lazos/BrainService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { LazosBrainToolkit } from "./brainTools.ts";

const requireBrain = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (!scope.capabilities.has("orchestration"))
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential cannot use the Brain.",
    });
  return yield* BrainService.BrainService;
});

const toFailure = (error: BrainService.BrainFileError | BrainService.BrainRequestError) =>
  error._tag === "BrainRequestError"
    ? new OrchestratorMcpFailure({ code: "invalid_request", message: error.detail })
    : unavailable();

const handlers = {
  lazos_brain_search: McpToolAccess.reads(({ pending, ...input }) =>
    Effect.gen(function* () {
      const brain = yield* requireBrain;
      const hits = yield* brain.search(input).pipe(Effect.mapError(toFailure));
      if (pending !== true) return { hits };
      const queue = yield* brain.inbox.pipe(Effect.mapError(toFailure));
      return { hits, pending: pendingSummary(queue.proposals) };
    }),
  ),
  lazos_brain_get: McpToolAccess.reads(({ id }) =>
    Effect.gen(function* () {
      const brain = yield* requireBrain;
      const entity = yield* brain.get(id).pipe(Effect.mapError(toFailure));
      const related = yield* brain.related(entity).pipe(Effect.mapError(toFailure));
      return { entity, related };
    }),
  ),
  // Writes only to the review queue; the person's approval is what changes the Brain.
  lazos_brain_propose: McpToolAccess.actsAsCaller(({ change, why }) =>
    Effect.gen(function* () {
      const brain = yield* requireBrain;
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const proposal = yield* brain
        .propose({ change, why, proposedBy: scope.thread?.threadId ?? "agent" })
        .pipe(Effect.mapError(toFailure));
      return { id: proposal.id };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof LazosBrainToolkit.tools>;

export const layer = McpToolAccess.toLayer(LazosBrainToolkit, handlers);
