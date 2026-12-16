/**
 * LazOS Replies: messages addressed to the user, each with a draft reply waiting for approval.
 * One JSON file that agents fill and the user resolves. Pure logic, shared by the server and
 * the clients.
 */
import { Option, Schema } from "effect";

export const ReplySource = Schema.Literals(["gmail", "slack"]);
export type ReplySource = typeof ReplySource.Type;

/** Who it is from: other teams, the user's own team, vendors, or anyone else. */
export const ReplyTab = Schema.Literals(["teams", "team", "vendors", "other"]);
export type ReplyTab = typeof ReplyTab.Type;

/** `fyi` needs no reply and is shown bundled apart from the replies. */
export const ReplyKind = Schema.Literals(["reply", "fyi"]);
export type ReplyKind = typeof ReplyKind.Type;

export const ReplyStatus = Schema.Literals(["open", "approved", "sent", "dismissed", "snoozed"]);
export type ReplyStatus = typeof ReplyStatus.Type;

export const ReplyFrom = Schema.Struct({ name: Schema.String, address: Schema.String });

export const Reply = Schema.Struct({
  id: Schema.String,
  source: ReplySource,
  /** The Gmail thread or Slack message the reply answers. */
  sourceRef: Schema.String,
  from: ReplyFrom,
  /** A Slack channel or DM, or the sender's company. */
  where: Schema.String,
  receivedAt: Schema.String,
  tab: ReplyTab,
  kind: ReplyKind,
  hat: Schema.optionalKey(Schema.String),
  /** What they want, in one line. */
  wants: Schema.String,
  body: Schema.String,
  draft: Schema.String,
  why: Schema.Array(Schema.String),
  remindIfNoReply: Schema.Boolean,
  status: ReplyStatus,
  snoozedUntil: Schema.optionalKey(Schema.String),
  dismissReason: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type Reply = typeof Reply.Type;

export const RepliesFile = Schema.Struct({
  version: Schema.Literal(1),
  replies: Schema.Record(Schema.String, Reply),
});
export type RepliesFile = typeof RepliesFile.Type;

const decodeRepliesFile = Schema.decodeUnknownOption(Schema.fromJsonString(RepliesFile));

export const REPLIES_FILE_NAME = "replies.json";

export const emptyReplies = (): RepliesFile => ({ version: 1, replies: {} });

/** A file that does not parse is kept on disk untouched; callers refuse to overwrite it. */
export function parseRepliesFile(contents: string): RepliesFile | null {
  if (contents.trim() === "") return emptyReplies();
  return Option.getOrNull(decodeRepliesFile(contents));
}

export function serializeRepliesFile(file: RepliesFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** Agents write times with any offset, so they are compared as instants, not as text. */
const instant = (iso: string) => Date.parse(iso);

export function isTimestamp(value: string): boolean {
  return !Number.isNaN(instant(value));
}

/** A snooze ends on its own once its time passes; nothing rewrites the file for it. */
export function effectiveStatus(reply: Reply, now: string): ReplyStatus {
  if (reply.status !== "snoozed") return reply.status;
  const until = instant(reply.snoozedUntil ?? "");
  return Number.isNaN(until) || until <= instant(now) ? "open" : "snoozed";
}

/** Newest first. */
export function repliesWithStatus(
  file: RepliesFile,
  status: ReplyStatus,
  now: string,
): ReadonlyArray<Reply> {
  return Object.values(file.replies)
    .filter((reply) => effectiveStatus(reply, now) === status)
    .sort((a, b) => (instant(b.receivedAt) || 0) - (instant(a.receivedAt) || 0));
}

export const REPLY_VIEWS = ["all", "teams", "team", "vendors", "fyi"] as const;
export type ReplyView = (typeof REPLY_VIEWS)[number];

/** `all` holds every reply but no FYI; `fyi` holds only FYI. */
export function inView(reply: Reply, view: ReplyView): boolean {
  if (view === "fyi") return reply.kind === "fyi";
  return reply.kind === "reply" && (view === "all" || reply.tab === view);
}

export function viewCounts(open: ReadonlyArray<Reply>): Record<ReplyView, number> {
  return Object.fromEntries(
    REPLY_VIEWS.map((view) => [view, open.filter((reply) => inView(reply, view)).length]),
  ) as Record<ReplyView, number>;
}

/** What an agent supplies for a reply; status and timestamps are the file's own. */
export const ReplyInput = Schema.Struct({
  id: Schema.String,
  source: ReplySource,
  sourceRef: Schema.String,
  from: ReplyFrom,
  where: Schema.String,
  receivedAt: Schema.String,
  tab: ReplyTab,
  kind: ReplyKind,
  hat: Schema.optional(Schema.String),
  wants: Schema.String,
  body: Schema.String,
  draft: Schema.String,
  why: Schema.optional(Schema.Array(Schema.String)),
  remindIfNoReply: Schema.optional(Schema.Boolean),
});
export type ReplyInput = typeof ReplyInput.Type;

/**
 * A known reply keeps the user's status and draft, so a re-run never undoes their word. A newer
 * message from the sender (a later `receivedAt`) replaces it and opens it again.
 */
export function upsertReply(existing: Reply | undefined, input: ReplyInput, now: string): Reply {
  const { hat, why, remindIfNoReply, ...fields } = input;
  const fresh: Reply = {
    ...fields,
    ...(hat === undefined ? {} : { hat }),
    why: why ?? [],
    remindIfNoReply: remindIfNoReply ?? false,
    status: "open",
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  if (existing === undefined || instant(input.receivedAt) > instant(existing.receivedAt))
    return fresh;
  const { status, snoozedUntil, dismissReason, draft, remindIfNoReply: remind } = existing;
  return {
    ...fresh,
    status,
    draft,
    remindIfNoReply: remind,
    ...(snoozedUntil === undefined ? {} : { snoozedUntil }),
    ...(dismissReason === undefined ? {} : { dismissReason }),
  };
}

export const ReplyAction = Schema.Literals(["approve", "dismiss", "snooze", "reopen", "edit"]);
export type ReplyAction = typeof ReplyAction.Type;

export const ReplyResolution = Schema.Struct({
  action: ReplyAction,
  /** The draft as the user left it (approve, edit). */
  draft: Schema.optional(Schema.String),
  /** Required to snooze. */
  snoozedUntil: Schema.optional(Schema.String),
  dismissReason: Schema.optional(Schema.String),
  remindIfNoReply: Schema.optional(Schema.Boolean),
});
export type ReplyResolution = typeof ReplyResolution.Type;

/** `null` when the resolution is incomplete (a snooze without a valid time). */
export function resolveReply(reply: Reply, resolution: ReplyResolution, now: string): Reply | null {
  const { snoozedUntil: _until, dismissReason: _reason, ...rest } = reply;
  const base: Reply = {
    ...rest,
    ...(resolution.draft === undefined ? {} : { draft: resolution.draft }),
    ...(resolution.remindIfNoReply === undefined
      ? {}
      : { remindIfNoReply: resolution.remindIfNoReply }),
    updatedAt: now,
  };
  switch (resolution.action) {
    case "approve":
      return { ...base, status: "approved" };
    case "dismiss":
      return {
        ...base,
        status: "dismissed",
        ...(resolution.dismissReason ? { dismissReason: resolution.dismissReason } : {}),
      };
    case "snooze":
      return resolution.snoozedUntil && isTimestamp(resolution.snoozedUntil)
        ? { ...base, status: "snoozed", snoozedUntil: resolution.snoozedUntil }
        : null;
    case "reopen":
      return { ...base, status: "open" };
    case "edit":
      return {
        ...base,
        status: reply.status,
        ...(reply.snoozedUntil === undefined ? {} : { snoozedUntil: reply.snoozedUntil }),
        ...(reply.dismissReason === undefined ? {} : { dismissReason: reply.dismissReason }),
      };
  }
}
