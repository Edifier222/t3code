import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { OUTCOMES_FILE_NAME, parseOutcomes } from "@t3tools/shared/lazosLearning";
import { LAZOS_CONFIG_FILE_NAME, serializeLazosConfig } from "@t3tools/shared/replies";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as BrainService from "./BrainService.ts";
import * as RepliesService from "./RepliesService.ts";

const source = {
  enabled: true,
  inboxProjectId: "p-inbox",
  sendProjectId: "p-send",
  instanceId: "claudeAgent",
  draftModel: "claude-sonnet-5-5",
  sendModel: "claude-sonnet-5-5",
  intervalMinutes: 5,
};

/** Gmail and Slack set up: with no source to send through, Send only keeps the draft. */
const sourcesSetUp = Layer.effectDiscard(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig;
    yield* fs.makeDirectory(config.lazosDir, { recursive: true });
    yield* fs.writeFileString(
      `${config.lazosDir}/${LAZOS_CONFIG_FILE_NAME}`,
      serializeLazosConfig({ version: 1, gmail: source, slack: { ...source, userId: "U1" } }),
    );
  }),
);

const layer = RepliesService.layer.pipe(
  Layer.provideMerge(BrainService.layer),
  Layer.provideMerge(sourcesSetUp),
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
    const {
      replies: [approved],
    } = yield* replies.resolveAll(["r1"], {
      action: "approve",
      draft: "Thanks, Sam!",
    });
    expect(approved?.status).toBe("approved");
    expect((yield* replies.read).replies.r1?.draft).toBe("Thanks, Sam!");
    // An inbox agent can't close the person's own errand message.
    const errand = yield* replies.markAnswered("errand:e1").pipe(Effect.flip);
    expect(errand._tag).toBe("ReplyRequestError");

    const broken = '{"version":1,"replies":';
    yield* fs.writeFileString(replies.path, broken);
    const failure = yield* replies.markAnswered("r1").pipe(Effect.flip);
    expect(failure._tag).toBe("RepliesFileError");
    expect(yield* fs.readFileString(replies.path)).toBe(broken);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "claims approved replies of set-up sources up to the limit and takes the report only from its thread",
  () =>
    Effect.gen(function* () {
      const replies = yield* RepliesService.RepliesService;
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      yield* fs.makeDirectory(config.lazosDir, { recursive: true });
      for (const id of ["gmail:a", "gmail:b"]) {
        yield* replies.upsert({
          id,
          source: "gmail",
          sourceRef: id.slice(6),
          messageId: `m-${id.slice(6)}`,
          from: { name: "Jordan Patel", address: "jordan@example.com" },
          where: "Acme",
          receivedAt: "2026-12-16T09:00:00Z",
          tab: "vendors",
          kind: "reply",
          wants: "A call",
          body: "Can we talk?",
          draft: "Thursday works.",
        });
        yield* replies.resolveAll([id], { action: "approve" });
      }
      yield* replies.upsert({
        id: "slack:C1:1.1",
        source: "slack",
        sourceRef: "C1",
        messageId: "1.1",
        from: { name: "Sam Ortiz", address: "U1" },
        where: "DM",
        receivedAt: "2026-12-16T08:00:00Z",
        tab: "team",
        kind: "reply",
        wants: "Cover the 24th",
        body: "Can you cover?",
        draft: "Sure.",
      });
      yield* replies.resolveAll(["slack:C1:1.1"], { action: "approve" });

      let next = 0;
      const newThreadId = Effect.sync(() => `thread-${++next}`);
      const claimed = yield* replies.claimSends({ sources: ["gmail"], slots: 1, newThreadId });
      expect(claimed.map((reply) => [reply.status, reply.sendThreadId])).toEqual([
        ["sending", "thread-1"],
      ]);
      expect(yield* replies.claimSends({ sources: ["gmail"], slots: 1, newThreadId })).toEqual([]);

      const id = claimed[0]!.id;
      const stranger = yield* replies
        .recordSendReport(id, { sentBody: "Thursday works." }, "thread-9")
        .pipe(Effect.flip);
      expect(stranger._tag).toBe("ReplyRequestError");
      const sent = yield* replies.recordSendReport(
        id,
        { sentMessageId: "m-sent", sentBody: "Thursday works.\n--\nLaz" },
        "thread-1",
      );
      expect(sent.status).toBe("sent");
      // Learning sees what became of each draft; the person answering elsewhere is "not sent".
      yield* replies.resolveAll(["slack:C1:1.1"], { action: "reopen" });
      yield* replies.resolveAll(["slack:C1:1.1"], { action: "dismiss", dismissReason: "Not mine" });
      const outcomes = parseOutcomes(
        yield* fs.readFileString(`${config.lazosDir}/${OUTCOMES_FILE_NAME}`),
      );
      expect(outcomes.map((entry) => [entry.replyId, entry.outcome, entry.reason])).toEqual([
        [id, "sent", undefined],
        ["slack:C1:1.1", "dismissed", "Not mine"],
      ]);
      const [gmail] = yield* replies.claimSends({ sources: ["gmail"], slots: 1, newThreadId });
      expect(gmail?.id).toBe("gmail:b");
      expect((yield* replies.read).replies["slack:C1:1.1"]?.status).toBe("dismissed");
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "never sends a reply approved before its source was set up, and retry needs a source",
  () =>
    Effect.gen(function* () {
      const replies = yield* RepliesService.RepliesService;
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const configPath = `${config.lazosDir}/${LAZOS_CONFIG_FILE_NAME}`;
      yield* replies.upsert({
        id: "gmail:early",
        source: "gmail",
        sourceRef: "early",
        messageId: "m-early",
        from: { name: "Jordan Patel", address: "jordan@example.com" },
        where: "Acme",
        receivedAt: "2026-12-16T09:00:00Z",
        tab: "vendors",
        kind: "reply",
        wants: "A call",
        body: "Can we talk?",
        draft: "Thursday works.",
      });
      yield* replies.resolveAll(["gmail:early"], { action: "approve" });
      // Gmail set up after that approval: the reply goes back to a draft instead of sending.
      yield* fs.writeFileString(
        configPath,
        serializeLazosConfig({ version: 1, gmail: { ...source, setUpAt: "2999-01-01T00:00:00Z" } }),
      );
      const newThreadId = Effect.succeed("thread-1");
      expect(yield* replies.claimSends({ sources: ["gmail"], slots: 2, newThreadId })).toEqual([]);
      const reopened = (yield* replies.read).replies["gmail:early"];
      expect([reopened?.status, reopened?.approvedAt, reopened?.draft]).toEqual([
        "open",
        undefined,
        "Thursday works.",
      ]);

      yield* fs.writeFileString(configPath, serializeLazosConfig({ version: 1 }));
      const { refused } = yield* replies.resolveAll(["gmail:early"], { action: "retry" });
      expect(refused).toEqual(["gmail:early: Set up Gmail to send this."]);
    }).pipe(Effect.provide(layer)),
);
