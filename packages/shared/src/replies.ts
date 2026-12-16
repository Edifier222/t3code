/**
 * LazOS Replies: messages addressed to the user, each with a draft reply waiting for approval.
 * One JSON file that agents fill and the user resolves. Pure logic, shared by the server and
 * the clients.
 */
import { Option, Schema } from "effect";
import {
  LazosConfig,
  RepliesFile,
  Reply,
  ReplyInput,
  ReplyResolution,
  ReplySendReport,
  ReplySource,
  ReplyStatus,
} from "@t3tools/contracts";

export {
  ReplySource,
  ReplyTab,
  ReplyKind,
  ReplyStatus,
  ReplyFrom,
  Reply,
  RepliesFile,
  ReplyInput,
  ReplyAction,
  ReplyResolution,
  ReplySendReport,
  LazosGmailConfig,
  LazosSlackConfig,
  LazosConfig,
} from "@t3tools/contracts";

/** What a send (or a resolution) replaces; a reply's own content stays. */
type SendState =
  | "approvedAt"
  | "approvedBy"
  | "sendThreadId"
  | "sendStartedAt"
  | "sentMessageId"
  | "sentAt";
type ReplyState = SendState | "snoozedUntil" | "dismissReason" | "failReason" | "maybeSent";

function withoutState(reply: Reply): Omit<Reply, ReplyState> {
  const {
    approvedAt: _approvedAt,
    approvedBy: _approvedBy,
    sendThreadId: _thread,
    sendStartedAt: _started,
    sentMessageId: _message,
    sentAt: _sentAt,
    snoozedUntil: _until,
    dismissReason: _reason,
    failReason: _fail,
    maybeSent: _maybe,
    ...rest
  } = reply;
  return rest;
}

function stateOf(reply: Reply): Pick<Reply, ReplyState> {
  const keys: ReadonlyArray<ReplyState> = [
    "approvedAt",
    "approvedBy",
    "sendThreadId",
    "sendStartedAt",
    "sentMessageId",
    "sentAt",
    "snoozedUntil",
    "dismissReason",
    "failReason",
    "maybeSent",
  ];
  return Object.fromEntries(
    keys.flatMap((key) => (reply[key] === undefined ? [] : [[key, reply[key]]])),
  ) as Pick<Reply, ReplyState>;
}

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
  const { hat, why, remindIfNoReply, messageId, threadTs, replyAll, ...fields } = input;
  const fresh: Reply = {
    ...fields,
    ...(messageId === undefined ? {} : { messageId }),
    ...(threadTs === undefined ? {} : { threadTs }),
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
      return { ...base, status: "approved", approvedAt: now, approvedBy: "user" };
    case "retry":
      return reply.status === "failed"
        ? { ...base, status: "approved", approvedAt: now, approvedBy: "user" }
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

/** Gmail thread and message ids: anything else could smuggle text into the send brief. */
const GMAIL_ID = /^[A-Za-z0-9_-]+$/;
const SINGLE_ADDRESS = /^[^\s@,;<>"'()]+@[^\s@,;<>"'()]+$/;
/** Slack channel ids (DMs too) and message timestamps, for the same reason. */
const SLACK_CHANNEL = /^[A-Z0-9]+$/;
const SLACK_TS = /^\d+\.\d+$/;

/** Why the sender must not send this approved reply, or `null` when it may. */
export function sendRefusal(reply: Reply): string | null {
  if (reply.approvedBy !== "user") return "Approve it in Replies to send it.";
  switch (reply.source) {
    case "gmail":
      if (!GMAIL_ID.test(reply.sourceRef) || !GMAIL_ID.test(reply.messageId ?? ""))
        return "Its Gmail thread or message id is missing or malformed.";
      if (!SINGLE_ADDRESS.test(reply.from.address)) return "Its sender address is malformed.";
      return null;
    case "slack":
      if (!SLACK_CHANNEL.test(reply.sourceRef)) return "Its Slack channel id is malformed.";
      if (!SLACK_TS.test(reply.messageId ?? ""))
        return "Its Slack message timestamp is missing or malformed.";
      if (reply.threadTs !== undefined && !SLACK_TS.test(reply.threadTs))
        return "Its Slack thread timestamp is malformed.";
      return null;
  }
}

/**
 * The server takes an approved reply to send it: `sending` when it is safe to send, `failed` with
 * the reason when not, and `null` when it is not waiting to be sent.
 */
export function claimForSending(reply: Reply, threadId: string, now: string): Reply | null {
  if (reply.status !== "approved") return null;
  const refusal = sendRefusal(reply);
  if (refusal !== null) return failed(reply, refusal, now);
  return {
    ...reply,
    status: "sending",
    sendThreadId: threadId,
    sendStartedAt: now,
    updatedAt: now,
  };
}

function failed(reply: Reply, failReason: string, now: string): Reply {
  return { ...reply, status: "failed", failReason, updatedAt: now };
}

export function expireStaleSend(reply: Reply, now: string): Reply {
  if (reply.status !== "sending") return reply;
  const started = instant(reply.sendStartedAt ?? "");
  return Number.isNaN(started) || instant(now) - started >= SEND_REPORT_TIMEOUT_MS
    ? {
        ...failed(reply, "The send step didn't report back", now),
        ...(reply.source === "slack" ? { maybeSent: true } : {}),
      }
    : reply;
}

const normalizeBody = (text: string) => text.replace(/\r/g, "").replace(/\s+/g, " ").trim();

/**
 * Gmail may add the signature and the quoted original after the text, so what was sent only has
 * to start with the approved draft. Slack sends read nothing back: the report must name the
 * reply's own channel and thread, and exactly the approved text. A late report still counts: the
 * message did go out.
 */
export function recordSendReport(reply: Reply, report: ReplySendReport, now: string): Reply {
  const service = reply.source === "slack" ? "Slack" : "Gmail";
  if (report.error !== undefined && report.error.trim() !== "")
    return reply.status === "sending" ? failed(reply, report.error.trim(), now) : reply;
  if (report.sentBody === undefined)
    return failed(reply, `The send step didn't report what ${service} sent`, now);
  if (reply.source === "slack") {
    if (report.channelId !== reply.sourceRef)
      return failed(reply, "Slack posted it in a different conversation than the reply's", now);
    if (report.threadTs !== reply.threadTs)
      return failed(
        reply,
        reply.threadTs === undefined
          ? "Slack posted it in a thread instead of the conversation"
          : "Slack posted it outside the reply's thread",
        now,
      );
    if (!SLACK_TS.test(report.sentMessageId ?? ""))
      return failed(reply, "The send step didn't report the Slack message it posted", now);
  }
  const sent = normalizeBody(report.sentBody);
  const draft = normalizeBody(reply.draft);
  if (reply.source === "slack" ? sent !== draft : !sent.startsWith(draft))
    return failed(reply, `What ${service} sent doesn't match the approved text`, now);
  const { failReason: _fail, maybeSent: _maybe, ...rest } = reply;
  return {
    ...rest,
    status: "sent",
    ...(report.sentMessageId === undefined ? {} : { sentMessageId: report.sentMessageId }),
    sentAt: now,
    updatedAt: now,
  };
}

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

/** A source's replies are sent only while its setup is enabled. */
export const sendingReady = (config: LazosConfig | null, source: ReplySource) =>
  config?.[source]?.enabled === true;
