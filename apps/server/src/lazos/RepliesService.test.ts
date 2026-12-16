import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as RepliesService from "./RepliesService.ts";

const layer = RepliesService.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3code-replies-test-" })),
  Layer.provideMerge(NodeServices.layer),
);

it.effect("resolves replies in the file and never overwrites one it cannot read", () =>
  Effect.gen(function* () {
    const replies = yield* RepliesService.RepliesService;
    const fs = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig;
    yield* fs.makeDirectory(config.lazosDir, { recursive: true });

    yield* replies.upsert({
      id: "r1",
      source: "slack",
      sourceRef: "C1/1",
      from: { name: "Sam Ortiz", address: "U1" },
      where: "#team",
      receivedAt: "2026-12-16T09:00:00Z",
      tab: "team",
      kind: "reply",
      wants: "Cover the 24th",
      body: "I can cover it.",
      draft: "Thanks Sam.",
    });
    const approved = yield* replies.resolve("r1", { action: "approve", draft: "Thanks, Sam!" });
    expect(approved.status).toBe("approved");
    expect((yield* replies.read).replies.r1?.draft).toBe("Thanks, Sam!");

    const broken = '{"version":1,"replies":';
    yield* fs.writeFileString(replies.path, broken);
    const failure = yield* replies.resolve("r1", { action: "reopen" }).pipe(Effect.flip);
    expect(failure._tag).toBe("RepliesFileError");
    expect(yield* fs.readFileString(replies.path)).toBe(broken);
  }).pipe(Effect.provide(layer)),
);
