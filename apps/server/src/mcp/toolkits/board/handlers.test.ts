import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import { type BoardFile, emptyBoard } from "@t3tools/shared/board";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as BoardService from "../../../board/BoardService.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as BoardHandlers from "./handlers.ts";
import { BoardToolkit } from "./tools.ts";

const AGENT_PROJECTS = new Set(["p-chief-chat", "p-agent"]);
/** Threads by id and their project; any other id has no shell. */
const SHELLS: Record<string, string> = {
  "thread:chat": "p-chief-chat",
  "thread:person": "p-code",
};

let board: BoardFile = emptyBoard();

const dependencies = Layer.mergeAll(
  Layer.succeed(BoardService.BoardService, {
    read: Effect.sync(() => board),
    update: (change: (file: BoardFile) => BoardFile) =>
      Effect.sync(() => {
        board = change(board);
        return board;
      }),
    inAgentFolder: (projectId: string) => Effect.succeed(AGENT_PROJECTS.has(projectId)),
    defaultBaseBranch: (projectId: string) =>
      Effect.succeed(projectId === "p-plain" ? null : "main"),
  } as unknown as BoardService.BoardService["Service"]),
  Layer.succeed(ServerEnvironment.ServerEnvironment, {
    getEnvironmentId: Effect.succeed(EnvironmentId.make("env-1")),
  } as unknown as ServerEnvironment.ServerEnvironment["Service"]),
  Layer.succeed(ThreadManagementService.ThreadManagementService, {
    getThreadShell: (threadId: ThreadId) =>
      Effect.succeed(
        SHELLS[threadId] === undefined
          ? null
          : { ...liveThreadShell(threadId), projectId: ProjectId.make(SHELLS[threadId]) },
      ),
  } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
);

const create = (
  threadId: string,
  params: {
    readonly title: string;
    readonly details: string;
    readonly column?: string;
    readonly projectId?: string;
  },
) =>
  Effect.gen(function* () {
    const toolkit = yield* BoardToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(BoardHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    const chunk = yield* toolkit.handle("t3_board_create", params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("env-1"),
        requestNamespace: "board-test",
        thread: {
          threadId: ThreadId.make(threadId),
          providerSessionId: "session-1",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration"] as const),
        issuedAt: 1,
      }),
      Effect.provide(dependencies),
    );
    return chunk.at(-1)!.result as { readonly id?: string; readonly message?: string };
  });

const cardOf = (id: string | undefined) => {
  const card = board.cards[id ?? ""];
  return card && [card.column, card.runtimeMode, card.baseBranch];
};

describe("t3_board_create", () => {
  it.effect("files an agent folder's card in Backlog, asking first, on its own worktree", () =>
    Effect.gen(function* () {
      const fromChat = yield* create("thread:chat", {
        title: "Renew the vendor contract",
        details: "From the chat",
        column: "todo",
        projectId: "p-code",
      });
      expect(cardOf(fromChat.id)).toEqual(["backlog", "approval-required", "main"]);

      // The person's own thread keeps the column it asks for.
      const fromPerson = yield* create("thread:person", {
        title: "Ship it",
        details: "",
        column: "todo",
      });
      expect(cardOf(fromPerson.id)).toEqual(["todo", "auto", ""]);
    }),
  );

  it.effect("refuses an agent folder's card for an agent folder or a project outside git", () =>
    Effect.gen(function* () {
      const before = Object.keys(board.cards).length;
      const intoAgent = yield* create("thread:chat", {
        title: "Run here",
        details: "",
        projectId: "p-agent",
      });
      expect(intoAgent.message).toContain("Cards can't run in a LazOS agent folder");
      const outsideGit = yield* create("thread:chat", {
        title: "Run there",
        details: "",
        projectId: "p-plain",
      });
      expect(outsideGit.message).toContain("isn't a git repository");
      expect(Object.keys(board.cards)).toHaveLength(before);
    }),
  );
});
