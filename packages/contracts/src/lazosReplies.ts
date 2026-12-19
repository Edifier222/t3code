/**
 * LazOS Replies on the wire: messages addressed to the user, each with a draft reply waiting for
 * approval. The rules over them live in `@t3tools/shared/replies`.
 */
import * as Schema from "effect/Schema";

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

/**
 * What LazOS can do with a reply once the person approves: `dispatch` (the draft is ready to
 * send), `prep` (material is ready but the person must add judgment), `yours` (only the person
 * can do it), `skip` (no action; shown as FYI).
 */
export const ReplySort = Schema.Literals(["dispatch", "prep", "yours", "skip"]);
export type ReplySort = typeof ReplySort.Type;

export const ReplyPolishMode = Schema.Literals(["polish", "revise"]);
export type ReplyPolishMode = typeof ReplyPolishMode.Type;

/** What the person asked for when they tapped Polish or Revise. */
export const ReplyPolishRequest = Schema.Struct({
  mode: ReplyPolishMode,
  /** Revise only: the person's own instruction, such as "shorter". */
  instruction: Schema.optionalKey(Schema.String),
  /** Facts the agent lacks, from the "Add context" line. */
  context: Schema.optionalKey(Schema.String),
});
export type ReplyPolishRequest = typeof ReplyPolishRequest.Type;

/** A polish thread at work on the draft; only that thread may change it. */
export const ReplyPolishing = Schema.Struct({
  ...ReplyPolishRequest.fields,
  threadId: Schema.String,
  startedAt: Schema.String,
});
export type ReplyPolishing = typeof ReplyPolishing.Type;

export const ReplyFrom = Schema.Struct({ name: Schema.String, address: Schema.String });

