import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import { type BoardFile, emptyBoard } from "@t3tools/shared/board";
import { PAUSED_FILE_NAME } from "@t3tools/shared/lazosControl";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as BoardService from "../board/BoardService.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as BrainService from "./BrainService.ts";
import * as ChiefService from "./ChiefService.ts";
import * as LazosControlService from "./LazosControlService.ts";
import * as ProjectsService from "./ProjectsService.ts";
import * as RepliesService from "./RepliesService.ts";
import * as TodayService from "./TodayService.ts";

const board = Ref.makeUnsafe<BoardFile>(emptyBoard());

/** The Board's file, in memory: the chief only reads and updates it. */
const boardInMemory = Layer.succeed(
  BoardService.BoardService,
  BoardService.BoardService.of({
    path: "board.json",
    start: () => Effect.void,
    read: Ref.get(board),
    update: (change) => Ref.updateAndGet(board, change),
    inAgentFolder: (projectId) => Effect.succeed(projectId === "lazos-agent-project"),
    defaultBaseBranch: (projectId) => Effect.succeed(projectId === "plain-folder" ? null : "main"),
  }),
);

const environment = Layer.succeed(
  ServerEnvironment.ServerEnvironment,
  ServerEnvironment.ServerEnvironment.of({
    getEnvironmentId: Effect.succeed(EnvironmentId.make("env-1")),
    getDescriptor: Effect.die("not used"),
  }),
);

const layer = ChiefService.layer.pipe(
  Layer.provideMerge(ProjectsService.layer),
  Layer.provideMerge(RepliesService.layer),
  Layer.provideMerge(TodayService.layer),
  Layer.provideMerge(BrainService.layer),
  Layer.provideMerge(boardInMemory),
  Layer.provideMerge(environment),
  Layer.provideMerge(LazosControlService.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3code-chief-test-" })),
  Layer.provideMerge(NodeServices.layer),
);

it.effect("acts inside LazOS with an Undo for each, and stops while agents are paused", () =>
  Effect.gen(function* () {
    const chief = yield* ChiefService.ChiefService;
    const today = yield* TodayService.TodayService;
    const fs = yield* FileSystem.FileSystem;

    const todo = yield* chief.act(
      {
        key: "mail:1:todo",
        title: "Reply to the vendor about renewal",
        action: {
          type: "todo",
          todo: { key: "mail:1", kind: "todo", title: "Answer the renewal", why: "Asked by mail." },
        },
      },
      "thread-chief",
    );
    expect(todo).toMatchObject({ kind: "did", link: "/today", undo: { type: "todo" } });
    const items = Object.values((yield* today.read).items);
    expect(items.map((item) => item.status)).toEqual(["open"]);

    const note = yield* chief.act(
      {
        key: "meeting:9:prep",
        title: "Prep for the vendor sync",
        action: { type: "note", title: "Vendor sync", markdown: "- Renewal terms" },
      },
      "thread-chief",
    );
    const notePath = note.undo?.type === "note" ? note.undo.path : "";
    expect(yield* fs.readFileString(notePath)).toContain("Renewal terms");

    const card = yield* chief.post(
      {
        kind: "recommend",
        key: "pr:1:failed",
        title: "A check failed on your PR",
        action: { type: "card", title: "Fix the failing check", details: "CI", projectId: "p1" },
      },
      "chief",
    );
    yield* chief.resolve({ action: "do", id: card.id });
    // Work starts at once, but anything outside the allowlist, such as a push, asks the person.
    expect(
      Object.values((yield* Ref.get(board)).cards).map(
        ({ column, plan, runtimeMode, baseBranch }) => ({ column, plan, runtimeMode, baseBranch }),
      ),
    ).toEqual([
      { column: "backlog", plan: false, runtimeMode: "approval-required", baseBranch: "main" },
    ]);

    yield* chief.resolve({ action: "undo", id: todo.id });
    yield* chief.resolve({ action: "undo", id: note.id });
    const undoneCard = yield* chief.resolve({ action: "undo", id: card.id });
    expect(Object.values((yield* today.read).items).map((item) => item.status)).toEqual([
      "dismissed",
    ]);
    expect(yield* fs.exists(notePath)).toBe(false);
    expect(Object.values((yield* Ref.get(board)).cards)[0]?.deletedAt).toBeDefined();
    expect(undoneCard.entries.map((entry) => entry.state).sort()).toEqual([
      "undone",
      "undone",
      "undone",
    ]);

    const intoAgents = yield* chief
      .act(
        {
          key: "card:agents",
          title: "Tidy the agent folder",
          action: { type: "card", title: "Tidy", details: "", projectId: "lazos-agent-project" },
        },
        "thread-chief",
      )
      .pipe(Effect.flip);
    expect(intoAgents.detail).toMatch(/agent folder/);
    const plain = yield* chief
      .act(
        {
          key: "card:plain",
          title: "Sort the folder",
          action: { type: "card", title: "Sort", details: "", projectId: "plain-folder" },
        },
        "thread-chief",
      )
      .pipe(Effect.flip);
    expect(plain.detail).toMatch(/isn't a git repository/);

    // Undo puts the old status back only while the line is still what the chief wrote.
    const projects = yield* ProjectsService.ProjectsService;
    const view = yield* projects.resolve({ action: "add", title: "Renewal", kind: "project" });
    const projectId = view.projects[0]!.record.id;
    const status = yield* chief.act(
      {
        key: "status:1",
        title: "Set the renewal status",
        action: { type: "status", projectId, text: "Waiting on legal" },
      },
      "thread-chief",
    );
    yield* projects.resolve({ action: "status", id: projectId, text: "Signed" });
    const changed = yield* chief.resolve({ action: "undo", id: status.id }).pipe(Effect.flip);
    expect(changed.detail).toMatch(/changed since/);

    const config = yield* ServerConfig.ServerConfig;
    yield* fs.writeFileString(`${config.lazosDir}/${PAUSED_FILE_NAME}`, "2026-12-16T00:00:00Z");
    const refused = yield* chief
      .act(
        {
          key: "x",
          title: "Another note",
          action: { type: "note", title: "x", markdown: "y" },
        },
        "thread-chief",
      )
      .pipe(Effect.flip);
    expect(refused.detail).toMatch(/paused/);
  }).pipe(Effect.provide(layer)),
);
