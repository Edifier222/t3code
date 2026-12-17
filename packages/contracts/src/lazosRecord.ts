/**
 * The LazOS Record on the wire: one chronological list of everything finished, read from Replies,
 * Today, Projects, the Board and Ask. Only impact lines, proposals for them and saved reports
 * are stored; the list itself is derived on every read. The rules live in `@t3tools/shared/lazosRecord`.
 */
import * as Schema from "effect/Schema";

import { TodayHat } from "./lazosToday.ts";

export const RecordKind = Schema.Literals([
  "reply",
  "todo",
  "project",
  "problem",
  "card",
  "errand",
  "answer",
]);
export type RecordKind = typeof RecordKind.Type;

/** The person's one line on what changed because of an item. */
export const ImpactLine = Schema.Struct({
  text: Schema.String,
  /** `me`, or the agent thread whose proposal the person accepted. */
  by: Schema.String,
  at: Schema.String,
});
export type ImpactLine = typeof ImpactLine.Type;

export const ImpactProposal = Schema.Struct({
  /** The Record item's key; one proposal per item, so a dismissed one never comes back. */
  itemKey: Schema.String,
  text: Schema.String,
  why: Schema.String,
  proposedBy: Schema.String,
  /** The kind of agent that proposed it (its T3 project), which the daily cap counts by. */
  agent: Schema.optionalKey(Schema.String),
  at: Schema.String,
  state: Schema.Literals(["proposed", "accepted", "dismissed"]),
  decidedAt: Schema.optionalKey(Schema.String),
});
export type ImpactProposal = typeof ImpactProposal.Type;

export const RecordFile = Schema.Struct({
  version: Schema.Literal(1),
  /** By item key; kept when the item reopens, so finishing it again brings the line back. */
  impacts: Schema.Record(Schema.String, ImpactLine),
  proposals: Schema.Record(Schema.String, ImpactProposal),
});
export type RecordFile = typeof RecordFile.Type;

export const RecordItem = Schema.Struct({
  /** `<kind>:<id in its own file>`. */
  key: Schema.String,
  kind: RecordKind,
  title: Schema.String,
  hat: Schema.optionalKey(Schema.String),
  /** When it finished (ISO). */
  at: Schema.String,
  /** The server's local day of `at`, `YYYY-MM-DD`: every client groups by the same day. */
  day: Schema.String,
  /** A short fact about it, such as who it went to. */
  detail: Schema.optionalKey(Schema.String),
  /** Built on SOPs: shown to the person here, but never put in a report's text. */
  private: Schema.optionalKey(Schema.Boolean),
  impact: Schema.optionalKey(ImpactLine),
  /** An agent's proposed impact line, waiting for the person. */
  proposal: Schema.optionalKey(ImpactProposal),
});
export type RecordItem = typeof RecordItem.Type;

export const SavedReport = Schema.Struct({
  /** The file name under `reports/`, `*.md`. */
  name: Schema.String,
  savedAt: Schema.String,
  bytes: Schema.Number,
});
export type SavedReport = typeof SavedReport.Type;

export const RecordView = Schema.Struct({
  /** The server's local day. */
  today: Schema.String,
  /** Newest first; at most `RECORD_LIMITS.shown`. */
  items: Schema.Array(RecordItem),
  /** More finished items exist than are shown. */
  truncated: Schema.Boolean,
  hats: Schema.Array(TodayHat),
  reports: Schema.Array(SavedReport),
  /** Sources that couldn't be read, so the list may be missing their items. */
  unreadable: Schema.Array(Schema.String),
});
export type RecordView = typeof RecordView.Type;

/** What a report covers: finished items from `from` to `to` inclusive, `YYYY-MM-DD`. */
export const ReportRequest = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  /** One Hat id, or empty for all. */
  hat: Schema.optional(Schema.String),
  /** Empty or absent means every kind. */
  kinds: Schema.optional(Schema.Array(RecordKind)),
});
export type ReportRequest = typeof ReportRequest.Type;

/** Either a new report built from the Record, or one the person saved. */
export const ReportQuery = Schema.Union([ReportRequest, Schema.Struct({ name: Schema.String })]);
export type ReportQuery = typeof ReportQuery.Type;

export const ReportResult = Schema.Struct({
  markdown: Schema.String,
  /** Items the report covers. */
  count: Schema.Number,
});
export type ReportResult = typeof ReportResult.Type;

/** The person's decisions; each way in has a way out. */
export const RecordResolution = Schema.Union([
  /** An empty `text` clears the line. */
  Schema.Struct({ action: Schema.Literal("impact"), key: Schema.String, text: Schema.String }),
  Schema.Struct({
    action: Schema.Literals(["accept", "dismiss", "restore"]),
    key: Schema.String,
  }),
  /** Builds the report from the Record now and saves it under `reports/`. */
  Schema.Struct({ action: Schema.Literal("report-save"), request: ReportRequest }),
  Schema.Struct({ action: Schema.Literal("report-delete"), name: Schema.String }),
]);
export type RecordResolution = typeof RecordResolution.Type;

/** What an agent may propose: an impact line for one finished item. */
export const ImpactProposalInput = Schema.Struct({
  itemKey: Schema.String,
  text: Schema.String,
  why: Schema.String,
});
export type ImpactProposalInput = typeof ImpactProposalInput.Type;

export class LazosRecordError extends Schema.TaggedError<LazosRecordError>()("LazosRecordError", {
  message: Schema.String,
}) {}
