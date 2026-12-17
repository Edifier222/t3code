/**
 * LazOS Ask on the wire: errands the person gives in the pinned Ask thread, and the research
 * answers it brings back as drafts with sources and a confidence level. The rules over them live
 * in `@t3tools/shared/lazosAsk`.
 */
import * as Schema from "effect/Schema";

import { ReplyFrom, ReplySource } from "./lazosReplies.ts";

/**
 * An errand that messages someone. Its message is a Reply draft the person approves in Replies;
 * once sent, LazOS watches that conversation and notifies the person when they answer.
 */
export const Errand = Schema.Struct({
  id: Schema.String,
  /** What the person asked for, in one line. */
  ask: Schema.String,
  channel: ReplySource,
  /** Who it goes to: a Slack user id or an email address. */
  to: ReplyFrom,
  /** The Reply holding the message, `errand:<id>`. */
  replyId: Schema.String,
  /** Tell the person when the answer arrives. */
  notify: Schema.Boolean,
  /** The thread it came from: Ask, or a chief of staff thread. */
  threadId: Schema.String,
  /** The Reply their answer arrived as, and when. */
  answerReplyId: Schema.optionalKey(Schema.String),
  repliedAt: Schema.optionalKey(Schema.String),
  /** When the Ask thread was told; unset while a notice still waits (paused, no thread). */
  notifiedAt: Schema.optionalKey(Schema.String),
  closed: Schema.optionalKey(Schema.Literals(["done", "cancelled"])),
  closedAt: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type Errand = typeof Errand.Type;

/** Derived from the errand and its Reply; never stored. */
export const ErrandStatus = Schema.Literals([
  "draft",
  "sending",
  "failed",
  "sent",
  "waiting",
  "replied",
  "done",
  "cancelled",
]);
export type ErrandStatus = typeof ErrandStatus.Type;

export const AnswerSourceKind = Schema.Literals([
  "code",
  "redshift",
  "jira",
  "wiki",
  "sop",
  "answer",
]);
export type AnswerSourceKind = typeof AnswerSourceKind.Type;

export const AnswerSource = Schema.Struct({
  kind: AnswerSourceKind,
  /** A file path, a SQL query, an issue key, a wiki page, an SOP path or an answer id. */
  ref: Schema.String,
  title: Schema.optionalKey(Schema.String),
});
export type AnswerSource = typeof AnswerSource.Type;

export const AnswerConfidence = Schema.Literals(["high", "medium", "low"]);
export type AnswerConfidence = typeof AnswerConfidence.Type;

/** `draft` waits for the person; `kept` is confirmed; `dismissed` is left out of search. */
export const AnswerStatus = Schema.Literals(["draft", "kept", "dismissed"]);
export type AnswerStatus = typeof AnswerStatus.Type;

export const Answer = Schema.Struct({
  id: Schema.String,
  question: Schema.String,
  answer: Schema.String,
  sources: Schema.Array(AnswerSource),
  confidence: AnswerConfidence,
  status: AnswerStatus,
  threadId: Schema.String,
  /** Saved by a thread that had read SOPs, whatever sources it named: it never leaves LazOS. */
  fromSops: Schema.optionalKey(Schema.Boolean),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type Answer = typeof Answer.Type;

export const AskFile = Schema.Struct({
  version: Schema.Literal(1),
  errands: Schema.Record(Schema.String, Errand),
  answers: Schema.Record(Schema.String, Answer),
  /** Threads that read SOPs, and when first: nothing they write may leave LazOS. */
  sopThreads: Schema.Record(Schema.String, Schema.String),
});
export type AskFile = typeof AskFile.Type;

/** What the Ask thread gives to start an errand. */
export const ErrandInput = Schema.Struct({
  channel: ReplySource,
  to: ReplyFrom.annotate({
    description: "`address` is a Slack user id (U…) or one email address.",
  }),
  /** Slack: a channel id to post in instead of the DM. */
  where: Schema.optional(Schema.String),
  /** Slack: a thread root ts in `where` to reply in. */
  threadTs: Schema.optional(Schema.String),
  /** Email only, required there. */
  subject: Schema.optional(Schema.String),
  /** The exact text to send; the person's quoted words go in as they gave them. */
  message: Schema.String,
  /** What the person asked for, in one line. */
  ask: Schema.String,
  /** Default true: tell the person when they answer. */
  notify: Schema.optional(Schema.Boolean),
});
export type ErrandInput = typeof ErrandInput.Type;

export const AnswerInput = Schema.Struct({
  question: Schema.String,
  answer: Schema.String,
  sources: Schema.Array(
    Schema.Struct({
      kind: AnswerSourceKind,
      ref: Schema.String,
      title: Schema.optional(Schema.String),
    }),
  ),
  confidence: AnswerConfidence,
});
export type AnswerInput = typeof AnswerInput.Type;

/** The person's decisions, from the Ask page and Home; each has its way back. */
export const AskResolution = Schema.Struct({
  action: Schema.Literals([
    "errand-done",
    "errand-cancel",
    "errand-reopen",
    "answer-keep",
    "answer-dismiss",
    "answer-restore",
  ]),
  id: Schema.String,
});
export type AskResolution = typeof AskResolution.Type;

export const LazosAskOpenInput = Schema.Struct({
  /** Start a new Ask thread and unpin the old one. */
  fresh: Schema.optional(Schema.Boolean),
});
export type LazosAskOpenInput = typeof LazosAskOpenInput.Type;

export const LazosAskOpenResult = Schema.Struct({
  projectId: Schema.String,
  threadId: Schema.String,
});
export type LazosAskOpenResult = typeof LazosAskOpenResult.Type;

export class LazosAskError extends Schema.TaggedError<LazosAskError>()("LazosAskError", {
  message: Schema.String,
}) {}
