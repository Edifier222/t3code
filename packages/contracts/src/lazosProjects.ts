/**
 * LazOS Projects on the wire: one status line per Project, the Problem flow (evidence, options,
 * an owner and a date, closing only once its source confirms the fix), and Jira sprint Watches.
 * A Project is a Brain `project` entity; `projects.json` holds only what LazOS tracks on top of
 * it. Agents only propose; the person decides. The rules live in `@t3tools/shared/lazosProjects`.
 */
import * as Schema from "effect/Schema";

import { SignalParty } from "./lazosBrain.ts";
import { TodaySourceRef } from "./lazosToday.ts";

/** A Problem fixes something rather than producing a deliverable. */
export const ProjectKind = Schema.Literals(["project", "problem"]);
export type ProjectKind = typeof ProjectKind.Type;

/** `closed` is finished (a Problem: fixed, as its source confirmed); `dropped` is let go. */
export const ProjectState = Schema.Literals(["open", "closed", "dropped"]);
export type ProjectState = typeof ProjectState.Type;

/** A line of evidence, an option, a status line or the source's confirmation of a fix. */
export const ProjectNote = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  source: Schema.optionalKey(TodaySourceRef),
  /** `me`, or the agent thread whose proposal the person accepted. */
  by: Schema.String,
  at: Schema.String,
});
export type ProjectNote = typeof ProjectNote.Type;

export const ProjectProposalKind = Schema.Literals(["status", "evidence", "option", "fixed"]);
export type ProjectProposalKind = typeof ProjectProposalKind.Type;

export const ProjectProposal = Schema.Struct({
  /** Stable per finding, so a later run never repeats one the person already decided. */
  key: Schema.String,
  kind: ProjectProposalKind,
  text: Schema.String,
  why: Schema.String,
  source: Schema.optionalKey(TodaySourceRef),
  proposedBy: Schema.String,
  /** The kind of agent that proposed it (its T3 project), which the daily cap counts by. */
  agent: Schema.optionalKey(Schema.String),
  at: Schema.String,
  state: Schema.Literals(["proposed", "accepted", "dismissed"]),
  decidedAt: Schema.optionalKey(Schema.String),
});
export type ProjectProposal = typeof ProjectProposal.Type;

export const ProjectRecord = Schema.Struct({
  /** The Brain entity, `project:<slug>`. */
  id: Schema.String,
  kind: ProjectKind,
  state: ProjectState,
  hat: Schema.optionalKey(Schema.String),
  /** The one status line Home shows. */
  status: Schema.optionalKey(ProjectNote),
  /** Problems only. */
  evidence: Schema.Array(ProjectNote),
  options: Schema.Array(ProjectNote),
  chosen: Schema.optionalKey(Schema.String),
  owner: Schema.optionalKey(SignalParty),
  /** `YYYY-MM-DD`. */
  due: Schema.optionalKey(Schema.String),
  /** The source's confirmation of the fix; a Problem closes only with one. */
  fixed: Schema.optionalKey(ProjectNote),
  proposals: Schema.Array(ProjectProposal),
  closedAt: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type ProjectRecord = typeof ProjectRecord.Type;

export const WatchFlagKind = Schema.Literals(["late", "blocked", "stale", "unassigned"]);
export type WatchFlagKind = typeof WatchFlagKind.Type;

/** A sprint issue the Watch agent judged worth a look. */
export const WatchFlag = Schema.Struct({
  /** The Jira key, `ABC-123`. */
  issue: Schema.String,
  summary: Schema.String,
  status: Schema.String,
  assignee: Schema.optionalKey(SignalParty),
  /** `YYYY-MM-DD`; the sprint's end when the issue has none. */
  due: Schema.optionalKey(Schema.String),
  flag: WatchFlagKind,
  why: Schema.String,
});
export type WatchFlag = typeof WatchFlag.Type;

export const WatchReport = Schema.Struct({
  readAt: Schema.String,
  sprint: Schema.String,
  /** `YYYY-MM-DD`. */
  endsOn: Schema.optionalKey(Schema.String),
  flags: Schema.Array(WatchFlag),
});
export type WatchReport = typeof WatchReport.Type;

/** Something the person oversees but doesn't own: here, one Jira project's open sprint. */
export const Watch = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literal("jira-sprint"),
  /** The Jira project key, `ABC`. */
  jiraProject: Schema.String,
  label: Schema.String,
  hat: Schema.optionalKey(Schema.String),
  /** The last good read, kept when a later read fails. */
  report: Schema.optionalKey(WatchReport),
  /** The last read that failed after the last good one. */
  failure: Schema.optionalKey(Schema.Struct({ at: Schema.String, detail: Schema.String })),
  /** `<issue>:<flag>` the person set aside; a different flag on the issue comes back. */
  dismissed: Schema.Array(Schema.String),
  createdAt: Schema.String,
});
export type Watch = typeof Watch.Type;

export const ProjectsFile = Schema.Struct({
  version: Schema.Literal(1),
  projects: Schema.Record(Schema.String, ProjectRecord),
  watches: Schema.Record(Schema.String, Watch),
});
export type ProjectsFile = typeof ProjectsFile.Type;