export const Reply = Schema.Struct({
  id: Schema.String,
  source: ReplySource,
  /** The Gmail thread, or the Slack channel id (a DM or group DM is a channel too). */
  sourceRef: Schema.String,
  /** The Gmail message to reply to, or the latest inbound Slack message's ts. */
  messageId: Schema.optionalKey(Schema.String),
  /** Slack only: the thread root ts to reply in. Absent, the reply goes to the channel itself. */
  threadTs: Schema.optionalKey(Schema.String),
  replyAll: Schema.optionalKey(Schema.Boolean),
  from: ReplyFrom,
  /** A Slack channel or DM, or the sender's company. */
  where: Schema.String,
  receivedAt: Schema.String,
  tab: ReplyTab,
  kind: ReplyKind,
  hat: Schema.optionalKey(Schema.String),
  sort: Schema.optionalKey(ReplySort),
  /** The suggested next step, in one line. */
  nextStep: Schema.optionalKey(Schema.String),
  /** What they want, in one line. */
  wants: Schema.String,
  body: Schema.String,
  draft: Schema.String,
  /** The draft before its last change, so the person can go back to it. */
  previousDraft: Schema.optionalKey(Schema.String),
  /** The draft as the agent last wrote it, so learning can tell what the person changed. */
  agentDraft: Schema.optionalKey(Schema.String),
  polishing: Schema.optionalKey(ReplyPolishing),
  why: Schema.Array(Schema.String),
  remindIfNoReply: Schema.Boolean,
  status: ReplyStatus,
  snoozedUntil: Schema.optionalKey(Schema.String),
  dismissReason: Schema.optionalKey(Schema.String),
  approvedAt: Schema.optionalKey(Schema.String),
  /** Set only by the person's own decision in Replies; the sender claims nothing else. */
  approvedBy: Schema.optionalKey(Schema.Literal("user")),
  /** Slack only: the approval was to save it to the person's Slack drafts, not to post it. */
  saveAsDraft: Schema.optionalKey(Schema.Boolean),
  /** Sent to the person's Slack drafts rather than posted; they send it from Slack. */
  savedAsDraft: Schema.optionalKey(Schema.Boolean),
  /** The thread the server started to send it. */
  sendThreadId: Schema.optionalKey(Schema.String),
  sendStartedAt: Schema.optionalKey(Schema.String),
  sentMessageId: Schema.optionalKey(Schema.String),
  sentAt: Schema.optionalKey(Schema.String),
  failReason: Schema.optionalKey(Schema.String),
  /**
   * A Slack send or an errand's new email stopped without reporting, so it may have gone out:
   * the page asks the person to check before sending again.
   */
  maybeSent: Schema.optionalKey(Schema.Boolean),
  /** Brain entities the server linked it to by hard keys when it was upserted. */
  brainLinks: Schema.optionalKey(Schema.Array(Schema.String)),
  /**
   * A new message for an Ask errand, not a reply: `from` is who it goes to, and there is no
   * `messageId`. Only the server sets it.
   */
  errandId: Schema.optionalKey(Schema.String),
  /** Errand email only: the new email's subject. */
  subject: Schema.optionalKey(Schema.String),
  /** Errands only: the Slack channel or Gmail thread it went out in, where answers arrive. */
  sentRef: Schema.optionalKey(Schema.String),
  /**
   * Errands only: whether the Brain knows the address under the name given. `brainName` is the
   * Brain's name for it when the two differ.
   */
  recipientCheck: Schema.optionalKey(
    Schema.Struct({
      status: Schema.Literals(["match", "mismatch", "unknown"]),
      brainName: Schema.optionalKey(Schema.String),
    }),
  ),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type Reply = typeof Reply.Type;

export const RepliesFile = Schema.Struct({
  version: Schema.Literal(1),
  replies: Schema.Record(Schema.String, Reply),
});
export type RepliesFile = typeof RepliesFile.Type;

/** What an agent supplies for a reply; status and timestamps are the file's own. */
export const ReplyInput = Schema.Struct({
  id: Schema.String,
  source: ReplySource,
  sourceRef: Schema.String,
  messageId: Schema.optional(Schema.String),
  threadTs: Schema.optional(Schema.String),
  replyAll: Schema.optional(Schema.Boolean),
  from: ReplyFrom,
  where: Schema.String,
  receivedAt: Schema.String,
  tab: ReplyTab,
  kind: ReplyKind,
  hat: Schema.optional(Schema.String),
  sort: Schema.optional(ReplySort),
  nextStep: Schema.optional(Schema.String),
  wants: Schema.String,
  body: Schema.String,
  draft: Schema.String,
  why: Schema.optional(Schema.Array(Schema.String)),
  remindIfNoReply: Schema.optional(Schema.Boolean),
});
export type ReplyInput = typeof ReplyInput.Type;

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
  /** Approve only, on a Slack reply: save it to the person's Slack drafts instead of posting. */
  saveAsDraft: Schema.optional(Schema.Boolean),
});
export type ReplyResolution = typeof ReplyResolution.Type;

export const ReplySendReport = Schema.Struct({
  /** The Gmail message id, or the Slack message ts. */
  sentMessageId: Schema.optional(Schema.String),
  /** Gmail: the sent message's body as Gmail returns it. Slack: the exact text passed to send. */
  sentBody: Schema.optional(Schema.String),
  /** Slack: the channel id `slack_send_message` returned. */
  channelId: Schema.optional(Schema.String),
  /** Slack: the `thread_ts` passed to `slack_send_message`, when one was. */
  threadTs: Schema.optional(Schema.String),
  /** Gmail, a new email: the thread it started. */
  sentThreadId: Schema.optional(Schema.String),
  /** Errands: the address (Gmail) or channel_id (Slack) passed to send, exactly. */
  to: Schema.optional(Schema.String),
  /** Gmail, a new email: the subject passed to send, exactly. */
  subject: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});
export type ReplySendReport = typeof ReplySendReport.Type;

