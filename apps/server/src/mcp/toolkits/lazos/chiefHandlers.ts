import { type ChiefAction, OrchestratorMcpFailure, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ChiefService from "../../../lazos/ChiefService.ts";
import * as LazosAgentsService from "../../../lazos/LazosAgentsService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { LazosChiefToolkit } from "./chiefTools.ts";

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const requireChief = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (!scope.capabilities.has("orchestration"))
    return yield* denied("This credential cannot use the chief of staff.");
  return yield* ChiefService.ChiefService;
});

/**
 * Only the chief's own threads, its scheduled runs and the person's chat with it, write the feed
 * or act: other threads, such as Board steps, may read untrusted text with no Undo shown for what
 * they'd do.
 */
export const requireChiefThread = Effect.gen(function* () {
  const chief = yield* requireChief;
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const threadId = scope.thread?.threadId;
  const shell =
    threadId === undefined
      ? null
      : yield* (yield* ThreadManagementService.ThreadManagementService)
          .getThreadShell(ThreadId.make(threadId))
          .pipe(Effect.orElseSucceed(() => null));
  const chiefProjects = yield* (yield* LazosAgentsService.LazosAgentsService).chiefProjectIds;
  if (shell === null || !chiefProjects.includes(shell.projectId))
    return yield* denied("Only the LazOS chief of staff can do this.");
  return { chief, threadId: threadId as string, shell };
});

const toFailure = (error: ChiefService.ChiefError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.detail });

/** A card the chief makes runs on the chief's own model. */
const withAgent = (
  action: ChiefAction,
  model: { readonly instanceId: string; readonly model: string },
): ChiefAction =>
  action.type === "card" && action.agent === undefined
    ? { ...action, agent: { instanceId: model.instanceId, model: model.model } }
    : action;

const handlers = {
  lazos_chief_feed: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const chief = yield* requireChief;
      return yield* chief.feed.pipe(Effect.mapError(unavailable));
    }),
  ),
  lazos_chief_post: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { chief, shell } = yield* requireChiefThread;
      const entry = yield* chief
        .post({
          ...input,
          ...(input.action === undefined
            ? {}
            : { action: withAgent(input.action, shell.modelSelection) }),
        })
        .pipe(Effect.mapError(toFailure));
      return { id: entry.id, kind: entry.kind };
    }),
  ),
  lazos_chief_act: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { chief, threadId, shell } = yield* requireChiefThread;
      const entry = yield* chief
        .act({ ...input, action: withAgent(input.action, shell.modelSelection) }, threadId)
        .pipe(Effect.mapError(toFailure));
      return { id: entry.id, ...(entry.link === undefined ? {} : { link: entry.link }) };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof LazosChiefToolkit.tools>;

export const layer = McpToolAccess.toLayer(LazosChiefToolkit, handlers);
