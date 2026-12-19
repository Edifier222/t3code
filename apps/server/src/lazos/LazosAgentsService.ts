/**
 * LazOS's Gmail and Slack, in and out. In: a scheduled task per source reads what's new and fills
 * Replies. Out: each approved reply gets its own narrow send thread at once, so nothing is sent
 * without the person's approval and every send reports what was actually sent.
 */
import {
  CommandId,
  type ModelSelection,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  type ScheduledTaskSchedule,
  ThreadId,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { topOfPinnedRunOrderKey } from "@t3tools/shared/pinOrderKey";
import {
  GATES_FILE_NAME,
  type GateRules,
  type LazosGateKind,
  serializeWebCheckFile,
  WEB_CHECK_FILE_NAME,
} from "@t3tools/shared/lazosControl";
import {
  ABOUT_ME_FILE_NAME,
  sendingReady,
  LAZOS_CONFIG_FILE_NAME,
  type LazosConfig,
  type LazosGmailConfig,
  type LazosSetupCheck,
  type LazosSetupRun,
  type LazosSlackConfig,
  missingSources,
  parseLazosConfig,
  type Reply,
  type ReplyPolishRequest,
  type ReplySource,
  serializeLazosConfig,
  SETUP_WAIT_MS,
  setupRunning,
} from "@t3tools/shared/replies";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as NodeOS from "node:os";

import * as ServerConfig from "../config.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../serverActivation.ts";
import {
  buildIngestPrompt,
  buildNewMailSendBrief,
  buildSendBrief,
  GMAIL_TASK_TITLE,
} from "./gmailPrompts.ts";
import {
  ASK_INSTRUCTIONS_FILE_NAME,
  ASK_THREAD_TITLE,
  buildAskInstructions,
  buildErrandNotice,
} from "./askPrompts.ts";
import * as AskService from "./AskService.ts";
import { buildPolishBrief } from "./replyPrompts.ts";
import { buildSetupBrief, SETUP_THREAD_TITLE } from "./setupPrompts.ts";
import {
  buildSlackDraftBrief,
  buildSlackIngestPrompt,
  buildSlackSendBrief,
  SLACK_TASK_TITLE,
} from "./slackPrompts.ts";
import {
  askRoots,
  gateKindOfRequest,
  LAZOS_AGENT_ROLES,
  LAZOS_AGENTS_DIR,
  LAZOS_PROFILE_ROLES,
  type LazosAgentRole,
  lazosAgentSettings,
  planAboutMeSync,
  serializeLazosAgentSettings,
  trustClaudeProjects,
} from "./agentWorkspaces.ts";
import * as LazosControlService from "./LazosControlService.ts";
import * as RepliesService from "./RepliesService.ts";
import {
  buildGithubPrsPrompt,
  buildMeetingPrepPrompt,
  GITHUB_PRS_TASK_TITLE,
  type Meeting,
  MEETING_PREP_TASK_TITLE,
  nextMeetingPrep,
  UPKEEP_DIR,
} from "./schedulerUpkeep.ts";
import * as SchedulerUpkeepService from "./SchedulerUpkeepService.ts";
import {
  buildChiefChatInstructions,
  buildChiefPrompt,
  CHIEF_CHAT_INSTRUCTIONS_FILE_NAME,
  CHIEF_CHAT_THREAD_TITLE,
  CHIEF_INTERVAL_MS,
  CHIEF_TASK_TITLE,
} from "./chiefPrompts.ts";
import {
  buildUrlCheckScript,
  URL_CHECK_BLOCKED_COMMAND,
  URL_CHECK_FILE_NAME,
  URL_CHECK_PROBES,
  urlCheckHookCommand,
} from "./urlCheck.ts";
import {
  buildProjectsReviewPrompt,
  buildSprintWatchPrompt,
  PROJECTS_REVIEW_SCHEDULE,
  PROJECTS_REVIEW_TASK_TITLE,
  SPRINT_WATCH_SCHEDULE,
  SPRINT_WATCH_TASK_TITLE,
} from "./projectsPrompts.ts";
import {
  BRAIN_REVIEW_SCHEDULE,
  BRAIN_REVIEW_TASK_TITLE,
  buildBrainReviewPrompt,
} from "./learningPrompts.ts";
import {
  buildLookAroundPrompt,
  LOOK_AROUND_INTERVAL_MS,
  LOOK_AROUND_TASK_TITLE,
  TODAY_TEMPLATES,
} from "./todayPrompts.ts";

export class LazosSetupError extends Schema.TaggedError<LazosSetupError>()("LazosSetupError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

export interface LazosSetupInput {
  readonly instanceId: string;
  readonly draftModel?: string | undefined;
  readonly sendModel?: string | undefined;
  readonly intervalMinutes?: number | undefined;
  readonly enabled?: boolean | undefined;
}

export interface SlackSetupInput extends LazosSetupInput {
  readonly userId: string;
}

/** What the Home setup agent found; only the thread `startSetup` launched may report it. */
export interface SetupReport {
  readonly gmail?: LazosSetupCheck | undefined;
  readonly slack?: LazosSetupCheck | undefined;
  readonly slackUserId?: string | undefined;
}

export class LazosAgentsService extends Context.Service<
  LazosAgentsService,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** Saves the Gmail config and creates or updates the one Gmail inbox task. */
    readonly setupGmail: (
      input: LazosSetupInput,
    ) => Effect.Effect<LazosGmailConfig, LazosSetupError>;
    /** Saves the Slack config and creates or updates the one Slack inbox task. */
    readonly setupSlack: (
      input: SlackSetupInput,
    ) => Effect.Effect<LazosSlackConfig, LazosSetupError>;
    /**
     * Home's one-click setup: starts a short agent that proves each missing source's connector
     * works and finds the person's Slack user id. A setup still running is returned as it is.
     */
    readonly startSetup: () => Effect.Effect<LazosSetupRun, LazosSetupError>;
    /** The setup agent's report: sets up each source that passed, which turns on the jobs. */
    readonly reportSetup: (
      threadId: string,
      report: SetupReport,
    ) => Effect.Effect<LazosSetupRun, LazosSetupError>;
    /**
     * Starts a short agent turn that rewrites one open reply's draft (Polish, or Revise with the
     * person's instruction). It can change only that draft; the page shows it when it lands.
     */
    /**
     * Places the off-by-default meeting-prep task before the next of these meetings. It stays as
     * the person left it, on or off; returns null when no meeting is far enough ahead.
     */
    readonly scheduleMeetingPrep: (input: {
      readonly meetings: ReadonlyArray<Meeting>;
      readonly leadMinutes?: number | undefined;
    }) => Effect.Effect<{ readonly runAt: string; readonly title: string } | null, LazosSetupError>;
    readonly polish: (
      id: string,
      request: ReplyPolishRequest,
    ) => Effect.Effect<Reply, LazosSetupError>;
    /**
     * The pinned Ask thread: the current one while it lives, else a new one, pinned. `fresh`
     * always starts a new one and unpins the old.
     */
    readonly openAsk: (input: {
      readonly fresh?: boolean | undefined;
    }) => Effect.Effect<{ readonly projectId: string; readonly threadId: string }, LazosSetupError>;
    /** The current Ask thread's id, or null before there is one. */
    readonly askThreadId: Effect.Effect<string | null>;
    /**
     * The pinned chief of staff chat, like `openAsk`: it runs in its own folder with the chief's
     * tools and rules, and needs no Gmail or Slack setup.
     */
    readonly openChiefChat: (input: {
      readonly fresh?: boolean | undefined;
    }) => Effect.Effect<{ readonly projectId: string; readonly threadId: string }, LazosSetupError>;
    /** The locked-down project the Board's goal judge runs in, made on first use. */
    readonly boardJudgeProject: Effect.Effect<string, LazosSetupError>;
    /**
     * Which of the chief of staff's threads this is: a run of its scheduled task, its current
     * pinned chat, or neither. Another thread in either folder's project is neither.
     */
    readonly chiefCaller: (threadId: string) => Effect.Effect<"task" | "chat" | null>;
  }
>()("t3/lazos/LazosAgentsService") {}

const TICK = Duration.seconds(5);
const MAX_SENDS_IN_FLIGHT = 2;
const DEFAULT_MODEL = "claude-sonnet-5-5";
const ASK_MODEL = "claude-sonnet-5-5";
const CHIEF_CHAT_MODEL = "claude-opus-5-5";
const DEFAULT_INTERVAL_MINUTES = 5;
/** Every agent reads untrusted messages: anything its folder's allowlist misses asks the person. */
const AGENT_RUNTIME_MODE = "approval-required";
const ROLE_PROJECT_TITLE: Record<LazosAgentRole, string> = {
  inbox: "LazOS inbox",
  send: "LazOS send",
  "errand-send": "LazOS errand send",
  "slack-inbox": "LazOS Slack inbox",
  "slack-send": "LazOS Slack send",
  "slack-draft": "LazOS Slack drafts",
  polish: "LazOS polish",
  github: "LazOS GitHub PRs",
  "meeting-prep": "LazOS meeting prep",
  "look-around": "LazOS look-around",
  templates: "LazOS Today templates",
  ask: "LazOS Ask",
  "sprint-watch": "LazOS sprint watch",
  projects: "LazOS projects review",
  "board-judge": "LazOS board judge",
  "brain-review": "LazOS Brain review",
  chief: "LazOS chief of staff",
  "chief-chat": "LazOS chief of staff chat",
  setup: "LazOS setup",
};
/** Each source's own inbox and send roles. */
const SOURCE_ROLES = {
  gmail: { inbox: "inbox", send: "send" },
  slack: { inbox: "slack-inbox", send: "slack-send" },
} as const satisfies Record<ReplySource, { inbox: LazosAgentRole; send: LazosAgentRole }>;
const SLACK_USER_ID = /^[UW][A-Z0-9]+$/;
/** The Gate each source's sends pass. */
const SOURCE_GATE = { gmail: "email", slack: "slack-message" } as const satisfies Record<
  ReplySource,
  LazosGateKind
>;
const SEND_WAIT_MS = 6 * 60 * 60_000;

/** Whether any LazOS agent folder is in use, so gate changes must reach the folders. */
const hasAgents = (lazos: LazosConfig | null) =>
  lazos !== null &&
  (lazos.gmail !== undefined ||
    lazos.slack !== undefined ||
    lazos.ask !== undefined ||
    lazos.chiefChat !== undefined);

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const replies = yield* RepliesService.RepliesService;
  const launcher = yield* ThreadLaunchService.ThreadLaunchService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const projects = yield* ProjectService.ProjectService;
  const upkeep = yield* SchedulerUpkeepService.SchedulerUpkeepService;
  const control = yield* LazosControlService.LazosControlService;
  const processes = yield* ProcessRunner.ProcessRunner;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const ask = yield* AskService.AskService;
  const roots = askRoots(NodeOS.homedir());
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();

  const configPath = path.join(config.lazosDir, LAZOS_CONFIG_FILE_NAME);
  const setupLock = yield* Semaphore.make(1);
  const roleDir = (role: LazosAgentRole) => path.join(config.lazosDir, LAZOS_AGENTS_DIR, role);
  // Inside each inbox agent's own folder, so reading it never needs a permission prompt.
  const aboutMePath = (role: LazosAgentRole) => path.join(roleDir(role), ABOUT_ME_FILE_NAME);
  // The one profile the person edits; `syncAboutMe` copies it into each inbox role's folder.
  const topAboutMePath = path.join(config.lazosDir, ABOUT_ME_FILE_NAME);

  const readIfPresent = (filePath: string) =>
    fs.readFileString(filePath).pipe(
      Effect.map((contents): string | null => contents),
      Effect.catchTags({
        PlatformError: (cause) =>
          cause.reason._tag === "NotFound" ? Effect.succeed(null) : Effect.fail(cause),
      }),
    );

  const writeFile = (filePath: string, contents: string) =>
    writeFileStringAtomically({ filePath, contents }).pipe(Effect.provide(context));

  const syncAboutMe = Effect.gen(function* () {
    const top = yield* readIfPresent(topAboutMePath);
    const copies = new Map(
      yield* Effect.forEach(LAZOS_PROFILE_ROLES, (role) =>
        readIfPresent(aboutMePath(role)).pipe(Effect.map((contents) => [role, contents] as const)),
      ),
    );
    const plan = planAboutMeSync(top, copies);
    if (plan === null) return;
    if (plan.promoteFrom !== undefined) yield* writeFile(topAboutMePath, plan.contents);
    yield* Effect.forEach(
      plan.writeTo,
      (role) =>
        fs
          .makeDirectory(roleDir(role), { recursive: true })
          .pipe(Effect.andThen(writeFile(aboutMePath(role), plan.contents))),
      { discard: true },
    );
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("LazOS could not copy about-me.md to its inbox agents", { cause }),
    ),
  );

  /**
   * Watches the folder, not the files: editors that save by renaming replace the file itself. A
   * change to gates.json, from Home or by hand, rewrites every agent folder's Claude rules.
   */
  const watchLazosDir = fs.watch(config.lazosDir).pipe(
    Stream.map((event) => path.basename(event.path)),
    Stream.filter((name) => name === ABOUT_ME_FILE_NAME || name === GATES_FILE_NAME),
    // A save emits several events, and fs.watch can fire before content is flushed.
    Stream.debounce(Duration.millis(200)),
    Stream.runForEach((name) => (name === GATES_FILE_NAME ? refreshAgentFolders : syncAboutMe)),
    Effect.catchCause((cause) =>
      Effect.logWarning("LazOS is not watching about-me.md and gates.json for changes", { cause }),
    ),
  );

  /** Claude applies a folder's allow rules only once the folder is trusted in `.claude.json`. */
  const trustAgentWorkspaces = Effect.gen(function* () {
    const claudeJson = path.join(
      yield* Config.String("CLAUDE_CONFIG_DIR").pipe(Config.withDefault(NodeOS.homedir())),
      ".claude.json",
    );
    const folders = yield* Effect.forEach(LAZOS_AGENT_ROLES, (role) =>
      fs.realPath(roleDir(role)).pipe(
        Effect.map((real) => [roleDir(role), real]),
        Effect.orElseSucceed(() => [roleDir(role)]),
      ),
    );
    const contents = yield* fs.readFileString(claudeJson);
    const next = trustClaudeProjects(contents, [...new Set(folders.flat())]);
    if (next === null) return;
    yield* writeFileStringAtomically({ filePath: claudeJson, contents: next }).pipe(
      Effect.provide(context),
    );
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("LazOS could not mark its agent folders as trusted in Claude", { cause }),
    ),
  );

  /**
   * The hook browsing roles run before each web request; see `urlCheck.ts`. Once per server start
   * it is tried on a request it must refuse and one it must allow; if either answer is wrong, every
   * web call is refused and `web-check.json` puts the reason on Home until a restart passes.
   */
  const urlCheckPath = path.join(config.lazosDir, UPKEEP_DIR, URL_CHECK_FILE_NAME);
  const webCheckPath = path.join(config.lazosDir, WEB_CHECK_FILE_NAME);
  const installUrlCheck = yield* Effect.cached(
    Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(urlCheckPath), { recursive: true });
      yield* writeFileStringAtomically({
        filePath: urlCheckPath,
        contents: buildUrlCheckScript(),
      }).pipe(Effect.provide(context));
      const command = urlCheckHookCommand(process.execPath, urlCheckPath);
      const wrong = yield* Effect.findFirst(URL_CHECK_PROBES, (probe) =>
        processes
          .run({
            command: "/bin/sh",
            args: ["-c", command],
            stdin: probe.stdin,
            timeout: "30 seconds",
          })
          .pipe(
            Effect.map((result) => result.code !== probe.exitCode),
            Effect.orElseSucceed(() => true),
          ),
      );
      if (Option.isNone(wrong)) {
        yield* fs.remove(webCheckPath, { force: true });
        return command;
      }
      const reason =
        wrong.value.exitCode === 2
          ? "The web check let through a request it must refuse."
          : "The web check couldn't run.";
      yield* Effect.logWarning("LazOS blocked agent browsing: its URL check failed", { reason });
      yield* writeFileStringAtomically({
        filePath: webCheckPath,
        contents: serializeWebCheckFile({ at: DateTime.formatIso(yield* DateTime.now), reason }),
      }).pipe(Effect.provide(context));
      return URL_CHECK_BLOCKED_COMMAND;
    }),
  );

  /** (Re)writes each role's folder, its Claude permission rules and its copy of the profile. */
  const writeAgentWorkspaces = Effect.flatMap(
    Effect.all([control.gates, installUrlCheck]),
    ([{ rules }, urlCheck]: readonly [{ readonly rules: GateRules }, string]) =>
      Effect.forEach(
        LAZOS_AGENT_ROLES,
        (role) =>
          Effect.gen(function* () {
            const claudeDir = path.join(roleDir(role), ".claude");
            yield* fs.makeDirectory(claudeDir, { recursive: true });
            yield* writeFileStringAtomically({
              filePath: path.join(claudeDir, "settings.json"),
              contents: serializeLazosAgentSettings(
                lazosAgentSettings(role, rules, roots, urlCheck),
              ),
            }).pipe(Effect.provide(context));
            if (role === "ask")
              yield* writeFileStringAtomically({
                filePath: path.join(roleDir(role), ASK_INSTRUCTIONS_FILE_NAME),
                contents: buildAskInstructions(roots),
              }).pipe(Effect.provide(context));
            if (role === "chief-chat")
              yield* writeFileStringAtomically({
                filePath: path.join(roleDir(role), CHIEF_CHAT_INSTRUCTIONS_FILE_NAME),
                contents: buildChiefChatInstructions(roots),
              }).pipe(Effect.provide(context));
          }),
        { discard: true },
      ),
  ).pipe(
    Effect.mapError(
      (cause) => new LazosSetupError({ detail: "The LazOS agent folders can't be written", cause }),
    ),
    Effect.andThen(() => syncAboutMe),
    Effect.andThen(() => trustAgentWorkspaces),
  );

  /** Rewrites the agent folders once any agent runs; before that only the profile is copied. */
  const refreshAgentFolders = Effect.gen(function* () {
    if (hasAgents(yield* readConfig)) yield* writeAgentWorkspaces;
    else yield* syncAboutMe;
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("LazOS could not apply its gates to the agent folders", { cause }),
    ),
  );

  const roleProject = Effect.fn("LazosAgentsService.roleProject")(function* (role: LazosAgentRole) {
    const id = `lazos-${role}-${yield* randomUuidV4}`;
    const { project } = yield* projects
      .bootstrap({
        title: ROLE_PROJECT_TITLE[role],
        workspaceRoot: roleDir(role),
        commandId: CommandId.make(id),
        projectId: ProjectId.make(id),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new LazosSetupError({
              detail: `The ${ROLE_PROJECT_TITLE[role]} project can't be created: ${cause.message}`,
              cause,
            }),
        ),
      );
    return project.id;
  });

  const readConfig = fs.readFileString(configPath).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeed("")
          : Effect.fail(new LazosSetupError({ detail: `${configPath} can't be read`, cause })),
    }),
    Effect.map(parseLazosConfig),
  );

  /** A missing file reads as an empty config; only one that doesn't parse stops a setup. */
  const invalidConfig = () =>
    new LazosSetupError({
      detail: `${configPath} isn't valid LazOS config JSON. Fix or remove it, and LazOS makes a new one.`,
    });

  const saveConfig = (next: LazosConfig) =>
    writeFileStringAtomically({
      filePath: configPath,
      contents: serializeLazosConfig(next),
    }).pipe(
      Effect.provide(context),
      Effect.mapError(
        (cause) => new LazosSetupError({ detail: `${configPath} can't be written`, cause }),
      ),
    );

  /**
   * The project for a role added after a source was set up, made the first time it is needed, so
   * an existing setup gets it without running setup again.
   */
  const ensureRoleProject = Effect.fn("LazosAgentsService.ensureRoleProject")(function* (
    role: "polish" | "slack-draft" | "errand-send" | "board-judge",
  ) {
    const current = yield* readConfig;
    if (current === null) return yield* invalidConfig();
    const known =
      role === "polish"
        ? current.polishProjectId
        : role === "errand-send"
          ? current.errandSendProjectId
          : role === "board-judge"
            ? current.boardJudgeProjectId
            : current.slack?.draftProjectId;
    if (known !== undefined) return known;
    yield* writeAgentWorkspaces;
    const projectId = yield* roleProject(role);
    if (role === "polish") yield* saveConfig({ ...current, polishProjectId: projectId });
    else if (role === "errand-send")
      yield* saveConfig({ ...current, errandSendProjectId: projectId });
    else if (role === "board-judge")
      yield* saveConfig({ ...current, boardJudgeProjectId: projectId });
    else if (current.slack !== undefined)
      yield* saveConfig({ ...current, slack: { ...current.slack, draftProjectId: projectId } });
    return projectId;
  }, setupLock.withPermits(1));

  /**
   * Once a send thread ends, each approval the person gave in it goes to the approvals ledger
   * under the Gate kind it names, so a clean record can be suggested for promotion.
   */
  const observeApprovals = Effect.fn("LazosAgentsService.observeApprovals")(
    function* (projectId: string, threadId: string) {
      const thread = { projectId: ProjectId.make(projectId), threadId: ThreadId.make(threadId) };
      yield* threads.waitForThread({ ...thread, timeoutMs: SEND_WAIT_MS });
      const { runtimeRequests, turnItems } = yield* threads.getProjectThreadRecords(
        thread,
        ["runtimeRequests", "turnItems"],
        { turnItemTypes: ["approval_request"] },
      );
      for (const item of turnItems) {
        if (item.type !== "approval_request") continue;
        const request = runtimeRequests.find((entry) => entry.id === item.requestId);
        const kind = gateKindOfRequest(`${item.prompt ?? ""}\n${item.title ?? ""}`);
        if (request?.decision === undefined || request.resolvedAt === null || kind === null)
          continue;
        yield* control.recordApproval({
          kind,
          at: DateTime.formatIso(request.resolvedAt),
          outcome: request.decision.startsWith("accept") ? "approved" : "declined",
          threadId,
        });
      }
    },
    (effect, _projectId, threadId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS could not read a send thread's approvals", { threadId, cause }),
        ),
        Effect.forkDetach,
      ),
  );

  const launchSend = Effect.fn("LazosAgentsService.launchSend")(
    function* (reply: Reply, lazos: LazosConfig, rules: GateRules) {
      const threadId = reply.sendThreadId ?? "";
      const source = reply.source === "slack" ? lazos.slack : lazos.gmail;
      if (source === undefined) return;
      const asDraft = reply.source === "slack" && reply.saveAsDraft === true;
      const newMail = reply.source === "gmail" && reply.errandId !== undefined;
      // An errand's new email runs in its own folder, the only one allowed to send a new email.
      const projectId = asDraft
        ? yield* ensureRoleProject("slack-draft")
        : newMail
          ? yield* ensureRoleProject("errand-send")
          : source.sendProjectId;
      const modelSelection: ModelSelection = {
        instanceId: ProviderInstanceId.make(source.instanceId),
        model: source.sendModel,
      };
      yield* launcher.launch({
        commandId: CommandId.make(`lazos:send:${threadId}`),
        threadId: ThreadId.make(threadId),
        projectId: ProjectId.make(projectId),
        title: asDraft
          ? `Save Slack draft: ${reply.from.name}`
          : reply.errandId !== undefined
            ? `Send errand: ${reply.from.name}`
            : reply.source === "slack"
              ? `Send Slack reply: ${reply.from.name}`
              : `Send reply: ${reply.from.address}`,
        titleRenamed: true,
        modelSelection,
        runtimeMode: AGENT_RUNTIME_MODE,
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: {
          messageId: MessageId.make(`message:lazos:${threadId}`),
          text: asDraft
            ? buildSlackDraftBrief(reply)
            : reply.source === "slack"
              ? buildSlackSendBrief(reply)
              : newMail
                ? buildNewMailSendBrief(reply)
                : buildSendBrief(reply),
          attachments: [],
        },
        createdBy: "system",
        creationSource: "server",
      });
      const gate = SOURCE_GATE[reply.source];
      const at = DateTime.formatIso(yield* DateTime.now);
      yield* control.recordLaunch({
        threadId,
        at,
        cause: asDraft ? "slack-draft" : "reply-send",
        ...(asDraft ? {} : { gate, level: rules[gate] }),
        approvedBy: "you",
        ...(reply.approvedAt === undefined ? {} : { approvedAt: reply.approvedAt }),
        subject: reply.from.name,
      });
      if (!asDraft)
        yield* control.recordApproval({
          kind: gate,
          at: reply.approvedAt ?? at,
          outcome: reply.previousDraft === undefined ? "approved" : "edited",
          threadId,
        });
      yield* observeApprovals(projectId, threadId);
    },
    (effect, reply) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS could not start a send thread", {
            replyId: reply.id,
            cause,
          }).pipe(
            Effect.andThen(
              replies.recordSendReport(
                reply.id,
                { error: "The send thread could not start" },
                reply.sendThreadId ?? "",
              ),
            ),
          ),
        ),
        Effect.ignore({ log: true }),
      ),
  );

  /**
   * A source that is unset or disabled leaves its approved replies waiting; the page says why.
   * So does Pause all agents, and a source whose messages are set to draft only.
   */
  const tick = Effect.gen(function* () {
    if (yield* control.paused) return;
    const lazos = yield* readConfig;
    if (lazos === null) return;
    const { rules } = yield* control.gates;
    const sources = (["gmail", "slack"] as const).filter(
      (source) => sendingReady(lazos, source) && rules[SOURCE_GATE[source]] !== "draft-only",
    );
    if (sources.length === 0) return;
    const claimed = yield* replies.claimSends({
      sources,
      slots: MAX_SENDS_IN_FLIGHT,
      newThreadId: randomUuidV4.pipe(Effect.map((id) => `thread:lazos-send:${id}`)),
    });
    yield* Effect.forEach(claimed, (reply) => launchSend(reply, lazos, rules), {
      concurrency: "unbounded",
      discard: true,
    });
  });

  const taskError = (what: string) => (cause: { readonly message: string }) =>
    new LazosSetupError({ detail: `The ${what} task can't be saved: ${cause.message}`, cause });

  /** The GitHub PRs job, made on once a source is set up; the person can turn it off in Scheduled tasks. */
  const ensureGithubPrs = Effect.fn("LazosAgentsService.ensureGithubPrs")(function* () {
    const current = yield* readConfig;
    const source = current?.gmail ?? current?.slack;
    if (current === null || source === undefined || current.githubPrs !== undefined) return;
    yield* writeAgentWorkspaces;
    const projectId = yield* roleProject("github");
    const gateScript = yield* upkeep.installGate("github-prs");
    const saved = yield* scheduledTasks
      .upsert({
        title: GITHUB_PRS_TASK_TITLE,
        prompt: buildGithubPrsPrompt(),
        enabled: true,
        schedule: { type: "interval", everyMs: DEFAULT_INTERVAL_MINUTES * 60_000 },
        projectId: ProjectId.make(projectId),
        threadId: null,
        threadMode: "fresh_session",
        workspaceStrategy: { type: "root" },
        modelSelection: {
          instanceId: ProviderInstanceId.make(source.instanceId),
          model: source.draftModel,
        },
        runtimeMode: AGENT_RUNTIME_MODE,
        interactionMode: "default",
        gateScript,
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(Effect.mapError(taskError("GitHub PRs")));
    yield* saveConfig({ ...current, githubPrs: { projectId, scheduledTaskId: saved.task.id } });
  });

  /** A role's project at its folder: the one a run that stopped halfway left, else a new one. */
  const projectAt = (role: LazosAgentRole) =>
    projects.getByWorkspaceRoot(roleDir(role)).pipe(
      Effect.orElseSucceed(() => Option.none()),
      Effect.flatMap((found) =>
        Option.isSome(found) ? Effect.succeed(found.value.id as string) : roleProject(role),
      ),
    );

  /**
   * A scheduled task for a LazOS job behind its gate script (which skips runs while paused), made
   * on, reusing one with the same title in the same project, so a restart never duplicates it and
   * never changes the person's on or off.
   */
  const jobTask = Effect.fn("LazosAgentsService.jobTask")(function* (
    source: { readonly instanceId: string; readonly draftModel: string },
    job: Parameters<typeof upkeep.installGate>[0],
    task: {
      readonly title: string;
      readonly prompt: string;
      readonly schedule: ScheduledTaskSchedule;
      readonly projectId: string;
      readonly threadMode?: "new_thread" | "fresh_session";
    },
  ) {
    const { tasks: existingTasks } = yield* scheduledTasks
      .list()
      .pipe(Effect.mapError(taskError(task.title)));
    const gateScript = yield* upkeep.installGate(job);
    const existing = existingTasks.find(
      (entry) => entry.title === task.title && entry.projectId === task.projectId,
    );
    if (existing !== undefined) return existing.id as string;
    const saved = yield* scheduledTasks
      .upsert({
        title: task.title,
        prompt: task.prompt,
        enabled: true,
        schedule: task.schedule,
        projectId: ProjectId.make(task.projectId),
        threadId: null,
        threadMode: task.threadMode ?? "new_thread",
        workspaceStrategy: { type: "root" },
        modelSelection: {
          instanceId: ProviderInstanceId.make(source.instanceId),
          model: source.draftModel,
        },
        runtimeMode: AGENT_RUNTIME_MODE,
        interactionMode: "default",
        gateScript,
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(Effect.mapError(taskError(task.title)));
    return saved.task.id as string;
  });

  /**
   * The look-around and the Today templates, made on once a source is set up (they run on its
   * Claude instance); the person can turn each off in Scheduled tasks.
   */
  const ensureToday = Effect.fn("LazosAgentsService.ensureToday")(function* () {
    const current = yield* readConfig;
    const source = current?.gmail ?? current?.slack;
    if (current === null || source === undefined || current.today !== undefined) return;
    yield* writeAgentWorkspaces;
    const lookAroundProjectId = yield* projectAt("look-around");
    const templatesProjectId = yield* projectAt("templates");
    const lookAroundTaskId = yield* jobTask(source, "look-around", {
      title: LOOK_AROUND_TASK_TITLE,
      prompt: buildLookAroundPrompt(),
      schedule: { type: "interval", everyMs: LOOK_AROUND_INTERVAL_MS },
      projectId: lookAroundProjectId,
    });
    const templateTaskIds: Record<string, string> = {};
    for (const template of TODAY_TEMPLATES)
      templateTaskIds[template.job] = yield* jobTask(source, template.job, {
        ...template,
        projectId: templatesProjectId,
      });
    yield* saveConfig({
      ...current,
      today: { lookAroundProjectId, templatesProjectId, lookAroundTaskId, templateTaskIds },
    });
  });

  /** The sprint Watch and the Projects review, made on once a source is set up. */
  const ensureProjects = Effect.fn("LazosAgentsService.ensureProjects")(function* () {
    const current = yield* readConfig;
    const source = current?.gmail ?? current?.slack;
    if (current === null || source === undefined || current.projects !== undefined) return;
    yield* writeAgentWorkspaces;
    const watchProjectId = yield* projectAt("sprint-watch");
    const reviewProjectId = yield* projectAt("projects");
    const watchTaskId = yield* jobTask(source, "sprint-watch", {
      title: SPRINT_WATCH_TASK_TITLE,
      prompt: buildSprintWatchPrompt(),
      schedule: SPRINT_WATCH_SCHEDULE,
      projectId: watchProjectId,
    });
    const reviewTaskId = yield* jobTask(source, "projects-review", {
      title: PROJECTS_REVIEW_TASK_TITLE,
      prompt: buildProjectsReviewPrompt(),
      schedule: PROJECTS_REVIEW_SCHEDULE,
      projectId: reviewProjectId,
    });
    // Re-read: ensureToday may have saved the config since.
    const latest = (yield* readConfig) ?? current;
    yield* saveConfig({
      ...latest,
      projects: { watchProjectId, reviewProjectId, watchTaskId, reviewTaskId },
    });
  });

  /** The Brain review, made on once a source is set up. */
  const ensureLearning = Effect.fn("LazosAgentsService.ensureLearning")(function* () {
    const current = yield* readConfig;
    const source = current?.gmail ?? current?.slack;
    if (current === null || source === undefined || current.learning !== undefined) return;
    yield* writeAgentWorkspaces;
    const reviewProjectId = yield* projectAt("brain-review");
    const reviewTaskId = yield* jobTask(source, "brain-review", {
      title: BRAIN_REVIEW_TASK_TITLE,
      prompt: buildBrainReviewPrompt(),
      schedule: BRAIN_REVIEW_SCHEDULE,
      projectId: reviewProjectId,
    });
    // Re-read: the other jobs may have saved the config since.
    const latest = (yield* readConfig) ?? current;
    yield* saveConfig({ ...latest, learning: { reviewProjectId, reviewTaskId } });
  });

  /** The chief of staff: one task that wakes on events and a work-hours heartbeat. */
  const ensureChief = Effect.fn("LazosAgentsService.ensureChief")(function* () {
    const current = yield* readConfig;
    const source = current?.gmail ?? current?.slack;
    if (current === null || source === undefined || current.chief !== undefined) return;
    yield* writeAgentWorkspaces;
    const projectId = yield* projectAt("chief");
    const taskId = yield* jobTask(source, "chief", {
      title: CHIEF_TASK_TITLE,
      prompt: buildChiefPrompt(),
      schedule: { type: "interval", everyMs: CHIEF_INTERVAL_MS },
      projectId,
      threadMode: "fresh_session",
    });
    const latest = (yield* readConfig) ?? current;
    yield* saveConfig({ ...latest, chief: { projectId, taskId } });
  });

  /**
   * Once per setup made while proactive jobs started off: turns on each LazOS job the person never
   * touched (never edited, never run). One they turned off, or on and off again, stays as it is.
   */
  const turnOnProactive = Effect.fn("LazosAgentsService.turnOnProactive")(function* () {
    const current = yield* readConfig;
    if (current === null || current.proactiveSince !== undefined) return;
    if (current.gmail === undefined && current.slack === undefined) return;
    const jobs = SchedulerUpkeepService.jobsByTask(current);
    const { tasks } = yield* scheduledTasks.list().pipe(Effect.mapError(taskError("proactive")));
    const prepTaskId = current.meetingPrep?.scheduledTaskId;
    let prepOn = false;
    for (const task of tasks) {
      if (!jobs.has(task.id) || task.enabled || task.lastRunAt !== null) continue;
      // Meeting prep re-places its one task before each meeting, so a never-run task counts as
      // untouched; it was off by default before.
      if (task.id === prepTaskId) {
        if (current.meetingPrep?.enabled === true || current.meetingPrep?.switchedOff === true)
          continue;
        prepOn = true;
      } else if (task.updatedAt !== task.createdAt || task.schedule.type === "once") continue;
      yield* scheduledTasks
        .setEnabled({ id: task.id, enabled: true })
        .pipe(Effect.mapError(taskError(task.title)));
    }
    const latest = (yield* readConfig) ?? current;
    yield* saveConfig({
      ...latest,
      ...(prepOn && latest.meetingPrep !== undefined
        ? { meetingPrep: { ...latest.meetingPrep, enabled: true } }
        : {}),
      proactiveSince: DateTime.formatIso(yield* DateTime.now),
    });
  });

  /** The proactive jobs, made once a source is set up. */
  const ensureOffJobs = Effect.all(
    [
      ensureGithubPrs().pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS could not add its GitHub PRs job", { cause }),
        ),
      ),
      ensureToday().pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS could not add its Today jobs", { cause }),
        ),
      ),
      ensureProjects().pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS could not add its Projects jobs", { cause }),
        ),
      ),
      ensureLearning().pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS could not add its Brain review job", { cause }),
        ),
      ),
      ensureChief().pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS could not add its chief of staff", { cause }),
        ),
      ),
    ],
    { discard: true },
  ).pipe(
    Effect.andThen(
      turnOnProactive().pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS could not turn on its proactive jobs", { cause }),
        ),
      ),
    ),
  );

  const scheduleMeetingPrep: LazosAgentsService["Service"]["scheduleMeetingPrep"] = Effect.fn(
    "LazosAgentsService.scheduleMeetingPrep",
  )(function* ({ meetings, leadMinutes }) {
    const next = nextMeetingPrep(meetings, yield* Clock.currentTimeMillis, leadMinutes ?? 15);
    if (next === null) return null;
    const current = yield* readConfig;
    if (current === null) return yield* invalidConfig();
    const source = current.gmail ?? current.slack;
    if (source === undefined)
      return yield* new LazosSetupError({
        detail: "Meeting prep needs LazOS Gmail or Slack set up first.",
      });
    yield* writeAgentWorkspaces;
    const projectId = current.meetingPrep?.projectId ?? (yield* roleProject("meeting-prep"));
    const taskId = current.meetingPrep?.scheduledTaskId;
    // A spent one-time task is deleted, so the person's on/off choice is kept in the config too.
    const existing =
      taskId === undefined
        ? null
        : yield* scheduledTasks
            .find(ScheduledTaskId.make(taskId))
            .pipe(Effect.orElseSucceed(() => null));
    const enabled = existing?.enabled ?? current.meetingPrep?.enabled ?? true;
    // On before and off now: the person switched it off.
    const switchedOff =
      current.meetingPrep?.switchedOff === true ||
      (existing?.enabled === false && current.meetingPrep?.enabled === true);
    const gateScript = yield* upkeep.installGate("meeting-prep");
    const saved = yield* scheduledTasks
      .upsert({
        ...(existing === null ? {} : { id: existing.id }),
        title: MEETING_PREP_TASK_TITLE,
        prompt: buildMeetingPrepPrompt(next.meeting),
        enabled,
        schedule: { type: "once", runAt: next.runAt },
        projectId: ProjectId.make(projectId),
        threadId: null,
        threadMode: "new_thread",
        workspaceStrategy: { type: "root" },
        modelSelection: {
          instanceId: ProviderInstanceId.make(source.instanceId),
          model: source.draftModel,
        },
        runtimeMode: AGENT_RUNTIME_MODE,
        interactionMode: "default",
        gateScript,
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(Effect.mapError(taskError("meeting prep")));
    yield* saveConfig({
      ...current,
      meetingPrep: {
        projectId,
        scheduledTaskId: saved.task.id,
        enabled,
        ...(switchedOff ? { switchedOff: true } : {}),
      },
    });
    return { runAt: next.runAt, title: next.meeting.title };
  }, setupLock.withPermits(1));

  /**
   * Links errand answers that arrived in Replies, and tells the Ask thread about each one the
   * person asked to hear of. Paused, the notices wait; with no Ask thread, Home still shows them.
   */
  /**
   * Tells a person-facing thread that someone answered an errand: the thread that made it, else
   * the chief chat, else Ask. The scheduled chief's runs have no reader, so its errands go to the
   * chat. An errand stays unnotified, and is tried again, until some thread is told.
   */
  const errandsPass = Effect.gen(function* () {
    const notices = yield* ask.sync;
    if (notices.length === 0 || (yield* control.paused)) return;
    const current = yield* readConfig;
    const liveProject = (threadId: string) =>
      threads.getThreadShell(ThreadId.make(threadId)).pipe(
        Effect.map((shell) =>
          shell === null || shell.archivedAt !== null || shell.deletedAt !== null
            ? null
            : (shell.projectId as string),
        ),
        Effect.orElseSucceed(() => null),
      );
    for (const errand of notices) {
      const candidates = [errand.threadId, current?.chiefChat?.threadId, current?.ask?.threadId];
      let told = false;
      for (const threadId of candidates) {
        if (threadId === undefined || told) continue;
        const projectId = yield* liveProject(threadId);
        if (projectId === null || projectId === current?.chief?.projectId) continue;
        const id = `lazos-notice:${errand.id}:${threadId}`;
        told = yield* threads
          .sendToThread({
            projectId: ProjectId.make(projectId),
            threadId: ThreadId.make(threadId),
            commandId: CommandId.make(id),
            messageId: MessageId.make(`message:${id}`),
            text: buildErrandNotice(errand),
            attachments: [],
            mode: "queue",
            createdBy: "system",
            creationSource: "server",
          })
          .pipe(
            Effect.as(true),
            Effect.catchCause((cause) =>
              Effect.logWarning("LazOS could not tell a thread about an errand", {
                errandId: errand.id,
                threadId,
                cause,
              }).pipe(Effect.as(false)),
            ),
          );
      }
      if (told) yield* ask.markNotified([errand.id]);
    }
  });

  const askThreadId: LazosAgentsService["Service"]["askThreadId"] = readConfig.pipe(
    Effect.map((current) => current?.ask?.threadId ?? null),
    Effect.orElseSucceed(() => null),
  );

  /**
   * The Claude instance an agent the person opens runs on: Gmail's, then Slack's, then the first
   * Claude Code instance found, so Ask and the chief chat need no Gmail or Slack. Its name goes in
   * the thread's title, so a wrong pick is easy to spot.
   */
  const personInstance = Effect.fn("LazosAgentsService.personInstance")(function* (
    current: LazosConfig,
  ) {
    const usable = (yield* providers.getProviders).filter(
      (provider) => provider.driver === "claudeAgent" && provider.enabled && provider.installed,
    );
    const instance =
      [current.gmail?.instanceId, current.slack?.instanceId]
        .flatMap((id) =>
          usable.filter((provider) => id !== undefined && provider.instanceId === id),
        )
        .at(0) ?? usable[0];
    if (instance === undefined)
      return yield* new LazosSetupError({
        detail: "LazOS needs a Claude Code provider. Turn one on in Settings, then try again.",
      });
    return {
      instanceId: instance.instanceId as string,
      name: instance.displayName ?? (instance.instanceId as string),
    };
  });

  /**
   * A thread the person opens from LazOS and keeps pinned: the current one while it lives, else a
   * new one in the role's folder, pinned. `fresh` always starts a new one and unpins the old.
   */
  const openPinned = Effect.fn("LazosAgentsService.openPinned")(function* (
    kind: "ask" | "chiefChat",
    fresh: boolean | undefined,
  ) {
    const current = yield* readConfig;
    if (current === null) return yield* invalidConfig();
    const known = current[kind];
    if (known !== undefined && fresh !== true) {
      const shell = yield* threads.getThreadShell(ThreadId.make(known.threadId)).pipe(
        Effect.mapError(
          (cause) =>
            new LazosSetupError({
              detail: `The ${kind === "ask" ? "Ask" : "chief of staff"} thread can't be read right now. Try again.`,
              cause,
            }),
        ),
      );
      if (shell !== null && shell.archivedAt === null && shell.deletedAt === null) return known;
    }
    const role = kind === "ask" ? "ask" : "chief-chat";
    const label = kind === "ask" ? "Ask" : "chief of staff";
    const instance = yield* personInstance(current);
    const modelSelection: ModelSelection = {
      instanceId: ProviderInstanceId.make(instance.instanceId),
      model: kind === "ask" ? ASK_MODEL : CHIEF_CHAT_MODEL,
    };
    yield* writeAgentWorkspaces;
    const projectId = yield* projectAt(role);
    const threadId = `thread:lazos-${role}:${yield* randomUuidV4}`;
    yield* launcher
      .launch({
        commandId: CommandId.make(`lazos:${role}:${threadId}`),
        threadId: ThreadId.make(threadId),
        projectId: ProjectId.make(projectId),
        title: `${kind === "ask" ? ASK_THREAD_TITLE : CHIEF_CHAT_THREAD_TITLE} (${instance.name})`,
        titleRenamed: true,
        modelSelection,
        runtimeMode: AGENT_RUNTIME_MODE,
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(
        Effect.mapError(
          (cause) => new LazosSetupError({ detail: `The ${label} thread could not start.`, cause }),
        ),
      );
    const index = yield* threads.listActiveShellIndex().pipe(Effect.orElseSucceed(() => []));
    const orderKey = topOfPinnedRunOrderKey(
      index.flatMap((entry) => (entry.pinnedAt == null ? [] : [entry.pinOrderKey])),
    );
    const pin = (type: "thread.pin" | "thread.unpin", id: string) =>
      randomUuidV4.pipe(
        Effect.flatMap((uuid) =>
          threads.dispatch({
            type,
            commandId: CommandId.make(`lazos:${role}-${type}:${uuid}`),
            threadId: ThreadId.make(id),
            ...(type === "thread.pin" && orderKey ? { orderKey } : {}),
          }),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning(`LazOS could not pin or unpin a ${label} thread`, {
            threadId: id,
            cause,
          }),
        ),
      );
    yield* pin("thread.pin", threadId);
    if (known !== undefined) yield* pin("thread.unpin", known.threadId);
    const opened = { projectId, threadId };
    // Re-read: a job may have saved the config while the thread started.
    const latest = yield* readConfig;
    if (latest === null) return yield* invalidConfig();
    yield* saveConfig({ ...latest, [kind]: opened });
    return opened;
  }, setupLock.withPermits(1));

  const openAsk: LazosAgentsService["Service"]["openAsk"] = ({ fresh }) => openPinned("ask", fresh);

  const openChiefChat: LazosAgentsService["Service"]["openChiefChat"] = ({ fresh }) =>
    openPinned("chiefChat", fresh);

  const start: LazosAgentsService["Service"]["start"] = () =>
    upkeep.start().pipe(
      Effect.andThen(control.start()),
      Effect.andThen(forkParked(watchLazosDir)),
      Effect.andThen(
        forkParked(
          Effect.gen(function* () {
            // Keeps an existing setup's permission rules current after an update.
            if (hasAgents(yield* readConfig)) yield* writeAgentWorkspaces;
            yield* ensureOffJobs.pipe(setupLock.withPermits(1));
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("LazOS could not refresh its agent folders", { cause }),
            ),
            Effect.andThen(
              Effect.forever(
                errandsPass.pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("the LazOS errands pass failed", { cause }),
                  ),
                  Effect.andThen(tick),
                  Effect.catchCause((cause) =>
                    Effect.logWarning("the LazOS sender pass failed", { cause }),
                  ),
                  Effect.andThen(
                    replies.approvals.pipe(
                      Effect.timeoutOrElse({ duration: TICK, orElse: () => Effect.void }),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );

  /**
   * The setup both sources share: checks the input, (re)writes the agent folders, creates the
   * source's two projects and saves its inbox task. Returns the source's config with the task id.
   */
  const setupSource = Effect.fn("LazosAgentsService.setupSource")(function* (
    source: ReplySource,
    input: LazosSetupInput,
    task: {
      readonly title: string;
      readonly prompt: string;
      readonly job: "gmail-inbox" | "slack-inbox";
    },
  ) {
    const connector = source === "slack" ? "Slack" : "Gmail";
    const intervalMinutes = input.intervalMinutes ?? DEFAULT_INTERVAL_MINUTES;
    if (!Number.isInteger(intervalMinutes) || intervalMinutes < 1)
      return yield* new LazosSetupError({
        detail: "`intervalMinutes` must be a whole number of at least 1.",
      });
    const known = (yield* providers.getProviders).some(
      (provider) => provider.instanceId === input.instanceId && provider.driver === "claudeAgent",
    );
    if (!known)
      return yield* new LazosSetupError({
        detail: `No Claude Code instance ${input.instanceId}. Use a Claude Code instance with the ${connector} connector.`,
      });
    const current = yield* readConfig;
    if (current === null) return yield* invalidConfig();
    const previous = current[source];
    yield* writeAgentWorkspaces;
    const roles = SOURCE_ROLES[source];
    const config: LazosGmailConfig = {
      enabled: input.enabled ?? true,
      inboxProjectId: yield* roleProject(roles.inbox),
      sendProjectId: yield* roleProject(roles.send),
      instanceId: input.instanceId,
      draftModel: input.draftModel ?? previous?.draftModel ?? DEFAULT_MODEL,
      sendModel: input.sendModel ?? previous?.sendModel ?? DEFAULT_MODEL,
      intervalMinutes,
      setUpAt:
        previous === undefined ? DateTime.formatIso(yield* DateTime.now) : (previous.setUpAt ?? ""),
    };
    const gateScript = yield* upkeep.installGate(task.job);
    const saved = yield* scheduledTasks
      .upsert({
        ...(previous?.scheduledTaskId === undefined
          ? {}
          : { id: ScheduledTaskId.make(previous.scheduledTaskId) }),
        title: task.title,
        prompt: task.prompt,
        enabled: config.enabled,
        schedule: { type: "interval", everyMs: intervalMinutes * 60_000 },
        projectId: ProjectId.make(config.inboxProjectId),
        threadId: null,
        threadMode: "fresh_session",
        workspaceStrategy: { type: "root" },
        modelSelection: {
          instanceId: ProviderInstanceId.make(config.instanceId),
          model: config.draftModel,
        },
        runtimeMode: AGENT_RUNTIME_MODE,
        interactionMode: "default",
        gateScript,
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new LazosSetupError({
              detail: `The ${connector} inbox task can't be saved: ${cause.message}`,
              cause,
            }),
        ),
      );
    return { current, config: { ...config, scheduledTaskId: saved.task.id } };
  });

  const setupGmail: LazosAgentsService["Service"]["setupGmail"] = Effect.fn(
    "LazosAgentsService.setupGmail",
  )(function* (input) {
    const { current, config } = yield* setupSource("gmail", input, {
      title: GMAIL_TASK_TITLE,
      job: "gmail-inbox",
      prompt: buildIngestPrompt({ aboutMePath: aboutMePath("inbox") }),
    });
    yield* saveConfig({ ...current, gmail: config });
    yield* ensureOffJobs;
    return config;
  }, setupLock.withPermits(1));

  const setupSlack: LazosAgentsService["Service"]["setupSlack"] = Effect.fn(
    "LazosAgentsService.setupSlack",
  )(function* ({ userId, ...input }) {
    if (!SLACK_USER_ID.test(userId))
      return yield* new LazosSetupError({
        detail: "`userId` must be the person's Slack user id, like U0123ABCD.",
      });
    const { current, config } = yield* setupSource("slack", input, {
      title: SLACK_TASK_TITLE,
      job: "slack-inbox",
      prompt: buildSlackIngestPrompt({ aboutMePath: aboutMePath("slack-inbox"), userId }),
    });
    const draftProjectId = current.slack?.draftProjectId;
    const slack: LazosSlackConfig = {
      ...config,
      userId,
      ...(draftProjectId === undefined ? {} : { draftProjectId }),
    };
    yield* saveConfig({ ...current, slack });
    yield* ensureOffJobs;
    return slack;
  }, setupLock.withPermits(1));

  const polish: LazosAgentsService["Service"]["polish"] = Effect.fn("LazosAgentsService.polish")(
    function* (id, request) {
      const reply = (yield* replies.read.pipe(
        Effect.mapError((cause) => new LazosSetupError({ detail: cause.message, cause })),
      )).replies[id];
      if (reply === undefined)
        return yield* new LazosSetupError({ detail: `No reply with id ${id}.` });
      if (yield* control.paused)
        return yield* new LazosSetupError({
          detail: "LazOS agents are paused. Unpause them on Home to polish.",
        });
      const lazos = yield* readConfig;
      // Any source's setup will do: the polish agent uses no connector, only the instance.
      const source = lazos?.[reply.source] ?? lazos?.gmail ?? lazos?.slack;
      if (source === undefined)
        return yield* new LazosSetupError({
          detail: "Polishing needs LazOS Gmail or Slack set up first.",
        });
      const projectId = yield* ensureRoleProject("polish");
      const threadId = `thread:lazos-polish:${yield* randomUuidV4}`;
      const started = yield* replies
        .startPolish(id, request, threadId)
        .pipe(Effect.mapError((cause) => new LazosSetupError({ detail: cause.message, cause })));
      if (started.polishing === undefined) return started;
      yield* launcher
        .launch({
          commandId: CommandId.make(`lazos:polish:${threadId}`),
          threadId: ThreadId.make(threadId),
          projectId: ProjectId.make(projectId),
          title: `Polish reply: ${reply.from.name}`,
          titleRenamed: true,
          modelSelection: {
            instanceId: ProviderInstanceId.make(source.instanceId),
            model: source.draftModel,
          },
          runtimeMode: AGENT_RUNTIME_MODE,
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          initialMessage: {
            messageId: MessageId.make(`message:lazos:${threadId}`),
            text: buildPolishBrief(started, started.polishing),
            attachments: [],
          },
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(
          Effect.catchCause((cause) =>
            replies
              .cancelPolish(id, threadId)
              .pipe(
                Effect.ignore,
                Effect.andThen(
                  Effect.fail(
                    new LazosSetupError({ detail: "The polish agent could not start.", cause }),
                  ),
                ),
              ),
          ),
        );
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* control.recordLaunch({
        threadId,
        at: now,
        cause: "polish",
        approvedBy: "you",
        approvedAt: now,
        subject: reply.from.name,
      });
      return started;
    },
  );

  const SOURCE_NAME = { gmail: "Gmail", slack: "Slack" } as const satisfies Record<
    ReplySource,
    string
  >;
  /** Setup threads whose report is being applied, so a second report or the watcher waits out. */
  const reporting = new Set<string>();

  /** Saves the end of the setup run `threadId`, unless another run replaced it or it ended. */
  const finishSetupRun = Effect.fn("LazosAgentsService.finishSetupRun")(function* (
    threadId: string,
    checks: Partial<Record<ReplySource, LazosSetupCheck>>,
  ) {
    const latest = yield* readConfig;
    const run = latest?.setupRun;
    if (latest === null || run?.threadId !== threadId || run.finishedAt !== undefined) return run;
    const finished: LazosSetupRun = {
      ...run,
      ...checks,
      finishedAt: DateTime.formatIso(yield* DateTime.now),
    };
    yield* saveConfig({ ...latest, setupRun: finished });
    return finished;
  }, setupLock.withPermits(1));

  /** Ends a setup run whose agent stopped, or ran out of time, without reporting. */
  const watchSetupRun = Effect.fn("LazosAgentsService.watchSetupRun")(
    function* (run: LazosSetupRun) {
      const { timedOut, run: agentRun } = yield* threads.waitForThread({
        projectId: ProjectId.make(run.projectId),
        threadId: ThreadId.make(run.threadId),
        timeoutMs: SETUP_WAIT_MS,
      });
      // No run to wait on: Home treats the setup as over once its wait is up.
      if (agentRun === null || reporting.has(run.threadId)) return;
      const detail = timedOut
        ? "The setup agent didn't report back in time. Open its thread to see why, then try again."
        : "The setup agent stopped without reporting. Open its thread to see why, then try again.";
      yield* finishSetupRun(
        run.threadId,
        Object.fromEntries(run.sources.map((source) => [source, { ok: false, detail }])),
      );
    },
    (effect, run) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS could not watch its setup thread", {
            threadId: run.threadId,
            cause,
          }),
        ),
        Effect.forkDetach,
      ),
  );

  const startSetup: LazosAgentsService["Service"]["startSetup"] = Effect.fn(
    "LazosAgentsService.startSetup",
  )(function* () {
    const current = yield* readConfig;
    if (current === null) return yield* invalidConfig();
    if (
      current.setupRun !== undefined &&
      setupRunning(current.setupRun, yield* Clock.currentTimeMillis)
    )
      return current.setupRun;
    const sources = missingSources(current);
    if (sources.length === 0)
      return yield* new LazosSetupError({ detail: "Gmail and Slack are already set up." });
    if (yield* control.paused)
      return yield* new LazosSetupError({
        detail: "LazOS agents are paused. Unpause them on Home to set up Gmail and Slack.",
      });
    const { instanceId } = yield* personInstance(current);
    const model = DEFAULT_MODEL;
    yield* writeAgentWorkspaces;
    const projectId = yield* projectAt("setup");
    const threadId = `thread:lazos-setup:${yield* randomUuidV4}`;
    const run: LazosSetupRun = {
      threadId,
      projectId,
      startedAt: DateTime.formatIso(yield* DateTime.now),
      instanceId,
      model,
      sources,
    };
    // Saved first, so a report that comes back at once finds its run.
    yield* saveConfig({ ...current, setupRun: run });
    yield* launcher
      .launch({
        commandId: CommandId.make(`lazos:setup:${threadId}`),
        threadId: ThreadId.make(threadId),
        projectId: ProjectId.make(projectId),
        title: SETUP_THREAD_TITLE,
        titleRenamed: true,
        modelSelection: { instanceId: ProviderInstanceId.make(instanceId), model },
        runtimeMode: AGENT_RUNTIME_MODE,
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: {
          messageId: MessageId.make(`message:lazos:${threadId}`),
          text: buildSetupBrief(sources),
          attachments: [],
        },
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(
        Effect.catchCause((cause) =>
          saveConfig({ ...current, setupRun: { ...run, finishedAt: run.startedAt } }).pipe(
            Effect.ignore,
            Effect.andThen(
              Effect.fail(
                new LazosSetupError({ detail: "The setup agent could not start.", cause }),
              ),
            ),
          ),
        ),
      );
    yield* watchSetupRun(run);
    return run;
  }, setupLock.withPermits(1));

  /** Sets up one source the agent proved works; a failure here becomes that source's result. */
  const setupChecked = Effect.fn("LazosAgentsService.setupChecked")(function* (
    source: ReplySource,
    run: LazosSetupRun,
    report: SetupReport,
  ) {
    const check = report[source];
    if (check?.ok !== true)
      return {
        ok: false,
        detail: check?.detail ?? `The setup agent couldn't reach ${SOURCE_NAME[source]}.`,
      } satisfies LazosSetupCheck;
    if ((yield* readConfig)?.[source] !== undefined) return { ok: true } satisfies LazosSetupCheck;
    const input = { instanceId: run.instanceId, draftModel: run.model, sendModel: run.model };
    const userId = report.slackUserId;
    const done =
      source === "gmail"
        ? setupGmail(input)
        : userId === undefined
          ? Effect.fail(new LazosSetupError({ detail: "The setup agent found no Slack user id." }))
          : setupSlack({ ...input, userId });
    return yield* done.pipe(
      Effect.as({ ok: true } satisfies LazosSetupCheck),
      Effect.catch((error) =>
        Effect.succeed({ ok: false, detail: error.detail } satisfies LazosSetupCheck),
      ),
    );
  });

  const reportSetup: LazosAgentsService["Service"]["reportSetup"] = Effect.fn(
    "LazosAgentsService.reportSetup",
  )(function* (threadId, report) {
    const run = yield* Effect.gen(function* () {
      const found = (yield* readConfig)?.setupRun;
      if (found === undefined || found.threadId !== threadId || threadId === "")
        return yield* new LazosSetupError({
          detail: "This thread wasn't started to report LazOS setup.",
        });
      if (found.finishedAt !== undefined || reporting.has(threadId))
        return yield* new LazosSetupError({
          detail: "This setup already ended. Start a new one from Home.",
        });
      reporting.add(threadId);
      return found;
    }).pipe(setupLock.withPermits(1));
    const checks = yield* Effect.forEach(run.sources, (source) =>
      setupChecked(source, run, report).pipe(Effect.map((check) => [source, check] as const)),
    );
    const finished = yield* finishSetupRun(threadId, Object.fromEntries(checks)).pipe(
      Effect.ensuring(Effect.sync(() => reporting.delete(threadId))),
    );
    return finished ?? run;
  });

  const chiefCaller: LazosAgentsService["Service"]["chiefCaller"] = Effect.fn(
    "LazosAgentsService.chiefCaller",
  )(
    function* (threadId: string) {
      const current = yield* readConfig;
      const shell = yield* threads.getThreadShell(ThreadId.make(threadId));
      if (current === null || shell === null || shell.deletedAt !== null) return null;
      const { chief, chiefChat } = current;
      if (chiefChat?.threadId === threadId && shell.projectId === chiefChat.projectId)
        return "chat";
      if (chief === undefined || shell.projectId !== chief.projectId) return null;
      const task = yield* scheduledTasks.find(ScheduledTaskId.make(chief.taskId));
      if (task === null) return null;
      if (task.threadId === threadId) return "task";
      // The first run may call a tool before the task is bound to its thread.
      const { messages } = yield* threads.getThreadRecords(ThreadId.make(threadId), ["messages"]);
      return messages.some((message) => message.scheduledTaskId === chief.taskId) ? "task" : null;
    },
    Effect.orElseSucceed(() => null),
  );

  return LazosAgentsService.of({
    start,
    setupGmail,
    setupSlack,
    startSetup,
    reportSetup,
    scheduleMeetingPrep,
    polish,
    openAsk,
    askThreadId,
    openChiefChat,
    boardJudgeProject: ensureRoleProject("board-judge"),
    chiefCaller,
  });
});

export const layer = Layer.effect(LazosAgentsService, make).pipe(
  Layer.provideMerge(SchedulerUpkeepService.layer),
  Layer.provideMerge(LazosControlService.layer),
  Layer.provide(ProcessRunner.layer),
);
