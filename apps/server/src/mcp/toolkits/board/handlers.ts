import { OrchestratorMcpFailure, ThreadId } from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { type BoardCard, liveCards, moveCard, newCardId, requestStep } from "@t3tools/shared/board";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as BoardService from "../../../board/BoardService.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { BoardToolkit } from "./tools.ts";

const summary = (card: BoardCard) => ({
  id: card.id,
  title: card.title,
  column: card.column,
  kind: card.kind,
  priority: card.priority,
  projectId: card.projectId,
  steps: card.runs.map((run) => ({ role: run.role, threadId: run.threadId })),
  ...(card.blockedReason ? { blockedReason: card.blockedReason } : {}),
});

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const requireBoard = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (!scope.capabilities.has("orchestration"))
    return yield* denied("This credential cannot use the board.");
  return { scope, board: yield* BoardService.BoardService };
});

const handlers = {
  t3_board_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { board } = yield* requireBoard;
      const file = yield* board.read.pipe(Effect.mapError(unavailable));
      return {
        cards: liveCards(file)
          .filter((card) => input.column === undefined || card.column === input.column)
          .map(summary),
      };
    }),
  ),
  t3_board_create: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, board } = yield* requireBoard;
      const callerId = scope.thread?.threadId;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const caller =
        callerId === undefined
          ? null
          : yield* threads
              .getThreadShell(ThreadId.make(callerId))
              .pipe(Effect.orElseSucceed(() => null));
      const projectId = input.projectId ?? caller?.projectId;
      if (projectId === undefined)
        return yield* invalid("Pass `projectId`: there is no calling thread.");
      // A LazOS agent reads outside text, so its cards wait in Backlog for the person to start.
      // A calling thread that can't be looked up counts as one.
      const fromAgent =
        callerId !== undefined &&
        (caller === null || (yield* board.inAgentFolder(caller.projectId)));
      if (fromAgent && (yield* board.inAgentFolder(projectId)))
        return yield* invalid(
          "Cards can't run in a LazOS agent folder. Pass the `projectId` of the project the work belongs to (`t3_project_list`).",
        );
      // Its own worktree, never the person's checkout, as the chief's cards get.
      const baseBranch =
        input.baseBranch ?? (fromAgent ? yield* board.defaultBaseBranch(projectId) : "");
      if (baseBranch === null)
        return yield* invalid(
          "That project isn't a git repository with a branch to start from, so the card can't get its own worktree.",
        );
      const environmentId = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
      const now = yield* DateTime.now;
      const stamp = DateTime.formatIso(now);
      const card: BoardCard = {
        id: newCardId(stamp, yield* randomUuidV4),
        title: input.title,
        details: input.details,
        column: fromAgent ? "backlog" : (input.column ?? "backlog"),
        kind: input.kind ?? "eng",
        priority: input.priority ?? "normal",
        environmentId,
        projectId,
        ticket: input.ticket ?? "",
        agent: caller
          ? { instanceId: caller.modelSelection.instanceId, model: caller.modelSelection.model }
          : null,
        effort: "medium",
        plan: false,
        baseBranch,
        runtimeMode: fromAgent ? "approval-required" : "auto",
        runs: [],
        autoKey: "",
        createdAt: stamp,
        updatedAt: stamp,
      };
      yield* board
        .update((file) => ({ ...file, cards: { ...file.cards, [card.id]: card } }))
        .pipe(Effect.mapError(unavailable));
      return summary(card);
    }),
  ),
  t3_board_move: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, board } = yield* requireBoard;
      const file = yield* board.read.pipe(Effect.mapError(unavailable));
      const card = file.cards[input.cardId];
      if (!card || card.deletedAt !== undefined) return yield* invalid("No such card.");
      // A board step's own agent moves only its own card; the person's other threads move any.
      const callerId = scope.thread?.threadId;
      const stepOf = liveCards(file).find((entry) =>
        entry.runs.some((run) => run.threadId === callerId),
      );
      if (stepOf !== undefined && stepOf.id !== card.id)
        return yield* denied("A board step's agent can move only its own card.");
      const reason = input.reason?.trim() ?? "";
      if (input.column === "blocked" && reason === "")
        return yield* invalid("Pass `reason`: say what the person must decide or do.");
      const stamp = DateTime.formatIso(yield* DateTime.now);
      let moved = card;
      yield* board
        .update((current) => {
          const latest = current.cards[card.id];
          if (!latest) return current;
          moved = input.rerun
            ? requestStep(latest, input.column, stamp)
            : moveCard(latest, input.column, stamp);
          if (input.column === "blocked") moved = { ...moved, blockedReason: reason };
          return { ...current, cards: { ...current.cards, [card.id]: moved } };
        })
        .pipe(Effect.mapError(unavailable));
      return summary(moved);
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof BoardToolkit.tools>;

export const layer = McpToolAccess.toLayer(BoardToolkit, handlers);
