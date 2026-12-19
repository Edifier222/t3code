import { OrchestratorMcpFailure, ProjectId } from "@t3tools/contracts";
import { BoardColumnId } from "@t3tools/shared/board";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";

import * as BoardService from "../../../board/BoardService.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  BoardService.BoardService,
  ServerEnvironment.ServerEnvironment,
  ThreadManagementService.ThreadManagementService,
];

const BoardCardSummary = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  column: BoardColumnId,
  kind: Schema.String,
  priority: Schema.String,
  projectId: Schema.String,
  steps: Schema.Array(Schema.Struct({ role: Schema.String, threadId: Schema.String })),
  blockedReason: Schema.optional(Schema.String),
});

const BoardListTool = Tool.make("t3_board_list", {
  description:
    "List the cards on the person's kanban Board (Backlog, To do = investigation chat, In progress = build, Review, QA, Blocked, Done, Closed), with each card's step threads. Omit `column` for all live cards.",
  parameters: Schema.Struct({ column: Schema.optional(BoardColumnId) }),
  success: Schema.Struct({ cards: Schema.Array(BoardCardSummary) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "List board cards")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const BoardCreateTool = Tool.make("t3_board_create", {
  description:
    "Add a card to the kanban Board when the person asks for one. It lands in Backlog unless `column` says otherwise; `todo` starts an investigation chat. `projectId` and the agent default to this thread's.",
  parameters: Schema.Struct({
    title: Schema.String,
    details: Schema.String,
    column: Schema.optional(BoardColumnId),
    kind: Schema.optional(Schema.Literals(["eng", "pm"])),
    priority: Schema.optional(Schema.Literals(["high", "normal", "low"])),
    projectId: Schema.optional(ProjectId),
    ticket: Schema.optional(Schema.String),
    baseBranch: Schema.optional(Schema.String),
  }),
  success: BoardCardSummary,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Add a board card")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const BoardMoveTool = Tool.make("t3_board_move", {
  description:
    "Move a kanban Board card to a column. Moving into To do, In progress, Review or QA starts that step's agent once the step before it finished; `rerun: true` runs the column's step again in a new thread. Moving to `blocked` needs a `reason`, shown on the card: something only the person can decide or do. Their reply in the step's thread moves it back. A board step's own agent may move only its own card.",
  parameters: Schema.Struct({
    cardId: Schema.String,
    column: BoardColumnId,
    rerun: Schema.optional(Schema.Boolean),
    reason: Schema.optional(Schema.String).annotate({
      description: "Required for `blocked`: what the person must decide or do, in one sentence.",
    }),
  }),
  success: BoardCardSummary,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Move a board card")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const BoardToolkit = Toolkit.make(BoardListTool, BoardCreateTool, BoardMoveTool);
