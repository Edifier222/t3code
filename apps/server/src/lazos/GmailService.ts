/**
 * LazOS's Gmail, in and out. In: a scheduled task reads new mail and fills Replies. Out: each
 * approved Gmail reply gets its own narrow send thread at once, so nothing is sent without the
 * person's approval and every send reports what Gmail actually sent.
 */
import {
  CommandId,
  type ModelSelection,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  ABOUT_ME_FILE_NAME,
  gmailSendingReady,
  LAZOS_CONFIG_FILE_NAME,
  type LazosConfig,
  type LazosGmailConfig,
  parseLazosConfig,
  type Reply,
  serializeLazosConfig,
} from "@t3tools/shared/replies";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import * as NodeOS from "node:os";

import * as ServerConfig from "../config.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../serverActivation.ts";
import { buildIngestPrompt, buildSendBrief, GMAIL_TASK_TITLE } from "./gmailPrompts.ts";
import {
  LAZOS_AGENT_ROLES,
  LAZOS_AGENTS_DIR,
  type LazosAgentRole,
  lazosAgentSettings,
  serializeLazosAgentSettings,
  trustClaudeProjects,
} from "./agentWorkspaces.ts";
import * as RepliesService from "./RepliesService.ts";

export class GmailSetupError extends Schema.TaggedError<GmailSetupError>()("GmailSetupError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

export interface GmailSetupInput {
  readonly instanceId: string;
  readonly draftModel?: string | undefined;
  readonly sendModel?: string | undefined;
  readonly intervalMinutes?: number | undefined;
  readonly enabled?: boolean | undefined;
}

export class GmailService extends Context.Service<
  GmailService,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** Saves the Gmail config and creates or updates the one inbox task. */
    readonly setup: (input: GmailSetupInput) => Effect.Effect<LazosGmailConfig, GmailSetupError>;
  }
>()("t3/lazos/GmailService") {}