/** Who owns the work: a direct report ("team has it"), anyone else, or nobody yet. */
export const ProjectOwnerSide = Schema.Literals(["team", "other", "none"]);
export type ProjectOwnerSide = typeof ProjectOwnerSide.Type;

export const ProjectView = Schema.Struct({
  title: Schema.String,
  keys: Schema.Array(Schema.String),
  record: ProjectRecord,
  ownerSide: ProjectOwnerSide,
  /** Business days past `due` on the server's own day; 0 when not late. */
  daysLate: Schema.Number,
  /** Late and not the team's to carry: it is back with the person. */
  needsYou: Schema.Boolean,
});
export type ProjectView = typeof ProjectView.Type;

export const WatchView = Schema.Struct({
  watch: Watch,
  /** At most 10, latest first; the rest is `watching` and never pushed. */
  yours: Schema.Array(WatchFlag),
  /** Owned by a direct report and at most 3 business days late. */
  team: Schema.Array(WatchFlag),
  watching: Schema.Array(WatchFlag),
  dismissed: Schema.Array(WatchFlag),
});
export type WatchView = typeof WatchView.Type;

export const ProjectsView = Schema.Struct({
  /** The server's local day every lateness was counted on. */
  today: Schema.String,
  projects: Schema.Array(ProjectView),
  watches: Schema.Array(WatchView),
});
export type ProjectsView = typeof ProjectsView.Type;

/** What an agent may propose on a Project. `key` is stable per finding. */
export const ProjectProposalInput = Schema.Struct({
  projectId: Schema.String,
  key: Schema.String,
  kind: ProjectProposalKind,
  text: Schema.String,
  why: Schema.String,
  source: Schema.optional(TodaySourceRef),
});
export type ProjectProposalInput = typeof ProjectProposalInput.Type;

/** The Watch agent's read of one sprint, or why it couldn't read it. */
export const WatchReportInput = Schema.Struct({
  watchId: Schema.String,
  sprint: Schema.optional(Schema.String),
  endsOn: Schema.optional(Schema.String),
  flags: Schema.optional(Schema.Array(WatchFlag)),
  /** The sprint was read and nothing needs a look; required for a report with no flags. */
  empty: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.String),
});
export type WatchReportInput = typeof WatchReportInput.Type;

const Id = { id: Schema.String };

/** The person's decisions; each way in has a way out. */
export const ProjectResolution = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("add"),
    title: Schema.String,
    kind: ProjectKind,
    hat: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    action: Schema.Literals(["close", "drop", "reopen", "unconfirm"]),
    ...Id,
  }),
  Schema.Struct({ action: Schema.Literal("kind"), ...Id, kind: ProjectKind }),
  /** An empty `hat` clears it. */
  Schema.Struct({ action: Schema.Literal("hat"), ...Id, hat: Schema.String }),
  Schema.Struct({ action: Schema.Literal("status"), ...Id, text: Schema.String }),
  Schema.Struct({
    action: Schema.Literals(["accept", "dismiss", "restore"]),
    ...Id,
    key: Schema.String,
  }),
  Schema.Struct({
    action: Schema.Literal("note"),
    ...Id,
    list: Schema.Literals(["evidence", "option"]),
    text: Schema.String,
  }),
  Schema.Struct({ action: Schema.Literal("remove-note"), ...Id, noteId: Schema.String }),
  /** An empty `optionId` clears the choice. */
  Schema.Struct({ action: Schema.Literal("choose"), ...Id, optionId: Schema.String }),
  /** An empty owner name or `due` clears it. */
  Schema.Struct({
    action: Schema.Literal("owner"),
    ...Id,
    owner: Schema.optional(SignalParty),
    due: Schema.optional(Schema.String),
  }),
  /** The person saw the source confirm the fix; `source` names where. */
  Schema.Struct({
    action: Schema.Literal("confirm"),
    ...Id,
    text: Schema.String,
    source: TodaySourceRef,
  }),
  Schema.Struct({
    action: Schema.Literal("watch-add"),
    jiraProject: Schema.String,
    label: Schema.String,
    hat: Schema.optional(Schema.String),
  }),
  Schema.Struct({ action: Schema.Literal("watch-remove"), watchId: Schema.String }),
  Schema.Struct({
    action: Schema.Literals(["flag-dismiss", "flag-restore"]),
    watchId: Schema.String,
    key: Schema.String,
  }),
]);
export type ProjectResolution = typeof ProjectResolution.Type;

export const TrailEntry = Schema.Struct({
  kind: Schema.Literals(["entity", "reply", "todo", "evidence", "watch"]),
  title: Schema.String,
  /** A Brain kind, a Signal source, or `jira`. */
  source: Schema.optionalKey(Schema.String),
  ref: Schema.optionalKey(Schema.String),
  at: Schema.optionalKey(Schema.String),
});
export type TrailEntry = typeof TrailEntry.Type;

/** Everything linked to a Project across tools, newest first. */
export const ProjectTrail = Schema.Struct({ entries: Schema.Array(TrailEntry) });
export type ProjectTrail = typeof ProjectTrail.Type;

export class LazosProjectsError extends Schema.TaggedError<LazosProjectsError>()(
  "LazosProjectsError",
  { message: Schema.String },
) {}