/** `<lazosDir>/config.json`: how LazOS reaches the person's mail. */
export const LazosGmailConfig = Schema.Struct({
  enabled: Schema.Boolean,
  /** The T3 projects at the source's inbox and send folders in `<lazosDir>/agents`, locked down for each role. */
  inboxProjectId: Schema.String,
  sendProjectId: Schema.String,
  /** The provider instance (Claude Code, with the source's connector) both tasks run on. */
  instanceId: Schema.String,
  draftModel: Schema.String,
  sendModel: Schema.String,
  scheduledTaskId: Schema.optionalKey(Schema.String),
  intervalMinutes: Schema.Number,
  /** When the source was first set up: replies approved before it never send and go back to drafts. */
  setUpAt: Schema.optionalKey(Schema.String),
});
export type LazosGmailConfig = typeof LazosGmailConfig.Type;

export const LazosSlackConfig = Schema.Struct({
  ...LazosGmailConfig.fields,
  /** The person's own Slack user id: whose messages count as theirs. */
  userId: Schema.String,
  /** The T3 project at the `slack-draft` folder, made the first time a reply is saved as a draft. */
  draftProjectId: Schema.optionalKey(Schema.String),
});
export type LazosSlackConfig = typeof LazosSlackConfig.Type;

/** One source's result in a Home setup: proven and set up, or why not. */
export const LazosSetupCheck = Schema.Struct({
  ok: Schema.Boolean,
  detail: Schema.optionalKey(Schema.String),
});
export type LazosSetupCheck = typeof LazosSetupCheck.Type;

/**
 * The latest Home setup: a short agent proves each missing source works on `instanceId` and finds
 * the person's Slack user id, then the server sets up what passed. Running until `finishedAt`.
 */
export const LazosSetupRun = Schema.Struct({
  threadId: Schema.String,
  projectId: Schema.String,
  startedAt: Schema.String,
  instanceId: Schema.String,
  model: Schema.String,
  sources: Schema.Array(ReplySource),
  finishedAt: Schema.optionalKey(Schema.String),
  gmail: Schema.optionalKey(LazosSetupCheck),
  slack: Schema.optionalKey(LazosSetupCheck),
});
export type LazosSetupRun = typeof LazosSetupRun.Type;

/** An event-trigger job (GitHub PRs, meeting prep): off until the person turns its task on. */
export const LazosTriggerJobConfig = Schema.Struct({
  /** The T3 project at the job's folder in `<lazosDir>/agents`. */
  projectId: Schema.String,
  scheduledTaskId: Schema.optionalKey(Schema.String),
  /** Meeting prep: whether the person turned it on, kept across the one-time tasks it places. */
  enabled: Schema.optionalKey(Schema.Boolean),
  /** Meeting prep: the person switched it off at least once, so LazOS never turns it on itself. */
  switchedOff: Schema.optionalKey(Schema.Boolean),
});
export type LazosTriggerJobConfig = typeof LazosTriggerJobConfig.Type;

