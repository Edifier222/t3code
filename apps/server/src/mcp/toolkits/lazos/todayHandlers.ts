import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as LazosAgentsService from "../../../lazos/LazosAgentsService.ts";
import * as TodayService from "../../../lazos/TodayService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { LazosTodayToolkit } from "./todayTools.ts";

const requireToday = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (!scope.capabilities.has("orchestration"))
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential cannot use Today.",
    });
  return yield* TodayService.TodayService;
});

const toFailure = (error: TodayService.TodayFileError | TodayService.TodayRequestError) =>
  error._tag === "TodayRequestError"
    ? new OrchestratorMcpFailure({ code: "invalid_request", message: error.detail })
    : unavailable();

const handlers = {
  lazos_today_list: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const today = yield* requireToday;
      const file = yield* today.read.pipe(Effect.mapError(toFailure));
      return {
        hats: file.hats,
        items: Object.values(file.items),
        meetings: file.meetings?.list ?? [],
      };
    }),
  ),
  // Writes only proposals; the person's accept is what puts an item on their list.
  lazos_today_propose: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const today = yield* requireToday;
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const item = yield* today
        .propose(input, scope.thread?.threadId ?? "agent")
        .pipe(Effect.mapError(toFailure));
      return { id: item.id, status: item.status };
    }),
  ),
  // The meeting-prep task keeps the on/off the person gave it; only its next time moves.
  lazos_today_meetings: McpToolAccess.actsAsCaller(({ date, meetings }) =>
    Effect.gen(function* () {
      const today = yield* requireToday;
      const list = meetings.map(({ attendees, ...meeting }) => ({
        ...meeting,
        attendees: attendees ?? [],
      }));
      // Only meetings on `date`, a day next to the server's own, are kept, so prep is never
      // placed from another day's calendar.
      const saved = yield* today.setMeetings(date, list).pipe(Effect.mapError(toFailure));
      const agents = yield* LazosAgentsService.LazosAgentsService;
      const prep = yield* agents.scheduleMeetingPrep({ meetings: saved.meetings }).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("LazOS could not place meeting prep", { detail: error.detail }),
        ),
        Effect.orElseSucceed(() => null),
      );
      return {
        recorded: saved.meetings.length,
        dropped: saved.dropped,
        prepAt: prep?.runAt ?? null,
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof LazosTodayToolkit.tools>;

export const layer = McpToolAccess.toLayer(LazosTodayToolkit, handlers);
