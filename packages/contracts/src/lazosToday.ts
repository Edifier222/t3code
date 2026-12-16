/**
 * LazOS Today on the wire: To-dos, Follow-ups and today's meetings, each wearing one of the
 * person's Hats. Agents only propose items; the person accepts or dismisses each. The rules over
 * them live in `@t3tools/shared/lazosToday`.
 */
import * as Schema from "effect/Schema";

import { SignalParty, SignalSource } from "./lazosBrain.ts";

/** A role the person acts in. The file holds the person's own list; ids are what items carry. */
export const TodayHat = Schema.Struct({ id: Schema.String, label: Schema.String });
export type TodayHat = typeof TodayHat.Type;

export const TodayKind = Schema.Literals(["todo", "follow-up"]);
export type TodayKind = typeof TodayKind.Type;

/** `proposed` waits for the person; only their accept makes it `open`. */
export const TodayStatus = Schema.Literals(["proposed", "open", "done", "snoozed", "dismissed"]);
export type TodayStatus = typeof TodayStatus.Type;

/** A Follow-up's direction: the person owes it, or it is owed to them. */
export const TodayOwes = Schema.Literals(["me", "them"]);
export type TodayOwes = typeof TodayOwes.Type;

/** Rough effort, as 2, 15 or 60 minutes. */
export const TodayMinutes = Schema.Literals([2, 15, 60]);
export type TodayMinutes = typeof TodayMinutes.Type;

export const TodaySourceRef = Schema.Struct({
  source: SignalSource,
  /** The source's own id: a Granola meeting, a Calendar event, a Gmail thread. */
  ref: Schema.String,
});
export type TodaySourceRef = typeof TodaySourceRef.Type;

export const TodayItem = Schema.Struct({
  id: Schema.String,
  kind: TodayKind,
  title: Schema.String,
  hat: Schema.optionalKey(Schema.String),
  status: TodayStatus,
  /** `YYYY-MM-DD`. */
  due: Schema.optionalKey(Schema.String),
  minutes: Schema.optionalKey(TodayMinutes),
  /** Follow-ups: who it is with, and which way it runs. */
  person: Schema.optionalKey(SignalParty),
  owes: Schema.optionalKey(TodayOwes),
  source: Schema.optionalKey(TodaySourceRef),
  /** The proposer's reason in one line, citing its source. */
  why: Schema.optionalKey(Schema.String),
  /** An agent proposed it; the person added the rest. */
  inferred: Schema.Boolean,
  proposedBy: Schema.optionalKey(Schema.String),
  /** Brain entities its hard keys point at. */
  brainLinks: Schema.optionalKey(Schema.Array(Schema.String)),
  acceptedAt: Schema.optionalKey(Schema.String),
  doneAt: Schema.optionalKey(Schema.String),
  snoozedUntil: Schema.optionalKey(Schema.String),
  dismissedAt: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type TodayItem = typeof TodayItem.Type;

export const TodayMeeting = Schema.Struct({
  /** The Calendar event id. */
  id: Schema.String,
  title: Schema.String,
  /** ISO times with an offset. */
  startsAt: Schema.String,
  endsAt: Schema.optionalKey(Schema.String),
  attendees: Schema.Array(Schema.String),
  hat: Schema.optionalKey(Schema.String),
  /** The Granola meeting with notes from last time, when there is one. */
  granolaId: Schema.optionalKey(Schema.String),
});
export type TodayMeeting = typeof TodayMeeting.Type;

export const TodayMeetings = Schema.Struct({
  /** The day they are for, `YYYY-MM-DD`. */
  date: Schema.String,
  /** When the look-around read them. */
  readAt: Schema.String,
  list: Schema.Array(TodayMeeting),
});
export type TodayMeetings = typeof TodayMeetings.Type;

export const TodayFile = Schema.Struct({
  version: Schema.Literal(1),
  hats: Schema.Array(TodayHat),
  items: Schema.Record(Schema.String, TodayItem),
  meetings: Schema.optionalKey(TodayMeetings),
});
export type TodayFile = typeof TodayFile.Type;

/** What an agent proposes. `key` is stable per promise or request, so a re-run never repeats one. */
export const TodayProposalInput = Schema.Struct({
  key: Schema.String,
  kind: TodayKind,
  title: Schema.String,
  hat: Schema.optional(Schema.String),
  due: Schema.optional(Schema.String),
  minutes: Schema.optional(TodayMinutes),
  person: Schema.optional(SignalParty),
  owes: Schema.optional(TodayOwes),
  source: Schema.optional(TodaySourceRef),
  /** Hard keys such as `email:a@b.com` or `jira:ABC-1`, linked to the Brain on arrival. */
  links: Schema.optional(Schema.Array(Schema.String)),
  why: Schema.String,
});
export type TodayProposalInput = typeof TodayProposalInput.Type;

/** The person's decisions; each way in has a way out. */
export const TodayResolution = Schema.Union([
  Schema.Struct({
    action: Schema.Literals(["accept", "dismiss", "restore", "done", "undo", "unsnooze"]),
    id: Schema.String,
  }),
  Schema.Struct({ action: Schema.Literal("snooze"), id: Schema.String, until: Schema.String }),
  /** `hat` or `due` as an empty string clears it. */
  Schema.Struct({
    action: Schema.Literal("edit"),
    id: Schema.String,
    title: Schema.optional(Schema.String),
    hat: Schema.optional(Schema.String),
    due: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    action: Schema.Literal("add"),
    kind: TodayKind,
    title: Schema.String,
    hat: Schema.optional(Schema.String),
    due: Schema.optional(Schema.String),
  }),
]);
export type TodayResolution = typeof TodayResolution.Type;

export class LazosTodayError extends Schema.TaggedError<LazosTodayError>()("LazosTodayError", {
  message: Schema.String,
}) {}
