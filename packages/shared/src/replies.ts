/**
 * LazOS Replies: messages addressed to the user, each with a draft reply waiting for approval.
 * One JSON file that agents fill and the user resolves. Pure logic, shared by the server and
 * the clients.
 */
import { Option, Schema } from "effect";
import {
  LazosConfig,
  type LazosSetupRun,
  RepliesFile,
  Reply,
  ReplyInput,
  ReplyPolishing,
  ReplyPolishRequest,
  ReplyResolution,
  ReplySendReport,
  ReplySource,
  ReplyStatus,
} from "@t3tools/contracts";

export {
  ReplySource,
  ReplyTab,
  ReplyKind,
  ReplySort,
  ReplyPolishMode,
  ReplyPolishRequest,
  ReplyPolishing,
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
  LazosSetupCheck,
  LazosSetupRun,
} from "@t3tools/contracts";

/** What a send (or a resolution) replaces; a reply's own content stays. */
type SendState =
  | "approvedAt"
  | "approvedBy"
  | "sendThreadId"
  | "sendStartedAt"
  | "sentMessageId"
  | "sentAt"
  | "saveAsDraft"
  | "savedAsDraft"
  | "sentRef";
type ReplyState =
  | SendState
  | "snoozedUntil"
  | "dismissReason"
  | "failReason"
  | "maybeSent"
  | "polishing";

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
    saveAsDraft: _asDraft,
    savedAsDraft: _savedAsDraft,
    polishing: _polishing,
    sentRef: _sentRef,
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
    "saveAsDraft",
    "savedAsDraft",
    "polishing",
    "sentRef",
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

/** Sorting is a second axis over the views; `skip` replies are FYI, so they have no filter. */
export const REPLY_SORT_FILTERS = ["any", "dispatch", "prep", "yours"] as const;
export type ReplySortFilter = (typeof REPLY_SORT_FILTERS)[number];

/** Replies sorted before sorting existed have no `sort` and show only under `any`. */
export const inSort = (reply: Reply, filter: ReplySortFilter) =>
  filter === "any" || reply.sort === filter;

export function sortCounts(replies: ReadonlyArray<Reply>): Record<ReplySortFilter, number> {
  return Object.fromEntries(
    REPLY_SORT_FILTERS.map((filter) => [
      filter,
      replies.filter((reply) => inSort(reply, filter)).length,
    ]),
  ) as Record<ReplySortFilter, number>;
}