export const LazosConfig = Schema.Struct({
  version: Schema.Literal(1),
  gmail: Schema.optionalKey(LazosGmailConfig),
  slack: Schema.optionalKey(LazosSlackConfig),
  githubPrs: Schema.optionalKey(LazosTriggerJobConfig),
  meetingPrep: Schema.optionalKey(LazosTriggerJobConfig),
  /** The look-around and the Today templates, made off once a source is set up. */
  today: Schema.optionalKey(
    Schema.Struct({
      lookAroundProjectId: Schema.String,
      templatesProjectId: Schema.String,
      lookAroundTaskId: Schema.String,
      /** Template job name to its scheduled task id. */
      templateTaskIds: Schema.Record(Schema.String, Schema.String),
    }),
  ),
  /** The sprint Watches and the Projects review, made off once a source is set up. */
  projects: Schema.optionalKey(
    Schema.Struct({
      watchProjectId: Schema.String,
      reviewProjectId: Schema.String,
      watchTaskId: Schema.String,
      reviewTaskId: Schema.String,
    }),
  ),
  /** The Brain review, made off once a source is set up. */
  learning: Schema.optionalKey(
    Schema.Struct({ reviewProjectId: Schema.String, reviewTaskId: Schema.String }),
  ),
  /** The T3 project at the `polish` folder, made the first time a draft is polished. */
  polishProjectId: Schema.optionalKey(Schema.String),
  /** The T3 project at the `errand-send` folder, made the first time an errand email is sent. */
  errandSendProjectId: Schema.optionalKey(Schema.String),
  /** The T3 project at the `board-judge` folder, made the first time a Board turn is judged. */
  boardJudgeProjectId: Schema.optionalKey(Schema.String),
  /** The pinned Ask thread; `lazos.ask.open` makes it, or a new one. */
  ask: Schema.optionalKey(Schema.Struct({ projectId: Schema.String, threadId: Schema.String })),
  /** The chief of staff's project and its one scheduled task, made on once a source is set up. */
  chief: Schema.optionalKey(Schema.Struct({ projectId: Schema.String, taskId: Schema.String })),
  /** The pinned chief of staff chat, in its own folder; `lazos.chief.chat` makes it, or a new one. */
  chiefChat: Schema.optionalKey(
    Schema.Struct({ projectId: Schema.String, threadId: Schema.String }),
  ),
  /** The latest one-click setup from Home; `lazos.setup.start` starts one. */
  setupRun: Schema.optionalKey(LazosSetupRun),
  /**
   * When LazOS turned its proactive jobs on for a setup made while they started off. Jobs the
   * person had changed by then kept their setting.
   */
  proactiveSince: Schema.optionalKey(Schema.String),
});
export type LazosConfig = typeof LazosConfig.Type;

export const LazosRepliesResolveInput = Schema.Struct({
  ids: Schema.Array(Schema.String),
  resolution: ReplyResolution,
});
export type LazosRepliesResolveInput = typeof LazosRepliesResolveInput.Type;

export const LazosRepliesResolveResult = Schema.Struct({
  replies: Schema.Array(Reply),
  /** One line per reply that was not changed, with the reason. */
  refused: Schema.Array(Schema.String),
});
export type LazosRepliesResolveResult = typeof LazosRepliesResolveResult.Type;

export const LazosReplyPolishInput = Schema.Struct({
  id: Schema.String,
  request: ReplyPolishRequest,
});
export type LazosReplyPolishInput = typeof LazosReplyPolishInput.Type;

export class LazosRepliesError extends Schema.TaggedError<LazosRepliesError>()(
  "LazosRepliesError",
  { message: Schema.String },
) {}

/**
 * LazOS Gates: each kind of action an agent can take has one level. Messages to people never go
 * below `approve`; deleting mail is never allowed. `<lazosDir>/gates.json` holds the person's levels.
 */
export const LazosGateKind = Schema.Literals([
  "email",
  "slack-message",
  "jira-comment",
  "pr-comment",
  "pr-reviewer-request",
  "calendar-invite",
  "pr-push",
  "jira-status",
  "board-move",
  "mark-read",
  "mail-delete",
]);
export type LazosGateKind = typeof LazosGateKind.Type;

/** `run`: no prompt. `approve`: the person approves each. `draft-only`: the agent may only prepare. */
export const LazosGateLevel = Schema.Literals(["run", "approve", "draft-only"]);
export type LazosGateLevel = typeof LazosGateLevel.Type;

export const LazosControlInput = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("setGate"),
    kind: LazosGateKind,
    level: LazosGateLevel,
  }),
  /** Hides the current promotion suggestion for a kind until a new clean streak. */
  Schema.Struct({ action: Schema.Literal("dismissPromotion"), kind: LazosGateKind }),
  Schema.Struct({ action: Schema.Literal("setPaused"), paused: Schema.Boolean }),
  Schema.Struct({ action: Schema.Literal("backUpNow") }),
]);
export type LazosControlInput = typeof LazosControlInput.Type;

export const LazosControlResult = Schema.Struct({
  /** The backup written by `backUpNow`. */
  backupPath: Schema.optionalKey(Schema.String),
});
export type LazosControlResult = typeof LazosControlResult.Type;
