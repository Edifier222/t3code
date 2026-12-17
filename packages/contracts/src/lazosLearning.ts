/**
 * LazOS learning on the wire: what became of each Draft, the edit tags computed from it, the
 * style rules proposed from repeated edits, and the nightly tidy's recall scores. The rules over
 * them live in `@t3tools/shared/lazosLearning`.
 */
import * as Schema from "effect/Schema";

import { ReplySource } from "./lazosReplies.ts";

/** `not-sent`: the person answered outside LazOS; it never counts against the draft. */
export const DraftOutcomeKind = Schema.Literals(["sent", "sent-edited", "dismissed", "not-sent"]);
export type DraftOutcomeKind = typeof DraftOutcomeKind.Type;

/** The fixed list an edit is tagged from. `rewritten` never becomes a rule. */
export const EditTag = Schema.Literals([
  "shorter",
  "longer",
  "different-opener",
  "different-sign-off",
  "greets-by-name",
  "fewer-exclamations",
  "drops-apology",
  "drops-emoji",
  "warmer",
  "more-formal",
  "rewritten",
]);
export type EditTag = typeof EditTag.Type;

/** One line of `<lazosDir>/draft-outcomes.jsonl`; a reply's latest line is its outcome. */
export const DraftOutcome = Schema.Struct({
  at: Schema.String,
  replyId: Schema.String,
  source: ReplySource,
  outcome: DraftOutcomeKind,
  /** The draft the agent wrote. */
  draft: Schema.String,
  /** What went out, for `sent` and `sent-edited`. */
  final: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  tags: Schema.Array(EditTag),
  /** The person's own Revise instructions on this draft. */
  words: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Approved rules that were in effect when the draft was written. */
  rules: Schema.Array(Schema.String),
  /** The sender's first name, only so an opener rule can write it as `<name>`. */
  to: Schema.optionalKey(Schema.String),
  /** A dismissal of a message that needed no reply; it stays out of the unedited share. */
  noReply: Schema.optionalKey(Schema.Boolean),
});
export type DraftOutcome = typeof DraftOutcome.Type;

export const LearningRuleStatus = Schema.Literals(["proposed", "approved", "rejected", "stale"]);
export type LearningRuleStatus = typeof LearningRuleStatus.Type;

export const LearningExample = Schema.Struct({
  replyId: Schema.String,
  day: Schema.String,
  before: Schema.String,
  after: Schema.String,
});
export type LearningExample = typeof LearningExample.Type;

/** A style rule for drafts of one source, from one edit tag seen on 5 drafts on 3 days. */
export const LearningRule = Schema.Struct({
  /** `<source>:<tag>`: one rule per pattern. */
  id: Schema.String,
  source: ReplySource,
  tag: EditTag,
  text: Schema.String,
  status: LearningRuleStatus,
  proposedAt: Schema.String,
  /** When it was last approved, rejected, revived or marked stale. */
  decidedAt: Schema.optionalKey(Schema.String),
  examples: Schema.Array(LearningExample),
  /** The person's Revise instructions on those drafts, for context. */
  words: Schema.Array(Schema.String),
  /** Proposed again after the person rejected or deleted it, on 3 times the evidence. */
  again: Schema.optionalKey(Schema.Boolean),
  /** Why the curator marked it stale: no draft used it, or the person kept overriding it. */
  staleReason: Schema.optionalKey(Schema.Literals(["unused", "overridden"])),
});
export type LearningRule = typeof LearningRule.Type;

export const RecallScore = Schema.Struct({
  day: Schema.String,
  recall: Schema.Number,
  cases: Schema.Number,
});
export type RecallScore = typeof RecallScore.Type;

export const BrainTidyReport = Schema.Struct({
  day: Schema.String,
  /** Merges proposed in `_inbox/`: entities sharing a hard key, or look-alikes. */
  proposed: Schema.Number,
  /** Duplicate or long-waiting proposals moved to `_expired/`; they are not declines. */
  setAside: Schema.Number,
  /** Threads and tickets tagged `stale`. */
  staled: Schema.Number,
  /** Stale threads and tickets active again, so the tag came off. */
  revived: Schema.optionalKey(Schema.Number),
});
export type BrainTidyReport = typeof BrainTidyReport.Type;

export const LearningJob = Schema.Struct({
  enabled: Schema.Boolean,
  /** The local day it last ran. */
  lastDay: Schema.optionalKey(Schema.String),
});
export type LearningJob = typeof LearningJob.Type;

/** `<lazosDir>/brain/learning.json`. */
export const LearningFile = Schema.Struct({
  version: Schema.Literal(1),
  rules: Schema.Array(LearningRule),
  tidy: LearningJob,
  curator: LearningJob,
  lastTidy: Schema.optionalKey(BrainTidyReport),
  /** Oldest first. */
  recall: Schema.Array(RecallScore),
});
export type LearningFile = typeof LearningFile.Type;

export const LearningMetric = Schema.Struct({
  sent: Schema.Number,
  sentEdited: Schema.Number,
  /** Dismissed drafts of messages that needed a reply. */
  dismissed: Schema.Number,
  /** Dismissed because no reply was needed: not a judgment on the draft. */
  noReply: Schema.Number,
  notSent: Schema.Number,
  /** Sent unedited over sent, sent edited and dismissed; `null` with none of those. */
  uneditedShare: Schema.NullOr(Schema.Number),
});
export type LearningMetric = typeof LearningMetric.Type;

export const LazosLearningView = Schema.Struct({
  file: LearningFile,
  /** Over the last 30 days. */
  metric: LearningMetric,
  /** The latest recall score when it fell below the one before. */
  recallDrop: Schema.NullOr(Schema.Struct({ from: RecallScore, to: RecallScore })),
});
export type LazosLearningView = typeof LazosLearningView.Type;

export const LazosLearningInput = Schema.Union([
  /** Approves a proposed rule (or a rejected one), with the person's own wording if given. */
  Schema.Struct({
    action: Schema.Literal("approve"),
    id: Schema.String,
    text: Schema.optional(Schema.String),
  }),
  Schema.Struct({ action: Schema.Literal("reject"), id: Schema.String }),
  Schema.Struct({ action: Schema.Literal("edit"), id: Schema.String, text: Schema.String }),
  /** A stale rule back in effect. */
  Schema.Struct({ action: Schema.Literal("revive"), id: Schema.String }),
  /** An approved or stale rule out of effect; it can be approved again. */
  Schema.Struct({ action: Schema.Literal("delete"), id: Schema.String }),
  Schema.Struct({
    action: Schema.Literal("setJob"),
    job: Schema.Literals(["tidy", "curator"]),
    enabled: Schema.Boolean,
  }),
  Schema.Struct({ action: Schema.Literal("runNow"), job: Schema.Literals(["tidy", "curator"]) }),
]);
export type LazosLearningInput = typeof LazosLearningInput.Type;

export class LazosLearningError extends Schema.TaggedError<LazosLearningError>()(
  "LazosLearningError",
  { message: Schema.String },
) {}
