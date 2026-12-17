import { addDays } from "@t3tools/shared/lazosRecord";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as BrainService from "./BrainService.ts";
import * as ServerConfig from "../config.ts";
import * as AskService from "./AskService.ts";
import * as ProjectsService from "./ProjectsService.ts";
import * as RecordService from "./RecordService.ts";
import * as RepliesService from "./RepliesService.ts";
import * as TodayService from "./TodayService.ts";

const layer = RecordService.layer.pipe(
  Layer.provideMerge(ProjectsService.layer),
  Layer.provideMerge(AskService.layer),
  Layer.provideMerge(RepliesService.layer),
  Layer.provideMerge(TodayService.layer),
  Layer.provideMerge(BrainService.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3code-record-test-" })),
  Layer.provideMerge(NodeServices.layer),
);

/** A finished To-do in a Hat, made the way the person makes one. */
const finishedTodo = Effect.gen(function* () {
  const today = yield* TodayService.TodayService;
  const fs = yield* FileSystem.FileSystem;
  const config = yield* ServerConfig.ServerConfig;
  yield* fs.makeDirectory(config.lazosDir, { recursive: true });
  const added = yield* today.resolve({ action: "add", kind: "todo", title: "Clear the backlog" });
  yield* today.resolve({ action: "done", id: added.id });
  return added.id;
});

it.effect("keeps impact lines, takes proposals and says which source it couldn't read", () =>
  Effect.gen(function* () {
    const record = yield* RecordService.RecordService;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const id = yield* finishedTodo;
    const key = `todo:${id}`;
    yield* fs.writeFileString(path.join(config.lazosDir, "ask.json"), "{broken");
    const first = yield* record.view;
    expect(first.items.map((item) => item.key)).toEqual([key]);
    expect(first.unreadable).toEqual(["Ask"]);

    const proposal = yield* record.propose(
      { itemKey: key, text: "Backlog cleared", why: "Seen in Today." },
      "thread-1",
      "agent-a",
    );
    expect(proposal.state).toBe("proposed");
    const unknown = yield* record
      .propose({ itemKey: "todo:nope", text: "x", why: "y" }, "thread-1", "agent-a")
      .pipe(Effect.flip);
    expect(unknown._tag).toBe("RecordRequestError");

    const accepted = yield* record.resolve({ action: "accept", key });
    expect(accepted.items[0]?.impact).toMatchObject({ text: "Backlog cleared", by: "thread-1" });
    const cleared = yield* record.resolve({ action: "impact", key, text: "" });
    expect(cleared.items[0]?.impact).toBeUndefined();
  }).pipe(Effect.provide(layer)),
);

it.effect("builds, saves, reads and deletes a report, and refuses names outside reports/", () =>
  Effect.gen(function* () {
    const record = yield* RecordService.RecordService;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    yield* finishedTodo;
    const day = (yield* record.view).today;
    const request = { from: addDays(day, -1), to: addDays(day, 1) };

    const built = yield* record.report(request);
    expect(built.count).toBe(1);
    expect(built.markdown).toContain("1 To-do done");
    expect((yield* record.view).reports).toEqual([]);

    const saved = yield* record.resolve({ action: "report-save", request });
    const [file] = saved.reports;
    expect(file?.name).toMatch(
      /^\d{4}-\d{2}-\d{2}-record-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.md$/,
    );
    const onDisk = yield* fs.readFileString(path.join(config.lazosDir, "reports", file!.name));
    expect(onDisk).toBe(built.markdown);
    expect((yield* record.report({ name: file!.name })).markdown).toBe(built.markdown);

    const outside = yield* record
      .resolve({ action: "report-delete", name: "../record.json" })
      .pipe(Effect.flip);
    expect(outside._tag).toBe("RecordRequestError");
    const bad = yield* record.report({ from: "2026-12-13", to: "2026-12-07" }).pipe(Effect.flip);
    expect(bad._tag).toBe("RecordRequestError");

    const after = yield* record.resolve({ action: "report-delete", name: file!.name });
    expect(after.reports).toEqual([]);
  }).pipe(Effect.provide(layer)),
);

it.effect("never overwrites a Record file it cannot read", () =>
  Effect.gen(function* () {
    const record = yield* RecordService.RecordService;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    yield* fs.makeDirectory(config.lazosDir, { recursive: true });
    const file = path.join(config.lazosDir, "record.json");
    yield* fs.writeFileString(file, "{broken");
    const failure = yield* record
      .resolve({ action: "impact", key: "todo:x", text: "Saved time" })
      .pipe(Effect.flip);
    expect(failure._tag).toBe("RecordFileError");
    expect(yield* fs.readFileString(file)).toBe("{broken");
  }).pipe(Effect.provide(layer)),
);