const TICK = Duration.seconds(5);
const MAX_SENDS_IN_FLIGHT = 2;
const DEFAULT_MODEL = "claude-sonnet-4-6";
const DEFAULT_INTERVAL_MINUTES = 5;
/** Both agents read untrusted mail: anything their folder's allowlist misses asks the person. */
const AGENT_RUNTIME_MODE = "approval-required";
const ROLE_PROJECT_TITLE: Record<LazosAgentRole, string> = {
  inbox: "LazOS inbox",
  send: "LazOS send",
};

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const replies = yield* RepliesService.RepliesService;
  const launcher = yield* ThreadLaunchService.ThreadLaunchService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const projects = yield* ProjectService.ProjectService;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();

  const configPath = path.join(config.lazosDir, LAZOS_CONFIG_FILE_NAME);
  const setupLock = yield* Semaphore.make(1);
  const roleDir = (role: LazosAgentRole) => path.join(config.lazosDir, LAZOS_AGENTS_DIR, role);
  // Inside the inbox agent's own folder, so reading it never needs a permission prompt.
  const aboutMePath = path.join(roleDir("inbox"), ABOUT_ME_FILE_NAME);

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

  /** (Re)writes each role's folder and its Claude permission rules. */
  const writeAgentWorkspaces = Effect.forEach(
    LAZOS_AGENT_ROLES,
    (role) =>
      Effect.gen(function* () {
        const claudeDir = path.join(roleDir(role), ".claude");
        yield* fs.makeDirectory(claudeDir, { recursive: true });
        yield* writeFileStringAtomically({
          filePath: path.join(claudeDir, "settings.json"),
          contents: serializeLazosAgentSettings(lazosAgentSettings(role)),
        }).pipe(Effect.provide(context));
      }),
    { discard: true },
  ).pipe(
    Effect.mapError(
      (cause) => new GmailSetupError({ detail: "The LazOS agent folders can't be written", cause }),
    ),
    Effect.andThen(() => trustAgentWorkspaces),
  );

  const roleProject = Effect.fn("GmailService.roleProject")(function* (role: LazosAgentRole) {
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
            new GmailSetupError({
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
          : Effect.fail(new GmailSetupError({ detail: `${configPath} can't be read`, cause })),
    }),
    Effect.map(parseLazosConfig),
  );

  const launchSend = Effect.fn("GmailService.launchSend")(
    function* (reply: Reply, gmail: LazosGmailConfig) {
      const threadId = reply.sendThreadId ?? "";
      const modelSelection: ModelSelection = {
        instanceId: ProviderInstanceId.make(gmail.instanceId),
        model: gmail.sendModel,
      };
      yield* launcher.launch({
        commandId: CommandId.make(`lazos:send:${threadId}`),
        threadId: ThreadId.make(threadId),
        projectId: ProjectId.make(gmail.sendProjectId),
        title: `Send reply: ${reply.from.address}`,
        titleRenamed: true,
        modelSelection,
        runtimeMode: AGENT_RUNTIME_MODE,
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: {
          messageId: MessageId.make(`message:lazos:${threadId}`),
          text: buildSendBrief(reply),
          attachments: [],
        },
        createdBy: "system",
        creationSource: "server",
      });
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

  /** Unset or disabled config leaves approved replies waiting; the page says why. */
  const tick = Effect.gen(function* () {
    const lazos = yield* readConfig;
    const gmail = lazos?.gmail;
    if (gmail === undefined || !gmailSendingReady(lazos)) return;
    const claimed = yield* replies.claimSends({
      slots: MAX_SENDS_IN_FLIGHT,
      newThreadId: randomUuidV4.pipe(Effect.map((id) => `thread:lazos-send:${id}`)),
    });
    yield* Effect.forEach(claimed, (reply) => launchSend(reply, gmail), {
      concurrency: "unbounded",
      discard: true,
    });
  });

  const start: GmailService["Service"]["start"] = () =>
    forkParked(
      Effect.gen(function* () {
        // Keeps an existing setup's permission rules current after an update.
        if ((yield* readConfig)?.gmail !== undefined) yield* writeAgentWorkspaces;
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS could not refresh its agent folders", { cause }),
        ),
        Effect.andThen(
          Effect.forever(
            tick.pipe(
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
    );

  const setup: GmailService["Service"]["setup"] = Effect.fn("GmailService.setup")(function* (
    input,
  ) {
    const intervalMinutes = input.intervalMinutes ?? DEFAULT_INTERVAL_MINUTES;
    if (!Number.isInteger(intervalMinutes) || intervalMinutes < 1)
      return yield* new GmailSetupError({
        detail: "`intervalMinutes` must be a whole number of at least 1.",
      });
    const known = (yield* providers.getProviders).some(
      (provider) => provider.instanceId === input.instanceId,
    );
    if (!known)
      return yield* new GmailSetupError({
        detail: `No provider instance ${input.instanceId}. Use a Claude Code instance with the Gmail connector.`,
      });
    const current = yield* readConfig;
    if (current === null)
      return yield* new GmailSetupError({
        detail: `${configPath} isn't a valid LazOS config. Fix or remove it first.`,
      });
    const previous = current.gmail;
    yield* writeAgentWorkspaces;
    const gmail: LazosGmailConfig = {
      enabled: input.enabled ?? true,
      inboxProjectId: yield* roleProject("inbox"),
      sendProjectId: yield* roleProject("send"),
      instanceId: input.instanceId,
      draftModel: input.draftModel ?? previous?.draftModel ?? DEFAULT_MODEL,
      sendModel: input.sendModel ?? previous?.sendModel ?? DEFAULT_MODEL,
      intervalMinutes,
      ...(previous?.scheduledTaskId === undefined
        ? {}
        : { scheduledTaskId: previous.scheduledTaskId }),
    };
    const { task } = yield* scheduledTasks
      .upsert({
        ...(gmail.scheduledTaskId === undefined
          ? {}
          : { id: ScheduledTaskId.make(gmail.scheduledTaskId) }),
        title: GMAIL_TASK_TITLE,
        prompt: buildIngestPrompt({ aboutMePath }),
        enabled: gmail.enabled,
        schedule: { type: "interval", everyMs: intervalMinutes * 60_000 },
        projectId: ProjectId.make(gmail.inboxProjectId),
        threadId: null,
        threadMode: "fresh_session",
        workspaceStrategy: { type: "root" },
        modelSelection: {
          instanceId: ProviderInstanceId.make(gmail.instanceId),
          model: gmail.draftModel,
        },
        runtimeMode: AGENT_RUNTIME_MODE,
        interactionMode: "default",
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new GmailSetupError({
              detail: `The inbox task can't be saved: ${cause.message}`,
              cause,
            }),
        ),
      );
    const saved: LazosGmailConfig = { ...gmail, scheduledTaskId: task.id };
    const next: LazosConfig = { ...current, gmail: saved };
    yield* writeFileStringAtomically({
      filePath: configPath,
      contents: serializeLazosConfig(next),
    }).pipe(
      Effect.provide(context),
      Effect.mapError(
        (cause) => new GmailSetupError({ detail: `${configPath} can't be written`, cause }),
      ),
    );
    return saved;
  }, setupLock.withPermits(1));

  return GmailService.of({ start, setup });
});

export const layer = Layer.effect(GmailService, make);
