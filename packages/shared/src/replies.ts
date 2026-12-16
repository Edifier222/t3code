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

/**
 * `approved` waits for the server to claim it; `sending` has a send thread running; `failed` keeps
 * the reason until the user retries or reopens it.
 */
export const ReplyStatus = Schema.Literals([
  "open",
  "approved",
  "sending",
  "sent",
  "failed",
  "dismissed",
  "snoozed",
]);
export type ReplyStatus = typeof ReplyStatus.Type;

export const ReplyFrom = Schema.Struct({ name: Schema.String, address: Schema.String });

export const Reply = Schema.Struct({
  id: Schema.String,
  source: ReplySource,
  /** The Gmail thread or Slack message the reply answers. */
  sourceRef: Schema.String,
  /** The Gmail message to reply to. */
  messageId: Schema.optionalKey(Schema.String),
  replyAll: Schema.optionalKey(Schema.Boolean),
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
  approvedAt: Schema.optionalKey(Schema.String),
  /** The thread the server started to send it. */
  sendThreadId: Schema.optionalKey(Schema.String),
  sendStartedAt: Schema.optionalKey(Schema.String),
  sentMessageId: Schema.optionalKey(Schema.String),
  sentAt: Schema.optionalKey(Schema.String),
  failReason: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type Reply = typeof Reply.Type;

/** What a send (or a resolution) replaces; a reply's own content stays. */
type SendState = "approvedAt" | "sendThreadId" | "sendStartedAt" | "sentMessageId" | "sentAt";
type ReplyState = SendState | "snoozedUntil" | "dismissReason" | "failReason";

function withoutState(reply: Reply): Omit<Reply, ReplyState> {
  const {
    approvedAt: _approvedAt,
    sendThreadId: _thread,
    sendStartedAt: _started,
    sentMessageId: _message,
    sentAt: _sentAt,
    snoozedUntil: _until,
    dismissReason: _reason,
    failReason: _fail,
    ...rest
  } = reply;
  return rest;
}

function stateOf(reply: Reply): Pick<Reply, ReplyState> {
  const keys: ReadonlyArray<ReplyState> = [
    "approvedAt",
    "sendThreadId",
    "sendStartedAt",
    "sentMessageId",
    "sentAt",
    "snoozedUntil",
    "dismissReason",
    "failReason",
  ];
  return Object.fromEntries(
    keys.flatMap((key) => (reply[key] === undefined ? [] : [[key, reply[key]]])),
  ) as Pick<Reply, ReplyState>;
}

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
  messageId: Schema.optional(Schema.String),
  replyAll: Schema.optional(Schema.Boolean),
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

/** A send in flight: nothing an agent writes may change it. */
export const isSendInFlight = (reply: Reply) =>
  reply.status === "approved" || reply.status === "sending";

/**
 * A known reply keeps the user's status and draft, so a re-run never undoes their word. A newer
 * message from the sender (a later `receivedAt`) replaces it and opens it again, unless a send is
 * in flight: that one is left alone until it is sent or fails.
 */
export function upsertReply(existing: Reply | undefined, input: ReplyInput, now: string): Reply {
  if (existing !== undefined && isSendInFlight(existing)) return existing;
  const { hat, why, remindIfNoReply, messageId, replyAll, ...fields } = input;
  const fresh: Reply = {
    ...fields,
    ...(messageId === undefined ? {} : { messageId }),
    ...(replyAll === undefined ? {} : { replyAll }),
    ...(hat === undefined ? {} : { hat }),
    why: why ?? [],
    remindIfNoReply: remindIfNoReply ?? false,
    status: "open",
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  if (existing === undefined || instant(input.receivedAt) > instant(existing.receivedAt))
    return fresh;
  return {
    ...fresh,
    ...stateOf(existing),
    status: existing.status,
    draft: existing.draft,
    remindIfNoReply: existing.remindIfNoReply,
  };
}

/**
 * `answered` records a reply the user sent outside LazOS; `retry` sends a failed one again.
 */
export const ReplyAction = Schema.Literals([
  "approve",
  "dismiss",
  "snooze",
  "reopen",
  "edit",
  "answered",
  "retry",
]);
export type ReplyAction = typeof ReplyAction.Type;

export const ReplyResolution = Schema.Struct({
  action: ReplyAction,
  /** The draft as the user left it (approve, edit, retry). */
  draft: Schema.optional(Schema.String),
  /** Required to snooze. */
  snoozedUntil: Schema.optional(Schema.String),
  dismissReason: Schema.optional(Schema.String),
  remindIfNoReply: Schema.optional(Schema.Boolean),
});
export type ReplyResolution = typeof ReplyResolution.Type;

/** The new reply, or why the resolution is refused. */
export function resolveReply(
  reply: Reply,
  resolution: ReplyResolution,
  now: string,
): Reply | string {
  if (reply.status === "sending")
    return "This reply is being sent now. Wait for it to be sent or to fail.";
  const base: Reply = {
    ...withoutState(reply),
    ...(resolution.draft === undefined ? {} : { draft: resolution.draft }),
    ...(resolution.remindIfNoReply === undefined
      ? {}
      : { remindIfNoReply: resolution.remindIfNoReply }),
    status: reply.status,
    updatedAt: now,
  };
  switch (resolution.action) {
    case "approve":
      return { ...base, status: "approved", approvedAt: now };
    case "retry":
      return reply.status === "failed"
        ? { ...base, status: "approved", approvedAt: now }
        : "Only a reply that failed to send can be retried.";
    case "answered":
      return { ...base, status: "sent", sentAt: now };
    case "dismiss":
      return {
        ...base,
        status: "dismissed",
        ...(resolution.dismissReason ? { dismissReason: resolution.dismissReason } : {}),
      };
    case "snooze":
      return resolution.snoozedUntil && isTimestamp(resolution.snoozedUntil)
        ? { ...base, status: "snoozed", snoozedUntil: resolution.snoozedUntil }
        : "Snoozing needs `snoozedUntil` as an ISO 8601 time.";
    case "reopen":
      return { ...base, status: "open" };
    case "edit":
      return { ...base, ...stateOf(reply) };
  }
}

/** Sends that never report back (the thread died or was stopped) fail after this long. */
export const SEND_REPORT_TIMEOUT_MS = 15 * 60_000;

/** The server takes an approved reply to send it; `null` if it is not waiting to be sent. */
export function claimForSending(reply: Reply, threadId: string, now: string): Reply | null {
  if (reply.status !== "approved") return null;
  return {
    ...reply,
    status: "sending",
    sendThreadId: threadId,
    sendStartedAt: now,
    updatedAt: now,
  };
}

const failed = (reply: Reply, failReason: string, now: string): Reply => ({
  ...reply,
  status: "failed",
  failReason,
  updatedAt: now,
});

export function expireStaleSend(reply: Reply, now: string): Reply {
  if (reply.status !== "sending") return reply;
  const started = instant(reply.sendStartedAt ?? "");
  return Number.isNaN(started) || instant(now) - started >= SEND_REPORT_TIMEOUT_MS
    ? failed(reply, "The send step didn't report back", now)
    : reply;
}

export const ReplySendReport = Schema.Struct({
  sentMessageId: Schema.optional(Schema.String),
  /** The plain-text body of the sent message, as Gmail returns it. */
  sentBody: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});
export type ReplySendReport = typeof ReplySendReport.Type;

const normalizeBody = (text: string) => text.replace(/\r/g, "").replace(/\s+/g, " ").trim();

/**
 * Gmail may add the signature and the quoted original after the text, so what was sent only has
 * to start with the approved draft. A late report still counts: the message did go out.
 */
export function recordSendReport(reply: Reply, report: ReplySendReport, now: string): Reply {
  if (report.error !== undefined && report.error.trim() !== "")
    return reply.status === "sending" ? failed(reply, report.error.trim(), now) : reply;
  if (report.sentBody === undefined)
    return failed(reply, "The send step didn't report what Gmail sent", now);
  if (!normalizeBody(report.sentBody).startsWith(normalizeBody(reply.draft)))
    return failed(reply, "What Gmail sent doesn't match the approved text", now);
  const { failReason: _fail, ...rest } = reply;
  return {
    ...rest,
    status: "sent",
    ...(report.sentMessageId === undefined ? {} : { sentMessageId: report.sentMessageId }),
    sentAt: now,
    updatedAt: now,
  };
}

/** `<lazosDir>/config.json`: how LazOS reaches the person's mail. */
export const LazosGmailConfig = Schema.Struct({
  enabled: Schema.Boolean,
  projectId: Schema.String,
  /** The provider instance (Claude Code, with the Gmail connector) both tasks run on. */
  instanceId: Schema.String,
  draftModel: Schema.String,
  sendModel: Schema.String,
  scheduledTaskId: Schema.optionalKey(Schema.String),
  intervalMinutes: Schema.Number,
});
export type LazosGmailConfig = typeof LazosGmailConfig.Type;

export const LazosConfig = Schema.Struct({
  version: Schema.Literal(1),
  gmail: Schema.optionalKey(LazosGmailConfig),
});
export type LazosConfig = typeof LazosConfig.Type;

export const LAZOS_CONFIG_FILE_NAME = "config.json";
export const ABOUT_ME_FILE_NAME = "about-me.md";

const decodeLazosConfig = Schema.decodeUnknownOption(Schema.fromJsonString(LazosConfig));

/** A missing file is no config; one that does not parse is `null`, and callers keep it on disk. */
export function parseLazosConfig(contents: string): LazosConfig | null {
  if (contents.trim() === "") return { version: 1 };
  return Option.getOrNull(decodeLazosConfig(contents));
}

export function serializeLazosConfig(config: LazosConfig): string {
  return `${JSON.stringify(config, null, 2)}\n`;
}

/** Sending runs only with an enabled Gmail setup. */
export const gmailSendingReady = (config: LazosConfig | null) => config?.gmail?.enabled === true;
