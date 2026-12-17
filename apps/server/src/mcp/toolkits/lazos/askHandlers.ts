import { OrchestratorMcpFailure, ThreadId } from "@t3tools/contracts";
import { errandStatus } from "@t3tools/shared/lazosAsk";
import * as Effect from "effect/Effect";

import * as AskService from "../../../lazos/AskService.ts";
import * as LazosAgentsService from "../../../lazos/LazosAgentsService.ts";
import * as RepliesService from "../../../lazos/RepliesService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { LazosAskToolkit } from "./askTools.ts";

const requireAsk = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (!scope.capabilities.has("orchestration"))
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential cannot use Ask.",
    });
  return yield* AskService.AskService;
});

/**
 * Errands, answers and SOPs belong to the person's own pinned Ask thread: other threads may run
 * background work that reads untrusted text, and Ask is where SOP reads are tracked.
 */
const requireAskThread = Effect.gen(function* () {
  const ask = yield* requireAsk;
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const agents = yield* LazosAgentsService.LazosAgentsService;
  const askThreadId = yield* agents.askThreadId;
  const threadId = scope.thread?.threadId;
  if (threadId === undefined || askThreadId === null || threadId !== askThreadId)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Only the pinned LazOS Ask thread can do this. Open it from the Ask page.",
    });
  return { ask, threadId: threadId as string };
});

/** Errands may also come from the chief of staff; they wait in Replies for the person's Send. */
const requireErrandThread = Effect.gen(function* () {
  const ask = yield* requireAsk;
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const agents = yield* LazosAgentsService.LazosAgentsService;
  const threadId = scope.thread?.threadId;
  const { task, chat } = yield* agents.chiefProjects;
  const chiefProjects = [task, chat].filter((id) => id !== null);
  if (threadId !== undefined && chiefProjects.length > 0) {
    const shell = yield* (yield* ThreadManagementService.ThreadManagementService)
      .getThreadShell(ThreadId.make(threadId))
      .pipe(Effect.orElseSucceed(() => null));
    if (shell !== null && chiefProjects.includes(shell.projectId))
      return { ask, threadId: threadId as string };
  }
  return yield* requireAskThread;
});

const toFailure = (error: AskService.AskFileError | AskService.AskRequestError) =>
  error._tag === "AskRequestError"
    ? new OrchestratorMcpFailure({ code: "invalid_request", message: error.detail })
    : unavailable();

const handlers = {
  lazos_errand_create: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { ask, threadId } = yield* requireErrandThread;
      const { errand, reply } = yield* ask
        .createErrand(input, threadId)
        .pipe(Effect.mapError(toFailure));
      return { errandId: errand.id, replyId: reply.id };
    }),
  ),
  lazos_errands_list: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const ask = yield* requireAsk;
      const file = yield* ask.read.pipe(Effect.mapError(unavailable));
      const replies = yield* (yield* RepliesService.RepliesService).read.pipe(
        Effect.mapError(unavailable),
      );
      return {
        errands: Object.values(file.errands).map((errand) => ({
          id: errand.id,
          ask: errand.ask,
          to: errand.to.name,
          channel: errand.channel,
          status: errandStatus(errand, replies.replies[errand.replyId]),
          replyId: errand.replyId,
          createdAt: errand.createdAt,
        })),
      };
    }),
  ),
  lazos_answer_save: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { ask, threadId } = yield* requireAskThread;
      const answer = yield* ask.saveAnswer(input, threadId).pipe(Effect.mapError(toFailure));
      return { id: answer.id };
    }),
  ),
  // A read, but it may mark the caller's thread as having read SOPs.
  lazos_answers_search: McpToolAccess.actsAsCaller(({ query }) =>
    Effect.gen(function* () {
      const { ask, threadId } = yield* requireAskThread;
      const answers = yield* ask.searchAnswers(query, threadId).pipe(Effect.mapError(toFailure));
      return { answers };
    }),
  ),
  lazos_sop_search: McpToolAccess.actsAsCaller(({ query }) =>
    Effect.gen(function* () {
      const { ask, threadId } = yield* requireAskThread;
      const matches = yield* ask.searchSops(query, threadId).pipe(Effect.mapError(toFailure));
      return { matches };
    }),
  ),
  lazos_sop_read: McpToolAccess.actsAsCaller(({ path }) =>
    Effect.gen(function* () {
      const { ask, threadId } = yield* requireAskThread;
      return yield* ask.readSop(path, threadId).pipe(Effect.mapError(toFailure));
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof LazosAskToolkit.tools>;

export const layer = McpToolAccess.toLayer(LazosAskToolkit, handlers);
