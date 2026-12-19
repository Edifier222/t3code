/**
 * LazOS Replies on the server: agents and scheduled tasks fill the list, the Replies page resolves
 * it through RPC, and the sender claims approved replies. The list is one JSON file, so
 * every write is a short read-check-write that keeps edits made elsewhere.
 */
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  applyPolishedDraft,
  beginPolish,
  cancelPolish,
  claimForSending,
  DRAFT_EDITS_FILE_NAME,
  type DraftEdit,
  draftEdit,
  expireStaleSend,
  isTimestamp,
  LAZOS_CONFIG_FILE_NAME,
  approvedBeforeSetUp,
  backToDraft,
  noSourceRefusal,
  parseLazosConfig,
  parseRepliesFile,
  REPLIES_FILE_NAME,
  type RepliesFile,
  type Reply,
  type ReplyInput,
  type ReplyPolishRequest,
  type ReplyResolution,
  type ReplySendReport,
  type ReplySource,
  recordSendReport,
  resolveReply,
  serializeRepliesFile,
  sourceSetUp,
  upsertReply,
} from "@t3tools/shared/replies";
import { BRAIN_DIR_NAME, signalFromReply } from "@t3tools/shared/lazosBrain";
import {
  draftOutcome,
  LEARNING_FILE_NAME,
  type OutcomeEvent,
  OUTCOMES_FILE_NAME,
  parseLearningFile,
  reviseWordsOf,
  rulesInEffect,
  serializeOutcome,
} from "@t3tools/shared/lazosLearning";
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
import * as BrainService from "./BrainService.ts";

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
     * The draft of an Ask errand's message, made by the server only; the person approves it in
     * Replies like any other. Refused when the id is taken.
     */
    readonly addErrandDraft: (
      reply: Reply,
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
    /** Marks an open reply as being polished by `threadId`, or refuses why not. */
    readonly startPolish: (
      id: string,
      request: ReplyPolishRequest,
      threadId: string,
    ) => Effect.Effect<Reply, RepliesFileError | ReplyRequestError>;
    /** Clears a polish whose thread could not start. */
    readonly cancelPolish: (
      id: string,
      threadId: string,
    ) => Effect.Effect<Reply, RepliesFileError | ReplyRequestError>;
    /**
     * The polish thread's new draft; only that thread may give one, and it changes nothing but
     * the draft of an open reply.
     */
    readonly applyPolishedDraft: (
      id: string,
      draft: string,
      fromThreadId: string,
    ) => Effect.Effect<Reply, RepliesFileError | ReplyRequestError>;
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
  const brain = yield* BrainService.BrainService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();

  const filePath = path.join(config.lazosDir, REPLIES_FILE_NAME);
  const editsPath = path.join(config.lazosDir, DRAFT_EDITS_FILE_NAME);
  const outcomesPath = path.join(config.lazosDir, OUTCOMES_FILE_NAME);
  const learningPath = path.join(config.lazosDir, BRAIN_DIR_NAME, LEARNING_FILE_NAME);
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

  /** A lost log line never blocks the person's decision. */
  const logDraftEdit = (edit: DraftEdit | null) =>
    edit === null
      ? Effect.void
      : fs
          .writeFileString(editsPath, `${JSON.stringify(edit)}\n`, { flag: "a" })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("LazOS could not log a draft edit", { cause }),
            ),
          );

  /**
   * What became of a draft, with the rules in effect when it was written, for learning. Like the
   * edit log, a lost line never blocks the person's decision.
   */
  const logOutcome = Effect.fn("RepliesService.logOutcome")(
    function* (reply: Reply, event: OutcomeEvent, now: string) {
      const learning = yield* fs.readFileString(learningPath).pipe(
        Effect.map(parseLearningFile),
        Effect.orElseSucceed(() => null),
      );
      const edits = yield* fs.readFileString(editsPath).pipe(Effect.orElseSucceed(() => ""));
      const outcome = draftOutcome(reply, event, now, {
        words: reviseWordsOf(edits, reply.id),
        rules: rulesInEffect(learning, reply.source, reply.receivedAt),
      });
      if (outcome === null) return;
      yield* fs.writeFileString(outcomesPath, serializeOutcome(outcome), { flag: "a" });
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("LazOS could not log a draft outcome", { cause }),
    ),
  );

  /** One reply's change, refused with the pure rule's reason; returns the reply before and after. */
  const changeOne = (id: string, change: (reply: Reply, now: string) => Reply | string) =>
    updateFile((file, now) =>
      existing(file, id).pipe(
        Effect.flatMap((current) => {
          const next = change(current, now);
          return typeof next === "string"
            ? Effect.fail(new ReplyRequestError({ detail: next }))
            : Effect.succeed([
                { ...file, replies: { ...file.replies, [id]: next } },
                { before: current, after: next, now },
              ] as const);
        }),
      ),
    );

  const upsert: RepliesService["Service"]["upsert"] = Effect.fn("RepliesService.upsert")(
    function* (input) {
      if (input.id.trim() === "")
        return yield* new ReplyRequestError({ detail: "A reply needs an `id`." });
      if (input.id.startsWith("errand:"))
        return yield* new ReplyRequestError({
          detail: "`errand:` ids belong to Ask errands; use the message's own id.",
        });
      if (!isTimestamp(input.receivedAt))
        return yield* new ReplyRequestError({ detail: "`receivedAt` must be an ISO 8601 time." });
      return yield* updateOne((file, now) => {
        const existing = file.replies[input.id];
        const next = upsertReply(existing, input, now);
        if (next === existing) return Effect.succeed(next);
        // Linking by hard keys (the sender's email or Slack id, keys named in the text) needs no review.
        return brain.linkSignal(signalFromReply(next)).pipe(
          Effect.map((links) => {
            const { brainLinks: _old, ...rest } = next;
            return links.length === 0 ? rest : { ...rest, brainLinks: [...links] };
          }),
        );
      });
    },
  );

  const addErrandDraft: RepliesService["Service"]["addErrandDraft"] = (reply) =>
    updateOne((file) =>
      Object.hasOwn(file.replies, reply.id)
        ? Effect.fail(new ReplyRequestError({ detail: `A reply with id ${reply.id} exists.` }))
        : Effect.succeed(reply),
    );

  const lazosConfig = fs.readFileString(path.join(config.lazosDir, LAZOS_CONFIG_FILE_NAME)).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        cause.reason._tag === "NotFound" ? Effect.succeed("") : Effect.fail(cause),
    }),
    Effect.map(parseLazosConfig),
    Effect.orElseSucceed(() => null),
  );

  const resolve: (
    id: string,
    resolution: ReplyResolution,
  ) => Effect.Effect<Reply, RepliesFileError | ReplyRequestError> = Effect.fn(
    "RepliesService.resolve",
  )(function* (id: string, resolution: ReplyResolution) {
    // With no Gmail or Slack to send through, Send keeps the draft and refuses: setting a source
    // up later must never send something approved before.
    if (resolution.action === "approve" || resolution.action === "retry") {
      const reply = (yield* read).replies[id];
      if (reply !== undefined && !sourceSetUp(yield* lazosConfig, reply.source)) {
        if (resolution.draft !== undefined && resolution.draft !== reply.draft)
          yield* resolve(id, { action: "edit", draft: resolution.draft });
        return yield* new ReplyRequestError({ detail: noSourceRefusal(reply.source) });
      }
    }
    const { before, after, now } = yield* changeOne(id, (current, now) =>
      resolveReply(current, resolution, now),
    );
    yield* logDraftEdit(draftEdit(before, after, now));
    if (after.status !== before.status) {
      if (after.status === "dismissed") yield* logOutcome(after, "dismissed", now);
      // The person answered outside LazOS: the draft was not sent, which never counts against it.
      if (resolution.action === "answered") yield* logOutcome(after, "not-sent", now);
    }
    if (after.status === "approved") yield* Queue.offer(approved, undefined);
    return after;
  });

  const startPolish: RepliesService["Service"]["startPolish"] = (id, request, threadId) =>
    changeOne(id, (current, now) => beginPolish(current, request, threadId, now)).pipe(
      Effect.map(({ after }) => after),
    );

  const stopPolish: RepliesService["Service"]["cancelPolish"] = (id, threadId) =>
    changeOne(id, (current, now) => cancelPolish(current, threadId, now)).pipe(
      Effect.map(({ after }) => after),
    );

  const applyDraft: RepliesService["Service"]["applyPolishedDraft"] = Effect.fn(
    "RepliesService.applyPolishedDraft",
  )(function* (id, draft, fromThreadId) {
    const { before, after, now } = yield* changeOne(id, (current, now) =>
      applyPolishedDraft(current, draft, fromThreadId, now),
    );
    yield* logDraftEdit(draftEdit(before, after, now, before.polishing));
    return after;
  });

  // An errand's message is the person's own: no inbox agent may close it.
  const markAnswered: RepliesService["Service"]["markAnswered"] = (id) =>
    id.startsWith("errand:")
      ? Effect.fail(
          new ReplyRequestError({ detail: "`errand:` ids belong to Ask errands; leave them." }),
        )
      : resolve(id, { action: "answered" });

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
    const { before, after, now } = yield* changeOne(id, (current, now) =>
      current.sendThreadId === fromThreadId
        ? recordSendReport(current, report, now)
        : "Only the thread LazOS started to send this reply can report on it.",
    );
    if (after.status === "sent" && before.status !== "sent") yield* logOutcome(after, "sent", now);
    return after;
  });

  const claimSends: RepliesService["Service"]["claimSends"] = Effect.fn(
    "RepliesService.claimSends",
  )(function* ({ sources, slots, newThreadId }) {
    const lazos = yield* lazosConfig;
    return yield* updateFile((file, now) =>
      Effect.gen(function* () {
        const replies = { ...file.replies };
        let changed = false;
        for (const reply of Object.values(file.replies)) {
          const next = approvedBeforeSetUp(reply, lazos)
            ? backToDraft(reply, now)
            : expireStaleSend(reply, now);
          if (next !== reply) {
            replies[reply.id] = next;
            changed = true;
          }
        }
        const inFlight = Object.values(replies).filter((reply) => reply.status === "sending");
        const waiting = Object.values(replies)
          .filter(
            (reply) =>
              reply.status === "approved" &&
              sources.includes(reply.source) &&
              sourceSetUp(lazos, reply.source),
          )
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
    addErrandDraft,
    markAnswered,
    resolveAll,
    startPolish,
    cancelPolish: stopPolish,
    applyPolishedDraft: applyDraft,
    recordSendReport: recordReport,
    claimSends,
    approvals: Queue.take(approved),
  });
});

export const layer = Layer.effect(RepliesService, make);
