/**
 * The LazOS chief of staff on the wire: one feed on Home of what it noticed, what it recommends
 * and what it already did. What it does alone stays inside LazOS (To-dos, Board cards, Project
 * status lines, prep notes), and each one carries an Undo. The rules live in
 * `@t3tools/shared/lazosChief`.
 */
import * as Schema from "effect/Schema";

import { TodayProposalInput } from "./lazosToday.ts";

/** `digest`: the day's entries past the daily cap, folded into one line. */
export const ChiefEntryKind = Schema.Literals(["noticed", "recommend", "did", "digest"]);
export type ChiefEntryKind = typeof ChiefEntryKind.Type;

/** Something the chief can do without asking, because it never leaves LazOS. */
export const ChiefAction = Schema.Union([
  /** An open To-do or Follow-up, not a proposal. */
  Schema.Struct({ type: Schema.Literal("todo"), todo: TodayProposalInput }),
  /** A Board card; `start` puts it in To do, which starts an investigation chat. */
  Schema.Struct({
    type: Schema.Literal("card"),
    title: Schema.String,
    details: Schema.String,
    /** The T3 project the card's agents work in. */
    projectId: Schema.String,
    kind: Schema.optionalKey(Schema.Literals(["eng", "pm"])),
    priority: Schema.optionalKey(Schema.Literals(["high", "normal", "low"])),
    start: Schema.optionalKey(Schema.Boolean),
    /** The model the card's agents use; the server fills it from the chief's thread. */
    agent: Schema.optionalKey(Schema.Struct({ instanceId: Schema.String, model: Schema.String })),
  }),
  /** A Project's one status line; `projectId` is its Brain id, `project:<slug>`. */
  Schema.Struct({ type: Schema.Literal("status"), projectId: Schema.String, text: Schema.String }),
  /** A prep doc or note, saved as Markdown under the LazOS folder. */
  Schema.Struct({ type: Schema.Literal("note"), title: Schema.String, markdown: Schema.String }),
]);
export type ChiefAction = typeof ChiefAction.Type;

/** How to take back what an action did. */
export const ChiefUndo = Schema.Union([
  Schema.Struct({ type: Schema.Literal("todo"), itemId: Schema.String }),
  Schema.Struct({ type: Schema.Literal("card"), cardId: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("status"),
    projectId: Schema.String,
    previous: Schema.optionalKey(Schema.String),
    /** What the chief set; Undo runs only while the status still says this. */
    text: Schema.String,
  }),
  Schema.Struct({ type: Schema.Literal("note"), path: Schema.String }),
]);
export type ChiefUndo = typeof ChiefUndo.Type;

export const ChiefEntryState = Schema.Literals(["open", "done", "dismissed", "undone"]);
export type ChiefEntryState = typeof ChiefEntryState.Type;

export const ChiefEntry = Schema.Struct({
  id: Schema.String,
  /** Stable per finding, so a later run never repeats one. */
  key: Schema.String,
  kind: ChiefEntryKind,
  title: Schema.String,
  detail: Schema.optionalKey(Schema.String),
  /** An `https://` URL or an app route such as `/board`. */
  link: Schema.optionalKey(Schema.String),
  /** The local day it was written, `YYYY-MM-DD`; the daily cap counts by it. */
  day: Schema.String,
  at: Schema.String,
  state: ChiefEntryState,
  /** A recommendation's "Do it". */
  action: Schema.optionalKey(ChiefAction),
  /** Set once the action ran: what Undo takes back. */
  undo: Schema.optionalKey(ChiefUndo),
  decidedAt: Schema.optionalKey(Schema.String),
  /** A digest: how many entries it folded, and the first titles. */
  folded: Schema.optionalKey(Schema.Number),
  titles: Schema.optionalKey(Schema.Array(Schema.String)),
  /**
   * Who posted it, stamped by the server from the calling thread: `chat` is work the person handed
   * the chief in its chat. Missing on older entries, which count as the chief's own.
   */
  origin: Schema.optionalKey(Schema.Literals(["chief", "chat"])),
});
export type ChiefEntry = typeof ChiefEntry.Type;

export const ChiefFile = Schema.Struct({
  version: Schema.Literal(1),
  entries: Schema.Record(Schema.String, ChiefEntry),
});
export type ChiefFile = typeof ChiefFile.Type;
export type ChiefEntryOrigin = NonNullable<ChiefEntry["origin"]>;

/** What Home shows: recent entries, newest first. */
export const ChiefFeed = Schema.Struct({
  today: Schema.String,
  entries: Schema.Array(ChiefEntry),
});
export type ChiefFeed = typeof ChiefFeed.Type;

/** What the chief posts: a finding, or a recommendation with the action "Do it" runs. */
export const ChiefPostInput = Schema.Struct({
  kind: Schema.Literals(["noticed", "recommend"]),
  key: Schema.String,
  title: Schema.String,
  detail: Schema.optional(Schema.String),
  link: Schema.optional(Schema.String),
  action: Schema.optional(ChiefAction),
});
export type ChiefPostInput = typeof ChiefPostInput.Type;

/** What the chief does at once; Home shows it under "Already did" with Undo. */
export const ChiefActInput = Schema.Struct({
  key: Schema.String,
  title: Schema.String,
  detail: Schema.optional(Schema.String),
  link: Schema.optional(Schema.String),
  action: ChiefAction,
});
export type ChiefActInput = typeof ChiefActInput.Type;

/** The person's decisions; each way in has a way out. */
export const ChiefResolution = Schema.Struct({
  action: Schema.Literals(["do", "dismiss", "restore", "undo"]),
  id: Schema.String,
});
export type ChiefResolution = typeof ChiefResolution.Type;

export const LazosChiefChatOpenInput = Schema.Struct({
  /** Start a new chief of staff chat and unpin the old one. */
  fresh: Schema.optional(Schema.Boolean),
});
export type LazosChiefChatOpenInput = typeof LazosChiefChatOpenInput.Type;

export const LazosChiefChatOpenResult = Schema.Struct({
  projectId: Schema.String,
  threadId: Schema.String,
});
export type LazosChiefChatOpenResult = typeof LazosChiefChatOpenResult.Type;

export class LazosChiefError extends Schema.TaggedError<LazosChiefError>()("LazosChiefError", {
  message: Schema.String,
}) {}
