import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { repliesWithStatus } from "@t3tools/shared/replies";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as GmailService from "../../../lazos/GmailService.ts";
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

const handlers = {
  lazos_replies_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const replies = yield* requireReplies;
      const file = yield* replies.read.pipe(Effect.mapError(unavailable));
      const now = DateTime.formatIso(yield* DateTime.now);
      return { replies: repliesWithStatus(file, input.status ?? "open", now) };
    }),
  ),
  lazos_reply_upsert: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const replies = yield* requireReplies;
      return yield* replies.upsert(input).pipe(Effect.mapError(toFailure));
    }),
  ),
  lazos_reply_resolve: McpToolAccess.actsAsCaller(({ id, ...resolution }) =>
    Effect.gen(function* () {
      const replies = yield* requireReplies;
      return yield* replies.resolve(id, resolution).pipe(Effect.mapError(toFailure));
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
  lazos_gmail_setup: McpToolAccess.writesOwnerWork("set up LazOS Gmail", (input) =>
    Effect.gen(function* () {
      yield* requireReplies;
      const gmail = yield* GmailService.GmailService;
      return yield* gmail
        .setup(input)
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.detail }),
          ),
        );
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof LazosRepliesToolkit.tools>;

export const layer = McpToolAccess.toLayer(LazosRepliesToolkit, handlers);
