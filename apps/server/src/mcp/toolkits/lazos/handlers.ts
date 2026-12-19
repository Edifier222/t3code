import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { repliesWithStatus } from "@t3tools/shared/replies";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as LazosAgentsService from "../../../lazos/LazosAgentsService.ts";
import * as RepliesService from "../../../lazos/RepliesService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { LazosRepliesToolkit } from "./tools.ts";

const requireReplies = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (!scope.capabilities.has("orchestration"))
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential cannot use Replies.",
    });
  return yield* RepliesService.RepliesService;
});

const toFailure = (error: RepliesService.RepliesFileError | RepliesService.ReplyRequestError) =>
  error._tag === "ReplyRequestError"
    ? new OrchestratorMcpFailure({ code: "invalid_request", message: error.detail })
    : unavailable();

const toSetupFailure = (error: LazosAgentsService.LazosSetupError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.detail });

const handlers = {
  lazos_replies_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const service = yield* requireReplies;
      const file = yield* service.read.pipe(Effect.mapError(unavailable));
      const now = DateTime.formatIso(yield* DateTime.now);
      // Errands are the person's own messages; inbox agents never see where they went.
      const replies = repliesWithStatus(file, input.status ?? "open", now).filter(
        (reply) => reply.errandId === undefined,
      );
      return { replies };
    }),
  ),
  lazos_reply_upsert: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const replies = yield* requireReplies;
      return yield* replies.upsert(input).pipe(Effect.mapError(toFailure));
    }),
  ),
  lazos_reply_resolve: McpToolAccess.actsAsCaller(({ id }) =>
    Effect.gen(function* () {
      const replies = yield* requireReplies;
      return yield* replies.markAnswered(id).pipe(Effect.mapError(toFailure));
    }),
  ),
  lazos_reply_send_report: McpToolAccess.actsAsCaller(({ id, ...report }) =>
    Effect.gen(function* () {
      const replies = yield* requireReplies;
      const scope = yield* McpInvocationContext.McpInvocationContext;
      return yield* replies
        .recordSendReport(id, report, scope.thread?.threadId ?? "")
        .pipe(Effect.mapError(toFailure));
    }),
  ),
  lazos_reply_draft_update: McpToolAccess.actsAsCaller(({ id, draft }) =>
    Effect.gen(function* () {
      const replies = yield* requireReplies;
      const scope = yield* McpInvocationContext.McpInvocationContext;
      return yield* replies
        .applyPolishedDraft(id, draft, scope.thread?.threadId ?? "")
        .pipe(Effect.mapError(toFailure));
    }),
  ),
  lazos_gmail_setup: McpToolAccess.writesOwnerWork("set up LazOS Gmail", (input) =>
    Effect.gen(function* () {
      yield* requireReplies;
      const agents = yield* LazosAgentsService.LazosAgentsService;
      return yield* agents.setupGmail(input).pipe(Effect.mapError(toSetupFailure));
    }),
  ),
  lazos_slack_setup: McpToolAccess.writesOwnerWork("set up LazOS Slack", (input) =>
    Effect.gen(function* () {
      yield* requireReplies;
      const agents = yield* LazosAgentsService.LazosAgentsService;
      return yield* agents.setupSlack(input).pipe(Effect.mapError(toSetupFailure));
    }),
  ),
  // Bound to the one thread `startSetup` launched, so it needs no Full access.
  lazos_setup_report: McpToolAccess.actsAsCaller((report) =>
    Effect.gen(function* () {
      yield* requireReplies;
      const agents = yield* LazosAgentsService.LazosAgentsService;
      const scope = yield* McpInvocationContext.McpInvocationContext;
      return yield* agents
        .reportSetup(scope.thread?.threadId ?? "", report)
        .pipe(Effect.mapError(toSetupFailure));
    }),
  ),
  lazos_meeting_prep_schedule: McpToolAccess.writesOwnerWork(
    "schedule LazOS meeting prep",
    (input) =>
      Effect.gen(function* () {
        yield* requireReplies;
        const agents = yield* LazosAgentsService.LazosAgentsService;
        return yield* agents.scheduleMeetingPrep(input).pipe(Effect.mapError(toSetupFailure));
      }),
  ),
} satisfies McpToolAccess.Handlers<typeof LazosRepliesToolkit.tools>;

export const layer = McpToolAccess.toLayer(LazosRepliesToolkit, handlers);
