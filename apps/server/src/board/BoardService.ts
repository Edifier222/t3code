/**
 * Runs the kanban Board's agent pipeline on the server, so steps start and cards move whether or
 * not any client is open (a phone chat's go-ahead starts the build). The board is one JSON file
 * that people, agents and clients all edit; every write here is a short read-check-write.
 */
import {
  CommandId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2ThreadShell,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { PAUSED_FILE_NAME, pausedSince } from "@t3tools/shared/lazosControl";
import {
  activeJudgeSince,
  agentFor,
  autoMove,
  autoStart,
  BOARD_FILE_NAME,
  type BoardCard,
  type BoardFile,
  type BoardRun,
  type BoardRunRole,
  type BoardThreadState,
  buildAgentBrief,
  cardActivity,
  columnRole,
  latestRun,
  liveCards,
  MAX_RUNNING_AGENTS,
  parseBoardFile,
  roleColumn,
  serializeBoardFile,
  sortCards,
  stampBlockedTurn,
  usesProjectFolder,
  withoutBlockedReason,
} from "@t3tools/shared/board";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import { LAZOS_AGENTS_DIR } from "../lazos/agentWorkspaces.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";

export class BoardFileError extends Schema.TaggedError<BoardFileError>()("BoardFileError", {
  path: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `The board file ${this.path} ${this.detail}.`;
  }
}

export class BoardService extends Context.Service<
  BoardService,
  {
    readonly path: string;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly read: Effect.Effect<BoardFile, BoardFileError>;
    /** Applies `change` to the file as it is now, then lets the pipeline react at once. */
    readonly update: (
      change: (board: BoardFile) => BoardFile,
    ) => Effect.Effect<BoardFile, BoardFileError>;
    /** True for a project inside LazOS's agent folders, where no card agent may run. */
    readonly inAgentFolder: (projectId: string) => Effect.Effect<boolean>;
    /** The branch a new worktree starts from: origin's HEAD, else the checkout's; null outside git. */
    readonly defaultBaseBranch: (projectId: string) => Effect.Effect<string | null>;
  }
>()("t3/board/BoardService") {}

const TICK = Duration.seconds(3);
/** A claimed step whose thread never appeared (the server stopped mid-launch, or it was deleted). */
const MISSING_AFTER_MS = 2 * 60_000;
const ROLE_TITLE: Record<BoardRunRole, string> = {
  investigate: "Investigate",
  build: "Build",
  review: "Review",
  qa: "QA",
};

export const toThreadState = (shell: OrchestrationV2ThreadShell): BoardThreadState => ({
  status: shell.status,
  runId: shell.latestRunId,
  needsInput: shell.pendingRuntimeRequest !== null || shell.hasActionableProposedPlan,
  worktreePath: shell.worktreePath,
  branch: shell.branch,
  title: shell.title,
});

interface Claim {
  readonly card: BoardCard;
  readonly role: BoardRunRole;
  readonly run: BoardRun;
  readonly reuse: BoardThreadState | null;
  readonly earlierThreads: ReadonlyArray<{ role: BoardRunRole; title: string }>;
}

/**
 * Refuses a thread an MCP caller starts in a LazOS agent folder: its tools and rules are for the
 * threads LazOS starts there. Read from the request's services so the core tools need no Board.
 */
export const refuseAgentFolderThread = Effect.fn("BoardService.refuseAgentFolderThread")(function* (
  projectId: string,
) {
  const board = yield* Effect.serviceOption(BoardService);
  if (Option.isSome(board) && (yield* board.value.inAgentFolder(projectId)))
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message:
        "Threads can't start in a LazOS agent folder: its tools and rules are for the threads LazOS starts there.",
    });
});

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const launcher = yield* ThreadLaunchService.ThreadLaunchService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const projects = yield* ProjectService.ProjectService;
  const git = yield* GitWorkflowService.GitWorkflowService;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();

  const realOr = (folder: string) => fs.realPath(folder).pipe(Effect.orElseSucceed(() => folder));
  const inAgentFolder = Effect.fn("BoardService.inAgentFolder")(
    function* (projectId: string) {
      const project = yield* projects.getById(ProjectId.make(projectId));
      if (Option.isNone(project)) return false;
      const agents = yield* realOr(path.join(config.lazosDir, LAZOS_AGENTS_DIR));
      const root = yield* realOr(project.value.workspaceRoot);
      const relative = path.relative(agents, root);
      return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
    },
    // Unsure counts as inside: callers then take the careful path.
    Effect.orElseSucceed(() => true),
  );

  const defaultBaseBranch = Effect.fn("BoardService.defaultBaseBranch")(
    function* (projectId: string) {
      const project = yield* projects.getById(ProjectId.make(projectId));
      if (Option.isNone(project)) return null;
      const root = project.value.workspaceRoot;
      const originHead = yield* git
        .resolveDefaultBranchName(root, "origin")
        .pipe(Effect.orElseSucceed(() => null));
      return originHead ?? (yield* git.currentBranch(root).pipe(Effect.orElseSucceed(() => null)));
    },
    Effect.orElseSucceed(() => null),
  );

  const filePath = path.join(config.boardDir, BOARD_FILE_NAME);
  const lock = yield* Semaphore.make(1);
  const nudges = yield* Queue.unbounded<void>();
  /** Threads claimed in the file whose thread does not exist yet. */
  const launching = yield* Ref.make<ReadonlySet<string>>(new Set());

  const readText = fs.readFileString(filePath).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeed("")
          : Effect.fail(new BoardFileError({ path: filePath, detail: "can't be read", cause })),
    }),
  );
  const parse = (text: string) => {
    const board = parseBoardFile(text);
    return board === null
      ? Effect.fail(new BoardFileError({ path: filePath, detail: "isn't a valid board" }))
      : Effect.succeed(board);
  };

  /**
   * Read, change, and write only if nobody wrote the file meanwhile; on a clash, start over from
   * their version. Agents and clients write the whole file, so this keeps their edits.
   */
  const updateWith = Effect.fn("BoardService.updateWith")(function* <A>(
    change: (board: BoardFile) => Effect.Effect<readonly [BoardFile, A], BoardFileError>,
  ) {
    for (let attempt = 0; ; attempt++) {
      const text = yield* readText;
      const [next, result] = yield* change(yield* parse(text));
      const contents = serializeBoardFile(next);
      if (contents === text || (text === "" && Object.keys(next.cards).length === 0))
        return [next, result] as const;
      if ((yield* readText) !== text && attempt < 3) continue;
      yield* writeFileStringAtomically({ filePath, contents }).pipe(
        Effect.provide(context),
        Effect.mapError(
          (cause) => new BoardFileError({ path: filePath, detail: "can't be written", cause }),
        ),
      );
      return [next, result] as const;
    }
  }, lock.withPermits(1));

  const update: BoardService["Service"]["update"] = (change) =>
    updateWith((board) => Effect.succeed([change(board), undefined] as const)).pipe(
      Effect.map(([board]) => board),
      Effect.tap(() => Queue.offer(nudges, undefined)),
    );

  const blockCard = Effect.fn("BoardService.blockCard")(function* (
    cardId: string,
    reason: string,
    dropThreadId?: string,
  ) {
    const stamp = DateTime.formatIso(yield* DateTime.now);
    return yield* update((board) => {
      const card = board.cards[cardId];
      if (!card) return board;
      return {
        ...board,
        cards: {
          ...board.cards,
          [cardId]: {
            ...card,
            column: "blocked",
            blockedReason: reason,
            runs: card.runs.filter((run) => run.threadId !== dropThreadId),
            updatedAt: stamp,
          },
        },
      };
    });
  });

  const threadStates = Effect.fn("BoardService.threadStates")(function* (
    cards: ReadonlyArray<BoardCard>,
  ) {
    const ids = [...new Set(cards.flatMap((card) => card.runs.map((run) => run.threadId)))];
    const states = new Map<string, BoardThreadState>();
    if (ids.length === 0) return states;
    const snapshot = yield* threads
      .getShellSnapshot({ threadIds: ids.map((id) => ThreadId.make(id)) })
      .pipe(Effect.orElseSucceed(() => null));
    for (const shell of [...(snapshot?.threads ?? []), ...(snapshot?.archivedThreads ?? [])])
      states.set(shell.id, toThreadState(shell));
    return states;
  });

  /** One pass: apply moves, then claim due steps within the limits. Returns the claims to launch. */
  const plan = Effect.fn("BoardService.plan")(function* (
    board: BoardFile,
    states: ReadonlyMap<string, BoardThreadState>,
    environmentId: string,
    inFlight: ReadonlySet<string>,
    paused: boolean,
  ) {
    const now = yield* DateTime.now;
    const stamp = DateTime.formatIso(now);
    const cards: Record<string, BoardCard> = { ...board.cards };
    const pipelineSince = board.pipelineSince ?? stamp;
    // Paused, finished turns move on unjudged, so pausing never freezes the Board.
    const judgeSince = activeJudgeSince(board, paused);
    const stateOf = (card: BoardCard) => {
      const run = latestRun(card);
      return run ? states.get(run.threadId) : undefined;
    };
    const own = () =>
      liveCards({ ...board, cards }).filter((card) => card.environmentId === environmentId);

    for (const card of own()) {
      const move = autoMove(card, stateOf(card), judgeSince);
      if (move)
        cards[card.id] = {
          ...(move.column === "blocked" ? card : withoutBlockedReason(card)),
          column: move.column,
          autoKey: move.autoKey,
          updatedAt: stamp,
        };
      else cards[card.id] = stampBlockedTurn(card, stateOf(card));
      const run = latestRun(card);
      if (
        run &&
        !states.has(run.threadId) &&
        !inFlight.has(run.threadId) &&
        columnRole(card.column) !== null &&
        DateTime.toEpochMillis(now) - Date.parse(run.startedAt) > MISSING_AFTER_MS
      ) {
        cards[card.id] = {
          ...card,
          column: "blocked",
          blockedReason: "The step's thread can't be found",
          updatedAt: stamp,
        };
      }
    }

    const running = own().filter((card) => {
      const run = latestRun(card);
      const activity = cardActivity(card, stateOf(card)).kind;
      return (
        activity === "working" || (activity === "missing" && inFlight.has(run?.threadId ?? ""))
      );
    });
    const busyFolders = new Set(
      running
        .filter((card) => usesProjectFolder(card, latestRun(card)?.role))
        .map((card) => card.projectId),
    );
    // While LazOS agents are paused, cards still move but no new step starts.
    let slots = paused ? 0 : MAX_RUNNING_AGENTS - running.length;
    const claims: Claim[] = [];
    const blocks: Array<{ cardId: string; reason: string }> = [];
    for (const card of sortCards(own())) {
      if (slots <= 0) break;
      const role = autoStart(card, stateOf(card), pipelineSince, judgeSince);
      if (!role) continue;
      if (usesProjectFolder(card, role)) {
        if (busyFolders.has(card.projectId)) continue;
        busyFolders.add(card.projectId);
      }
      // Later builds, review and QA work in the first build's checkout, so fixes land on the
      // same branch and PR. Investigation reads the project folder.
      const lastBuild = card.runs.findLast((run) => run.role === "build");
      const buildState = lastBuild ? states.get(lastBuild.threadId) : undefined;
      const reuse = role !== "investigate" && buildState?.worktreePath ? buildState : null;
      if (card.baseBranch.trim() && !reuse && (lastBuild || role === "review" || role === "qa")) {
        // Never fall back to the main checkout: the reviewer would edit the person's own files.
        blocks.push({
          cardId: card.id,
          reason: lastBuild
            ? "The build's worktree can't be found"
            : "Build it first: review and QA work in the build's worktree",
        });
        continue;
      }
      const earlierThreads = [
        ...card.runs.filter((run) => run.role === "investigate"),
        ...(["build", "review", "qa"] as const).flatMap((earlier) => {
          const run = card.runs.findLast((entry) => entry.role === earlier);
          return run ? [run] : [];
        }),
      ].flatMap((run) => {
        const state = run.role === role ? undefined : states.get(run.threadId);
        return state ? [{ role: run.role, title: state.title }] : [];
      });
      const run: BoardRun = {
        role,
        environmentId,
        threadId: `thread:board:${yield* randomUuidV4}`,
        startedAt: stamp,
      };
      const { rerunAt: _rerun, ...rest } = withoutBlockedReason(card);
      cards[card.id] = {
        ...rest,
        column: roleColumn(role),
        runs: [...card.runs, run],
        autoKey: "",
        updatedAt: stamp,
      };
      claims.push({ card, role, run, reuse, earlierThreads });
      slots -= 1;
    }
    for (const { cardId, reason } of blocks) {
      const card = cards[cardId];
      if (card)
        cards[cardId] = { ...card, column: "blocked", blockedReason: reason, updatedAt: stamp };
    }
    const next: BoardFile = { ...board, pipelineSince, cards };
    return [next, claims] as const;
  });

  const launch = Effect.fn("BoardService.launch")(
    function* (claim: Claim) {
      const { card, role, run, reuse } = claim;
      const agent = agentFor(card, role);
      if (!agent) return yield* blockCard(card.id, "Pick an agent for this step", run.threadId);
      if (yield* inAgentFolder(card.projectId))
        return yield* blockCard(
          card.id,
          "Cards can't run in a LazOS agent folder. Pick another project",
          run.threadId,
        );
      const driver = (yield* providers.getProviders).find(
        (provider) => provider.instanceId === agent.instanceId,
      )?.driver;
      const modelSelection: ModelSelection = {
        instanceId: ProviderInstanceId.make(agent.instanceId),
        model: agent.model,
        ...(driver === "claudeAgent" && agent.effort
          ? { options: [{ id: "effort", value: agent.effort }] }
          : {}),
      };
      const projectId = ProjectId.make(card.projectId);
      const baseBranch = card.baseBranch.trim();
      const workspaceStrategy: ThreadLaunchService.ThreadLaunchWorkspaceStrategy =
        reuse?.worktreePath
          ? {
              type: "existing_worktree",
              worktreePath: reuse.worktreePath,
              ...(reuse.branch ? { branch: reuse.branch } : {}),
            }
          : role === "build" && baseBranch && !(yield* launcher.isNonGitProject(projectId))
            ? { type: "worktree", baseRef: baseBranch, startFromOrigin: true }
            : { type: "root" };
      const lastBuild = card.runs.some((entry) => entry.role === "build");
      yield* launcher.launch({
        commandId: CommandId.make(`board:${card.id}:${run.threadId}`),
        threadId: ThreadId.make(run.threadId),
        projectId,
        title: role === "build" ? card.title : `${ROLE_TITLE[role]}: ${card.title}`,
        titleRenamed: true,
        modelSelection,
        runtimeMode: card.runtimeMode,
        interactionMode: card.plan && role === "build" && !lastBuild ? "plan" : "default",
        workspaceStrategy,
        initialMessage: {
          messageId: MessageId.make(`message:board:${run.threadId}`),
          text: buildAgentBrief(card, role, claim.earlierThreads),
          attachments: [],
        },
        createdBy: "system",
        creationSource: "server",
      });
    },
    (effect, claim) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("the board could not start a step", {
            cardId: claim.card.id,
            cause,
          }).pipe(
            Effect.andThen(
              blockCard(claim.card.id, "The agent could not start", claim.run.threadId),
            ),
          ),
        ),
        Effect.ensuring(
          Ref.update(launching, (current) => {
            const next = new Set(current);
            next.delete(claim.run.threadId);
            return next;
          }),
        ),
        Effect.ignore({ log: true }),
      ),
  );

  const tick = Effect.gen(function* () {
    const environmentId = yield* environment.getEnvironmentId;
    const text = yield* readText;
    if (text === "") return;
    const board = yield* parse(text);
    const states = yield* threadStates(liveCards(board));
    const inFlight = yield* Ref.get(launching);
    const paused = pausedSince(
      yield* fs
        .readFileString(path.join(config.lazosDir, PAUSED_FILE_NAME))
        .pipe(Effect.orElseSucceed(() => "")),
    );
    const [, claims] = yield* updateWith((current) =>
      plan(current, states, environmentId, inFlight, paused !== null),
    );
    if (claims.length === 0) return;
    yield* Ref.update(launching, (current) => {
      const next = new Set(current);
      for (const claim of claims) next.add(claim.run.threadId);
      return next;
    });
    yield* Effect.forEach(claims, launch, { concurrency: "unbounded", discard: true });
  });

  const start: BoardService["Service"]["start"] = () =>
    forkParked(
      Effect.forever(
        tick.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("the board pipeline pass failed", { cause }),
          ),
          Effect.andThen(
            Queue.take(nudges).pipe(
              Effect.timeoutOrElse({ duration: TICK, orElse: () => Effect.void }),
            ),
          ),
        ),
      ),
    );

  const read = readText.pipe(Effect.flatMap(parse));
  return BoardService.of({ path: filePath, start, read, update, inAgentFolder, defaultBaseBranch });
});

export const layer = Layer.effect(BoardService, make);
