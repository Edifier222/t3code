import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  type ModelSelection,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { KanbanSquareIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";

import { isElectron } from "~/env";
import { newMessageId, newThreadId } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useProjects, useThreadShells } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { BoardCardDialog, type CardDraft } from "./BoardCardDialog";
import {
  autoMove,
  BOARD_COLUMNS,
  type BoardCard,
  type BoardColumnId,
  type BoardFile,
  type BoardRunRole,
  buildAgentBrief,
  cardActivity,
  latestRun,
  liveCards,
  newCardId,
  sortCards,
} from "./boardModel";
import { useBoard } from "./useBoard";

const threadKey = (environmentId: string, threadId: string) => `${environmentId}\n${threadId}`;

type KindFilter = "all" | "eng" | "pm";

export function BoardPage() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { load, update, environmentId: primaryEnvironmentId } = useBoard();
  const threads = useThreadShells();
  const projects = useProjects();
  const providersByEnvironment = useEnvironmentProviders();
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const [kind, setKind] = useState<KindFilter>("all");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<{ card: BoardCard | null; column: BoardColumnId } | null>(
    null,
  );
  const [dropColumn, setDropColumn] = useState<BoardColumnId | null>(null);

  const threadsByKey = new Map<string, EnvironmentThreadShell>();
  for (const thread of threads)
    threadsByKey.set(threadKey(thread.environmentId, thread.id), thread);
  const threadFor = (card: BoardCard) => {
    const run = latestRun(card);
    return run ? threadsByKey.get(threadKey(run.environmentId, run.threadId)) : undefined;
  };

  const board = load.state === "ready" ? load.board : null;
  const cards = board ? liveCards(board) : [];

  // Thread changes move cards (started → In progress, finished → Review). Applied when seen.
  const moves = cards.flatMap((card) => {
    const move = autoMove(card, threadFor(card));
    return move ? [{ id: card.id, ...move }] : [];
  });
  const movesKey = moves.map((move) => `${move.id}\n${move.autoKey}`).join("\n");
  const appliedMovesKey = useRef("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes thread progress into the board file, which lives outside React.
  useEffect(() => {
    if (movesKey === "" || appliedMovesKey.current === movesKey) return;
    appliedMovesKey.current = movesKey;
    void update((current) => applyMoves(current, moves));
  }, [movesKey, moves, update, appliedMovesKey]);

  const needle = query.trim().toLowerCase();
  const visible = cards.filter(
    (card) =>
      (kind === "all" || card.kind === kind) &&
      (needle === "" ||
        `${card.title} ${card.details} ${card.ticket}`.toLowerCase().includes(needle)),
  );

  const projectTitle = (card: BoardCard) =>
    projects.find((p) => p.environmentId === card.environmentId && p.id === card.projectId)
      ?.title ?? null;

  const openThread = (card: BoardCard) => {
    const run = latestRun(card);
    if (!run) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(
        scopeThreadRef(EnvironmentId.make(run.environmentId), ThreadId.make(run.threadId)),
      ),
    });
  };

  const saveCard = async (draft: CardDraft, existing: BoardCard | null): Promise<BoardCard> => {
    const now = new Date();
    const card: BoardCard = {
      ...(existing ?? {
        id: newCardId(now),
        runs: [],
        autoKey: "",
        createdAt: now.toISOString(),
      }),
      ...draft,
      updatedAt: now.toISOString(),
    };
    await update((current) => ({ ...current, cards: { ...current.cards, [card.id]: card } }));
    return card;
  };

  const startAgent = async (card: BoardCard, role: BoardRunRole) => {
    const project = projects.find(
      (p) => p.environmentId === card.environmentId && p.id === card.projectId,
    );
    if (!project || !card.agent) {
      toastManager.add({
        type: "error",
        title: gt`Pick a project and an agent first`,
      });
      return;
    }
    const provider = providersByEnvironment
      .get(project.environmentId)
      ?.find((entry) => entry.instanceId === card.agent?.instanceId);
    const modelSelection: ModelSelection = {
      instanceId: ProviderInstanceId.make(card.agent.instanceId),
      model: card.agent.model,
      ...(provider?.driver === "claudeAgent" && card.effort
        ? { options: [{ id: "effort", value: card.effort }] }
        : {}),
    };
    const buildRun = card.runs.findLast((run) => run.role === "build");
    const buildTitle = buildRun
      ? threadsByKey.get(threadKey(buildRun.environmentId, buildRun.threadId))?.title
      : undefined;
    const threadId = newThreadId();
    const createdAt = new Date().toISOString();
    const title = role === "qa" ? `QA: ${card.title}` : card.title;
    const interactionMode = card.plan && role === "build" ? "plan" : "default";
    const baseBranch = card.baseBranch.trim();
    const result = await startThreadTurn({
      environmentId: project.environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: buildAgentBrief(card, role, buildTitle),
          attachments: [],
        },
        modelSelection,
        titleSeed: title,
        runtimeMode: card.runtimeMode,
        interactionMode,
        bootstrap: {
          createThread: {
            projectId: ProjectId.make(project.id),
            title,
            modelSelection,
            runtimeMode: card.runtimeMode,
            interactionMode,
            branch: baseBranch || null,
            worktreePath: null,
            createdAt,
          },
          ...(baseBranch
            ? {
                prepareWorktree: {
                  projectCwd: project.workspaceRoot,
                  baseBranch,
                  requireWorktree: true,
                  startFromOrigin: true,
                },
              }
            : {}),
          runSetupScript: true,
        },
        createdAt,
      },
    });
    if (result._tag !== "Success") {
      toastManager.add({ type: "error", title: gt`The agent could not start` });
      return;
    }
    const now = new Date().toISOString();
    await update((current) => {
      const latest = current.cards[card.id] ?? card;
      return {
        ...current,
        cards: {
          ...current.cards,
          [card.id]: {
            ...latest,
            column: role === "qa" ? "qa" : "in_progress",
            runs: [
              ...latest.runs,
              { role, environmentId: project.environmentId, threadId, startedAt: now },
            ],
            autoKey: "",
            updatedAt: now,
          },
        },
      };
    });
    toastManager.add({
      type: "success",
      title: role === "qa" ? gt`QA agent started` : gt`Agent started`,
    });
  };

  const moveCard = (id: string, column: BoardColumnId) => {
    const card = board?.cards[id];
    if (!card || card.column === column) return;
    const now = new Date().toISOString();
    void update((current) => {
      const latest = current.cards[id] ?? card;
      return {
        ...current,
        cards: { ...current.cards, [id]: { ...latest, column, updatedAt: now } },
      };
    });
  };

  const deleteCard = (card: BoardCard) => {
    const now = new Date().toISOString();
    void update((current) => ({
      ...current,
      cards: { ...current.cards, [card.id]: { ...card, deletedAt: now, updatedAt: now } },
    }));
  };

  const onDrop = (event: DragEvent, column: BoardColumnId) => {
    event.preventDefault();
    setDropColumn(null);
    const id = event.dataTransfer.getData("text/x-board-card");
    if (id) moveCard(id, column);
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("board", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <KanbanSquareIcon className="size-4 text-muted-foreground" />
            <h1 className="truncate text-sm font-medium">
              <T>Board</T>
            </h1>
          </div>
          <Button
            size="sm"
            disabled={board === null}
            onClick={() => setEditing({ card: null, column: "todo" })}
          >
            <PlusIcon />
            <T>New task</T>
          </Button>
        </WorkspacePageHeader>

        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
          <ToggleGroup
            value={[kind]}
            onValueChange={(value) => {
              const next = value[0];
              if (next === "all" || next === "eng" || next === "pm") setKind(next);
            }}
            size="sm"
            variant="outline"
          >
            <Toggle value="all">
              <T>All</T>
            </Toggle>
            <Toggle value="eng">
              <T>Engineering</T>
            </Toggle>
            <Toggle value="pm">
              <T>PM</T>
            </Toggle>
          </ToggleGroup>
          <div className="w-64 max-w-full">
            <Input
              size="sm"
              aria-label={gt`Search tasks`}
              placeholder={gt`Search tasks`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          {load.state === "ready" ? (
            <span className="ml-auto truncate text-xs text-muted-foreground">
              <T>Agents move cards as they work. Drag cards to change status.</T>
            </span>
          ) : null}
        </div>

        {load.state === "ready" ? (
          <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-3">
            {BOARD_COLUMNS.map((column) => {
              const columnCards = sortCards(visible.filter((card) => card.column === column.id));
              return (
                <section
                  key={column.id}
                  aria-label={m(column.label)}
                  className={`flex max-h-full w-72 shrink-0 flex-col rounded-lg border bg-card ${
                    dropColumn === column.id ? "ring-2 ring-ring" : ""
                  }`}
                  onDragOver={(event) => {
                    event.preventDefault();
                    if (dropColumn !== column.id) setDropColumn(column.id);
                  }}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                      setDropColumn(null);
                  }}
                  onDrop={(event) => onDrop(event, column.id)}
                >
                  <header className="flex items-center gap-2 border-b px-3 py-2">
                    <h2 className="text-sm font-medium">{m(column.label)}</h2>
                    <span className="text-xs text-muted-foreground">{columnCards.length}</span>
                    {column.id === "backlog" || column.id === "todo" ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        className="ml-auto"
                        aria-label={gt`Add task`}
                        onClick={() => setEditing({ card: null, column: column.id })}
                      >
                        <PlusIcon />
                      </Button>
                    ) : null}
                  </header>
                  <div className="flex min-h-16 flex-col gap-2 overflow-y-auto p-2">
                    {columnCards.map((card) => (
                      <BoardCardView
                        key={card.id}
                        card={card}
                        thread={threadFor(card)}
                        projectTitle={projectTitle(card)}
                        onOpen={() => setEditing({ card, column: card.column })}
                      />
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
            {load.state === "loading" ? (
              <T>Loading the board…</T>
            ) : load.state === "unavailable" ? (
              <T>The board needs a connected local T3 Code server.</T>
            ) : (
              <T>
                The board file at <Var>{load.path}</Var> can't be read. Fix or move it, and the
                board loads again.
              </T>
            )}
          </div>
        )}
      </div>

      {editing !== null ? (
        <BoardCardDialog
          card={editing.card}
          column={editing.column}
          primaryEnvironmentId={primaryEnvironmentId}
          projects={projects}
          providersByEnvironment={providersByEnvironment}
          hasThread={editing.card !== null && threadFor(editing.card) !== undefined}
          onClose={() => setEditing(null)}
          onSave={async (draft, start) => {
            const saved = await saveCard(draft, editing.card);
            setEditing(null);
            if (start) await startAgent(saved, start);
          }}
          onOpenThread={() => {
            if (editing.card) openThread(editing.card);
            setEditing(null);
          }}
          onDelete={() => {
            if (editing.card) deleteCard(editing.card);
            setEditing(null);
          }}
        />
      ) : null}
    </SidebarInset>
  );
}

function applyMoves(
  board: BoardFile,
  moves: ReadonlyArray<{ id: string; column: BoardColumnId; autoKey: string }>,
): BoardFile {
  const cards = { ...board.cards };
  const now = new Date().toISOString();
  for (const move of moves) {
    const card = cards[move.id];
    if (card && card.autoKey !== move.autoKey)
      cards[move.id] = { ...card, column: move.column, autoKey: move.autoKey, updatedAt: now };
  }
  return { ...board, cards };
}

function BoardCardView({
  card,
  thread,
  projectTitle,
  onOpen,
}: {
  card: BoardCard;
  thread: EnvironmentThreadShell | undefined;
  projectTitle: string | null;
  onOpen: () => void;
}) {
  const gt = useGT();
  const activity = cardActivity(card, thread);
  const pr = thread?.pullRequests[0];
  const status =
    activity.kind === "working"
      ? { text: activity.role === "qa" ? gt`QA agent working` : gt`Agent working`, tone: "info" }
      : activity.kind === "needs-you"
        ? { text: gt`Needs you`, tone: "warning" }
        : activity.kind === "finished"
          ? {
              text: activity.role === "qa" ? gt`QA agent finished` : gt`Agent finished`,
              tone: "success",
            }
          : activity.kind === "failed"
            ? { text: gt`Agent stopped: ${{ status: activity.status }}`, tone: "error" }
            : activity.kind === "missing"
              ? { text: gt`Thread not loaded`, tone: "muted" }
              : null;
  const toneClass = {
    info: "text-info-foreground",
    warning: "text-warning-foreground",
    success: "text-success-foreground",
    error: "text-destructive-foreground",
    muted: "text-muted-foreground",
  } as const;
  return (
    <button
      type="button"
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData("text/x-board-card", card.id);
        event.dataTransfer.effectAllowed = "move";
      }}
      onClick={onOpen}
      className="flex w-full flex-col gap-1.5 rounded-md border bg-background p-2.5 text-left hover:border-ring focus-visible:outline-2 focus-visible:outline-ring"
    >
      <span className="text-sm leading-snug font-medium">{card.title}</span>
      <span className="flex flex-wrap gap-1">
        <Badge size="sm" variant={card.kind === "pm" ? "secondary" : "outline"}>
          {card.kind === "pm" ? gt`PM` : gt`Eng`}
        </Badge>
        {card.priority === "high" ? (
          <Badge size="sm" variant="destructive">
            <T>High</T>
          </Badge>
        ) : null}
        {card.ticket ? (
          <Badge size="sm" variant="outline">
            {card.ticket}
          </Badge>
        ) : null}
        {projectTitle ? (
          <Badge size="sm" variant="outline">
            {projectTitle}
          </Badge>
        ) : null}
        {pr ? (
          <Badge size="sm" variant="info">
            <T>PR</T>
          </Badge>
        ) : null}
      </span>
      {status ? (
        <span className={`text-xs ${toneClass[status.tone as keyof typeof toneClass]}`}>
          {status.text}
        </span>
      ) : null}
    </button>
  );
}
