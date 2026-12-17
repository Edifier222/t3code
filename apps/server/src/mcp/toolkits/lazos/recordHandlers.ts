import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { addressesAgent } from "@t3tools/shared/lazosBrain";
import { addDays } from "@t3tools/shared/lazosRecord";
import * as Effect from "effect/Effect";

import * as RecordService from "../../../lazos/RecordService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { LazosRecordToolkit } from "./recordTools.ts";

const DEFAULT_DAYS = 14;
const MAX_DAYS = 90;
/** An agent reads a bounded list. */
const MAX_ITEMS = 100;

const requireRecord = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (!scope.capabilities.has("orchestration"))
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential cannot use the Record.",
    });
  return yield* RecordService.RecordService;
});

const toFailure = (error: RecordService.RecordFileError | RecordService.RecordRequestError) =>
  error._tag === "RecordRequestError"
    ? new OrchestratorMcpFailure({ code: "invalid_request", message: error.detail })
    : unavailable();

const handlers = {
  lazos_record_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const record = yield* requireRecord;
      const view = yield* record.view.pipe(Effect.mapError(toFailure));
      const days = Math.min(MAX_DAYS, Math.max(1, Math.trunc(input.days ?? DEFAULT_DAYS)));
      const since = addDays(view.today, 1 - days);
      return {
        today: view.today,
        items: view.items
          // Answers built on SOPs never leave LazOS, so an agent isn't shown them.
          .filter((item) => item.day >= since && item.private !== true)
          .slice(0, MAX_ITEMS)
          .map((item) => ({
            key: item.key,
            kind: item.kind,
            // Titles come from inbound text, so one that reads as an order is withheld.
            title: addressesAgent(item.title) ? "[title withheld]" : item.title,
            day: item.day,
            ...(item.hat === undefined ? {} : { hat: item.hat }),
            ...(item.impact === undefined ? {} : { impact: item.impact.text }),
            ...(item.proposal === undefined ? {} : { proposed: true }),
          })),
      };
    }),
  ),
  // Writes only a proposal; the person's accept is what sets the line.
  lazos_record_impact_propose: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const record = yield* requireRecord;
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threadId = scope.thread?.threadId;
      const shell =
        threadId === undefined
          ? undefined
          : yield* (yield* ThreadManagementService.ThreadManagementService)
              .getThreadShell(threadId)
              .pipe(Effect.orElseSucceed(() => undefined));
      const proposedBy = threadId ?? "agent";
      const proposal = yield* record
        .propose(input, proposedBy, shell?.projectId ?? proposedBy)
        .pipe(Effect.mapError(toFailure));
      return { itemKey: proposal.itemKey };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof LazosRecordToolkit.tools>;

export const layer = McpToolAccess.toLayer(LazosRecordToolkit, handlers);