/** An errand's new email: the sender can't read back whether it went out. */
const isNewMail = (reply: Reply) => reply.errandId !== undefined && reply.source === "gmail";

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
  const { hat, sort, nextStep, why, remindIfNoReply, messageId, threadTs, replyAll, ...fields } =
    input;
  const fresh: Reply = {
    ...fields,
    // Skip means no action: it is shown with the FYI updates whatever kind the agent gave.
    kind: sort === "skip" ? "fyi" : fields.kind,
    ...(messageId === undefined ? {} : { messageId }),
    ...(threadTs === undefined ? {} : { threadTs }),
    ...(replyAll === undefined ? {} : { replyAll }),
    ...(hat === undefined ? {} : { hat }),
    ...(sort === undefined ? {} : { sort }),
    ...(nextStep === undefined || nextStep.trim() === "" ? {} : { nextStep: nextStep.trim() }),
    agentDraft: fields.draft,
    why: why ?? [],
    remindIfNoReply: remindIfNoReply ?? false,
    status: "open",
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  if (existing === undefined || instant(input.receivedAt) > instant(existing.receivedAt))
    return fresh;
  const { agentDraft: _agentDraft, ...kept } = fresh;
  return {
    ...kept,
    ...stateOf(existing),
    status: existing.status,
    draft: existing.draft,
    ...(existing.previousDraft === undefined ? {} : { previousDraft: existing.previousDraft }),
    ...(existing.agentDraft === undefined ? {} : { agentDraft: existing.agentDraft }),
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
  if (resolution.saveAsDraft === true && reply.source !== "slack")
    return "Only a Slack reply can be saved as a Slack draft.";
  const draftChanged = resolution.draft !== undefined && resolution.draft !== reply.draft;
  const base: Reply = {
    ...withoutState(reply),
    ...(draftChanged ? { draft: resolution.draft, previousDraft: reply.draft } : {}),
    ...(resolution.remindIfNoReply === undefined
      ? {}
      : { remindIfNoReply: resolution.remindIfNoReply }),
    status: reply.status,
    updatedAt: now,
  };
  switch (resolution.action) {
    case "approve":
      return {
        ...base,
        status: "approved",
        approvedAt: now,
        approvedBy: "user",
        ...(resolution.saveAsDraft === true ? { saveAsDraft: true } : {}),
      };
    case "retry":
      // A new email that may have gone out can't be retried blind: the sender reads no mail.
      if (reply.maybeSent === true && isNewMail(reply))
        return "This email may already have been sent. Check your Sent mail; to send it anyway, reopen it and approve it again.";
      return reply.status === "failed"
        ? {
            ...base,
            status: "approved",
            approvedAt: now,
            approvedBy: "user",
            ...(reply.saveAsDraft === true ? { saveAsDraft: true } : {}),
          }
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
    case "edit": {
      // The person's own edit wins over a polish still at work on the old draft.
      const { polishing: _polishing, ...state } = stateOf(reply);
      return { ...base, ...(draftChanged ? state : stateOf(reply)) };
    }
  }
}

/** A polish thread that has not answered by then no longer shows as at work. */
export const POLISH_TIMEOUT_MS = 3 * 60_000;

export function isPolishing(reply: Reply, now: string): boolean {
  if (reply.polishing === undefined) return false;
  const started = instant(reply.polishing.startedAt);
  return !Number.isNaN(started) && instant(now) - started < POLISH_TIMEOUT_MS;
}

/** The reply with a polish thread at work on it, or why it can't be polished now. */
export function beginPolish(
  reply: Reply,
  request: ReplyPolishRequest,
  threadId: string,
  now: string,
): Reply | string {
  if (effectiveStatus(reply, now) !== "open" || reply.kind !== "reply")
    return "Only an open reply can be polished.";
  if (isPolishing(reply, now)) return "This draft is already being polished.";
  const instruction = request.instruction?.trim() ?? "";
  const context = request.context?.trim() ?? "";
  if (request.mode === "revise" && instruction === "") return "Say how to revise the draft.";
  return {
    ...reply,
    polishing: {
      mode: request.mode,
      ...(request.mode === "revise" ? { instruction } : {}),
      ...(context === "" ? {} : { context }),
      threadId,
      startedAt: now,
    },
    updatedAt: now,
  };
}

/**
 * A polish thread's new draft. Only the thread the server started for this polish may give one,
 * only while the reply is still open, and it changes the draft and nothing else: never the status.
 */
export function applyPolishedDraft(
  reply: Reply,
  draft: string,
  fromThreadId: string,
  now: string,
): Reply | string {
  if (reply.polishing?.threadId !== fromThreadId)
    return "Only the thread LazOS started to polish this reply can change its draft.";
  if (reply.status !== "open") return "The reply is no longer open, so its draft stays.";
  if (draft.trim() === "") return "The new draft is empty.";
  const { polishing, ...rest } = reply;
  // A plain polish is still the agent's writing; a Revise carries the person's words.
  return {
    ...rest,
    draft,
    previousDraft: reply.draft,
    ...(polishing.mode === "polish" ? { agentDraft: draft } : {}),
    updatedAt: now,
  };
}

/** Clears a polish that could not start, so the page stops showing it. */
export function cancelPolish(reply: Reply, threadId: string, now: string): Reply {
  if (reply.polishing?.threadId !== threadId) return reply;
  const { polishing: _polishing, ...rest } = reply;
  return { ...rest, updatedAt: now };
}

export const DRAFT_EDITS_FILE_NAME = "draft-edits.jsonl";

/** One line of `<lazosDir>/draft-edits.jsonl`, which the later Brain learning reads. */
export interface DraftEdit {
  readonly at: string;
  readonly replyId: string;
  readonly source: ReplySource;
  readonly by: "user" | "polish" | "revise";
  readonly old: string;
  readonly new: string;
  readonly instruction?: string;
  readonly context?: string;
}

/**
 * The log line for a draft change between two versions of a reply, or `null` when none. `polish`
 * is the polish that made the change; without it the change is the person's own.
 */
export function draftEdit(
  before: Reply,
  after: Reply,
  now: string,
  polish?: ReplyPolishing,
): DraftEdit | null {
  if (before.draft === after.draft) return null;
  return {
    at: now,
    replyId: after.id,
    source: after.source,
    by: polish?.mode ?? "user",
    old: before.draft,
    new: after.draft,
    ...(polish?.instruction === undefined ? {} : { instruction: polish.instruction }),
    ...(polish?.context === undefined ? {} : { context: polish.context }),
  };
}

/** Sends that never report back (the thread died or was stopped) fail after this long. */
export const SEND_REPORT_TIMEOUT_MS = 15 * 60_000;

/** Gmail thread and message ids: anything else could smuggle text into the send brief. */
const GMAIL_ID = /^[A-Za-z0-9_-]+$/;
const SINGLE_ADDRESS = /^[^\s@,;<>"'()]+@[^\s@,;<>"'()]+$/;
/** Slack channel ids (DMs too) and message timestamps, for the same reason. */
const SLACK_CHANNEL = /^[A-Z0-9]+$/;
const SLACK_TS = /^\d+\.\d+$/;

/** A Slack user id: an errand to it goes to the person's DM with them. */
export const SLACK_USER = /^[UW][A-Z0-9]+$/;
const SLACK_CONVERSATION = /^[CDG][A-Z0-9]+$/;
const SUBJECT_CHARS = 200;

/** A new message for an errand: a Slack DM or channel post, or a new email. */
function errandSendRefusal(reply: Reply): string | null {
  if (reply.messageId !== undefined) return "An errand message replies to nothing.";
  if (reply.source === "gmail") {
    if (!SINGLE_ADDRESS.test(reply.from.address)) return "Its email address is malformed.";
    const subject = reply.subject ?? "";
    if (subject.trim() === "" || subject.length > SUBJECT_CHARS || /[\r\n]/.test(subject))
      return "Its subject is missing or malformed.";
    return null;
  }
  if (!SLACK_USER.test(reply.sourceRef) && !SLACK_CONVERSATION.test(reply.sourceRef))
    return "Its Slack user or channel id is malformed.";
  if (reply.threadTs !== undefined && !SLACK_TS.test(reply.threadTs))
    return "Its Slack thread timestamp is malformed.";
  if (reply.threadTs !== undefined && SLACK_USER.test(reply.sourceRef))
    return "A Slack thread needs its channel id, not a user id.";
  return null;
}

/** Why the sender must not send this approved reply, or `null` when it may. */
export function sendRefusal(reply: Reply): string | null {
  if (reply.approvedBy !== "user") return "Approve it in Replies to send it.";
  if (reply.saveAsDraft === true && reply.source !== "slack")
    return "Only a Slack reply can be saved as a Slack draft.";
  if (reply.errandId !== undefined) return errandSendRefusal(reply);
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
        ...(reply.source === "slack" || isNewMail(reply) ? { maybeSent: true } : {}),
      }
    : reply;
}

const normalizeBody = (text: string) => text.replace(/\r/g, "").replace(/\s+/g, " ").trim();

/**
 * A Slack draft returns only a link to its channel, so the report names the channel and thread
 * passed and the exact text; nothing is posted, and the person sends it from Slack.
 */
function recordDraftReport(reply: Reply, report: ReplySendReport, now: string): Reply {
  if (report.sentBody === undefined)
    return failed(reply, "The draft step didn't report what it saved", now);
  if (report.channelId !== reply.sourceRef)
    return failed(reply, "Slack saved the draft in a different conversation than the reply's", now);
  if (report.threadTs !== reply.threadTs)
    return failed(reply, "Slack saved the draft outside the reply's thread", now);
  if (normalizeBody(report.sentBody) !== normalizeBody(reply.draft))
    return failed(reply, "The saved draft doesn't match the approved text", now);
  const { failReason: _fail, maybeSent: _maybe, ...rest } = reply;
  return { ...rest, status: "sent", savedAsDraft: true, sentAt: now, updatedAt: now };
}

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
  if (reply.saveAsDraft === true) return recordDraftReport(reply, report, now);
  if (report.sentBody === undefined)
    return failed(reply, `The send step didn't report what ${service} sent`, now);
  // An errand goes exactly where the person approved: the report names what was passed to send.
  if (reply.errandId !== undefined) {
    if (report.to !== reply.sourceRef)
      return failed(reply, `${service} was given a different recipient than the approved one`, now);
    if (reply.source === "gmail" && report.subject !== reply.subject)
      return failed(reply, "Gmail was given a different subject than the approved one", now);
  }
  // An errand to a Slack user id posts in the DM, whose own channel id Slack reports back.
  const toUser = reply.errandId !== undefined && SLACK_USER.test(reply.sourceRef);
  if (reply.source === "slack") {
    if (
      toUser ? !/^D[A-Z0-9]+$/.test(report.channelId ?? "") : report.channelId !== reply.sourceRef
    )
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
  if (isNewMail(reply) && !GMAIL_ID.test(report.sentThreadId ?? ""))
    return failed(reply, "The send step didn't report the Gmail thread it started", now);
  const sentRef =
    reply.errandId === undefined
      ? undefined
      : reply.source === "gmail"
        ? report.sentThreadId
        : report.channelId;
  const { failReason: _fail, maybeSent: _maybe, ...rest } = reply;
  return {
    ...rest,
    status: "sent",
    ...(sentRef === undefined ? {} : { sentRef }),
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

/** How long a Home setup agent has to report before LazOS stops waiting for it. */
export const SETUP_WAIT_MS = 10 * 60_000;

/** The sources a one-click setup still has to do. One set up but switched off counts as done. */
export const missingSources = (config: LazosConfig | null): ReadonlyArray<ReplySource> =>
  ReplySource.literals.filter((source) => config !== null && config[source] === undefined);

/**
 * Whether a Home setup is still under way. A server restart can leave one unfinished for good, so
 * it counts as over once its wait is up.
 */
export const setupRunning = (run: LazosSetupRun | undefined, nowMs: number) =>
  run !== undefined &&
  run.finishedAt === undefined &&
  Date.parse(run.startedAt) + SETUP_WAIT_MS > nowMs;

/** What Home's setup card shows; `null` hides it (config unread, or nothing left to set up). */
export function setupView(config: LazosConfig | null, nowMs: number) {
  if (config === null) return null;
  const run = config.setupRun;
  const running = setupRunning(run, nowMs);
  const missing = missingSources(config);
  if (missing.length === 0 && !running) return null;
  const unfinished = run !== undefined && run.finishedAt === undefined && !running;
  return { missing, run, running, unfinished };
}

/** Nothing is sent through a source that was never set up: its drafts stay drafts. */
export const sourceSetUp = (config: LazosConfig | null, source: ReplySource) =>
  config?.[source] !== undefined;

export const noSourceRefusal = (source: ReplySource) =>
  source === "slack" ? "Set up Slack to send this." : "Set up Gmail to send this.";

/**
 * An approved reply its source wasn't set up for when the person approved it (an older build
 * allowed that) goes back to a draft instead of sending once the source is set up.
 */
export function approvedBeforeSetUp(reply: Reply, config: LazosConfig | null): boolean {
  if (reply.status !== "approved") return false;
  const setUpAt = config?.[reply.source]?.setUpAt;
  if (setUpAt === undefined) return !sourceSetUp(config, reply.source);
  return (reply.approvedAt ?? "") < setUpAt;
}

export const backToDraft = (reply: Reply, now: string): Reply => ({
  ...withoutState(reply),
  status: "open",
  updatedAt: now,
});

/** A source's replies are sent only while its setup is enabled. */
export const sendingReady = (config: LazosConfig | null, source: ReplySource) =>
  config?.[source]?.enabled === true;
