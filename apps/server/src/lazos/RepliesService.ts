/**
 * LazOS Replies on the server: agents and scheduled tasks fill the list, the Replies page resolves
 * it through RPC, and the sender claims approved replies. The list is one JSON file, so
 * every write is a short read-check-write that keeps edits made elsewhere.
 */
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  claimForSending,
  expireStaleSend,
  isTimestamp,
  parseRepliesFile,
  REPLIES_FILE_NAME,
  type RepliesFile,
  type Reply,
  type ReplyInput,
  type ReplyResolution,
  type ReplySendReport,
  type ReplySource,
  recordSendReport,
  resolveReply,
  serializeRepliesFile,
  upsertReply,
} from "@t3tools/shared/replies";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

export class RepliesFileError extends Schema.TaggedError<RepliesFileError>()("RepliesFileError", {
  path: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `The replies file ${this.path} ${this.detail}.`;
  }
}

export class ReplyRequestError extends Schema.TaggedError<ReplyRequestError>()(
  "ReplyRequestError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export class RepliesService extends Context.Service<
  RepliesService,
  {
    readonly path: string;
    readonly read: Effect.Effect<RepliesFile, RepliesFileError>;
    /** Adds a reply, or updates the one with the same id. */
    readonly upsert: (
      input: ReplyInput,
    ) => Effect.Effect<Reply, RepliesFileError | ReplyRequestError>;
    /**
     * An agent's only decision: the person already replied outside LazOS. Approving, editing and
     * every other decision are the person's own, through `resolveAll`.
     */
    readonly markAnswered: (
      id: string,
    ) => Effect.Effect<Reply, RepliesFileError | ReplyRequestError>;
    /**
     * The person's decision on each reply, from the Replies page; a refused one is reported and
     * the rest still apply. Only this path can approve, so only it can lead to a send.
     */
    readonly resolveAll: (
      ids: ReadonlyArray<string>,
      resolution: ReplyResolution,
    ) => Effect.Effect<
      { readonly replies: ReadonlyArray<Reply>; readonly refused: ReadonlyArray<string> },
      RepliesFileError
    >;
    /** The send thread's report; only that thread may make it. */
    readonly recordSendReport: (
      id: string,
      report: ReplySendReport,
      fromThreadId: string,
    ) => Effect.Effect<Reply, RepliesFileError | ReplyRequestError>;
    /**
     * Fails sends that never reported back, then claims approved replies up to `slots` sends
     * in flight, one new thread id each. Returns the claimed replies.
     */
    readonly claimSends: (input: {
      /** Only these sources' replies are claimed; the rest wait for their setup. */
      readonly sources: ReadonlyArray<ReplySource>;
      readonly slots: number;
      readonly newThreadId: Effect.Effect<string>;
    }) => Effect.Effect<ReadonlyArray<Reply>, RepliesFileError>;
    /** Completes when a reply is approved, so the sender starts it without waiting a tick. */
    readonly approvals: Effect.Effect<void>;
  }
>()("t3/lazos/RepliesService") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();

  const filePath = path.join(config.lazosDir, REPLIES_FILE_NAME);
  const lock = yield* Semaphore.make(1);
  const approved = yield* Queue.sliding<void>(1);

  const readText = fs.readFileString(filePath).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeed("")
          : Effect.fail(new RepliesFileError({ path: filePath, detail: "can't be read", cause })),
    }),
  );
  const parse = (text: string) => {
    const file = parseRepliesFile(text);
    return file === null
      ? Effect.fail(new RepliesFileError({ path: filePath, detail: "isn't a valid replies file" }))
      : Effect.succeed(file);
  };

  const read = readText.pipe(Effect.flatMap(parse));

  /** Write only if nobody wrote the file meanwhile; on a clash, start over from their version. */
  const updateFile = Effect.fn("RepliesService.updateFile")(function* <A, E>(
    change: (file: RepliesFile, now: string) => Effect.Effect<readonly [RepliesFile, A], E>,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    for (let attempt = 0; ; attempt++) {
      const text = yield* readText;
      const file = yield* parse(text);
      const [next, result] = yield* change(file, now);
      if (next === file) return result;
      const contents = serializeRepliesFile(next);
      if ((yield* readText) !== text && attempt < 3) continue;
      yield* writeFileStringAtomically({ filePath, contents }).pipe(
        Effect.provide(context),
        Effect.mapError(
          (cause) => new RepliesFileError({ path: filePath, detail: "can't be written", cause }),
        ),
      );
      return result;
    }
  }, lock.withPermits(1));

  const updateOne = (
    change: (file: RepliesFile, now: string) => Effect.Effect<Reply, ReplyRequestError>,
  ) =>
    updateFile((file, now) =>
      change(file, now).pipe(
        Effect.map(
          (reply) => [{ ...file, replies: { ...file.replies, [reply.id]: reply } }, reply] as const,
        ),
      ),
    );

  const existing = (file: RepliesFile, id: string): Effect.Effect<Reply, ReplyRequestError> => {
    const reply = file.replies[id];
    return reply === undefined
      ? Effect.fail(new ReplyRequestError({ detail: `No reply with id ${id}.` }))
      : Effect.succeed(reply);
  };

  const upsert: RepliesService["Service"]["upsert"] = Effect.fn("RepliesService.upsert")(
    function* (input) {
      if (input.id.trim() === "")
        return yield* new ReplyRequestError({ detail: "A reply needs an `id`." });
      if (!isTimestamp(input.receivedAt))
        return yield* new ReplyRequestError({ detail: "`receivedAt` must be an ISO 8601 time." });
      return yield* updateOne((file, now) =>
        Effect.succeed(upsertReply(file.replies[input.id], input, now)),
      );
    },
  );

  const resolve = Effect.fn("RepliesService.resolve")(function* (
    id: string,
    resolution: ReplyResolution,
  ) {
    const reply = yield* updateOne((file, now) =>
      existing(file, id).pipe(
        Effect.flatMap((current) => {
          const next = resolveReply(current, resolution, now);
          return typeof next === "string"
            ? Effect.fail(new ReplyRequestError({ detail: next }))
            : Effect.succeed(next);
        }),
      ),
    );
    if (reply.status === "approved") yield* Queue.offer(approved, undefined);
    return reply;
  });

  const markAnswered: RepliesService["Service"]["markAnswered"] = (id) =>
    resolve(id, { action: "answered" });

  const resolveAll: RepliesService["Service"]["resolveAll"] = Effect.fn(
    "RepliesService.resolveAll",
  )(function* (ids, resolution) {
    const results = yield* Effect.forEach(ids, (id) =>
      resolve(id, resolution).pipe(
        Effect.map((reply) => ({ reply })),
        Effect.catchTags({
          ReplyRequestError: (error) => Effect.succeed({ refused: `${id}: ${error.detail}` }),
        }),
      ),
    );
    return {
      replies: results.flatMap((result) => ("reply" in result ? [result.reply] : [])),
      refused: results.flatMap((result) => ("refused" in result ? [result.refused] : [])),
    };
  });

  const recordReport: RepliesService["Service"]["recordSendReport"] = Effect.fn(
    "RepliesService.recordSendReport",
  )(function* (id, report, fromThreadId) {
    return yield* updateOne((file, now) =>
      existing(file, id).pipe(
        Effect.flatMap((current) =>
          current.sendThreadId === fromThreadId
            ? Effect.succeed(recordSendReport(current, report, now))
            : Effect.fail(
                new ReplyRequestError({
                  detail: "Only the thread LazOS started to send this reply can report on it.",
                }),
              ),
        ),
      ),
    );
  });

  const claimSends: RepliesService["Service"]["claimSends"] = Effect.fn(
    "RepliesService.claimSends",
  )(function* ({ sources, slots, newThreadId }) {
    return yield* updateFile((file, now) =>
      Effect.gen(function* () {
        const replies = { ...file.replies };
        let changed = false;
        for (const reply of Object.values(file.replies)) {
          const next = expireStaleSend(reply, now);
          if (next !== reply) {
            replies[reply.id] = next;
            changed = true;
          }
        }
        const inFlight = Object.values(replies).filter((reply) => reply.status === "sending");
        const waiting = Object.values(replies)
          .filter((reply) => reply.status === "approved" && sources.includes(reply.source))
          .sort((a, b) => (a.approvedAt ?? "").localeCompare(b.approvedAt ?? ""))
          .slice(0, Math.max(0, slots - inFlight.length));
        const claimed: Reply[] = [];
        for (const reply of waiting) {
          const next = claimForSending(reply, yield* newThreadId, now);
          if (next === null) continue;
          replies[reply.id] = next;
          if (next.status === "sending") claimed.push(next);
          changed = true;
        }
        return [changed ? { ...file, replies } : file, claimed] as const;
      }),
    );
  });

  return RepliesService.of({
    path: filePath,
    read,
    upsert,
    markAnswered,
    resolveAll,
    recordSendReport: recordReport,
    claimSends,
    approvals: Queue.take(approved),
  });
});

export const layer = Layer.effect(RepliesService, make);
