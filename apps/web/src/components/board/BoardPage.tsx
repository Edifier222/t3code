import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { itemOf } from "@t3tools/shared/lazosToday";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { KanbanSquareIcon, PencilIcon, PlusIcon } from "lucide-react";
import { useState, type DragEvent } from "react";

import { isElectron } from "~/env";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useProjects } from "~/state/entities";
import { useEnvironment, useEnvironmentProviders } from "~/state/environments";
import { lazosToday } from "~/state/lazosToday";
import { useEnvironmentQuery } from "~/state/query";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  BoardCardDialog,
  type BoardRunEntry,
  type CardDraft,
  type LinkedTodo,
} from "./BoardCardDialog";
import {
  activeJudgeSince,
  atBuildLimit,
  BOARD_COLUMNS,
  type BoardCard,
  type BoardColumnId,
  autoStart,
  awaitsVerdict,
  type BoardRun,
  type BoardThreadState,
  type CardActivity,
  cardActivity,
  columnRole,
  latestRun,
  liveCards,
  moveCard as movedCard,
  newCardId,
  resetJudge,
  sortCards,
  threadToOpen,
} from "./boardModel";
import { ROLE_LABEL, useBoardPipeline } from "./BoardPipeline";

type KindFilter = "all" | "eng" | "pm";

export function BoardPage() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const {
    load,
    update,
    environmentId: primaryEnvironmentId,
    runStep,
    runThread,
    stateFor,
    runState,
    pipelineSince,
  } = useBoardPipeline();
  const projects = useProjects();
  const providersByEnvironment = useEnvironmentProviders();
  const [kind, setKind] = useState<KindFilter>("all");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<{ card: BoardCard | null; column: BoardColumnId } | null>(
    null,
  );
  const [dropColumn, setDropColumn] = useState<BoardColumnId | null>(null);
  const search = useSearch({ from: "/_chat/board" });
  const environment = useEnvironment(primaryEnvironmentId);
  const todayEnvironmentId =
    primaryEnvironmentId !== null &&
    availableScratchWorkspaceRoot(environment?.connection.phase, environment?.serverConfig) !== null
      ? primaryEnvironmentId
      : null;
  const today = useEnvironmentQuery(
    todayEnvironmentId === null
      ? null
      : lazosToday.get({ environmentId: todayEnvironmentId, input: {} }),
  ).data;

  const board = load.state === "ready" ? load.board : null;
  const cards = board ? liveCards(board) : [];
  const judgeSince = board ? activeJudgeSince(board) : undefined;

  const todoOf = (id: string): LinkedTodo | undefined => {
    const item = today === null ? undefined : itemOf(today, id);
    return item === undefined
      ? undefined
      : { id: item.id, title: item.title, done: item.status === "done" };
  };
  // "Send to Board" in Today opens the To-do's card, or a new one from it once both files read.
  const fromTodo = search.todo === undefined || board === null ? undefined : todoOf(search.todo);
  const linkedCard =
    fromTodo === undefined ? undefined : cards.find((card) => card.todoId === fromTodo.id);
  const dialog =
    editing ??
    (fromTodo === undefined
      ? null
      : linkedCard !== undefined
        ? { card: linkedCard, column: linkedCard.column }
        : { card: null, column: "backlog" as const });
  const closeDialog = () => {
    setEditing(null);
    if (search.todo !== undefined) void navigate({ to: "/board", search: {}, replace: true });
  };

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

  const openRun = (run: BoardRun) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(
        scopeThreadRef(EnvironmentId.make(run.environmentId), ThreadId.make(run.threadId)),
      ),
    });
  };

  const activityText: Partial<Record<CardActivity["kind"], string>> = {
    working: gt`Working`,
    "needs-you": gt`Waiting on you`,
    finished: gt`Finished`,
    stopped: gt`Stopped`,
    failed: gt`Failed`,
    missing: gt`Not loaded`,
  };
  const historyFor = (card: BoardCard | null): BoardRunEntry[] =>
    (card === null ? [] : card.runs).map((run) => {
      const thread = runThread(run);
      const activity =
        card === null ? "none" : cardActivity({ ...card, runs: [run] }, runState(run)).kind;
      return {
        key: run.threadId,
        role: run.role,
        title: thread?.title ?? gt`Thread not loaded`,
        startedAt: run.startedAt,
        status: activityText[activity] ?? null,
      };
    });

  const saveCard = async (draft: CardDraft, existing: BoardCard | null): Promise<BoardCard> => {
    const now = new Date();
    let saved: BoardCard = {
      ...(existing ?? {
        id: newCardId(now.toISOString(), Math.random().toString(36).slice(2)),
        runs: [],
        autoKey: "",
        createdAt: now.toISOString(),
      }),
      ...draft,
      updatedAt: now.toISOString(),
    };
    await update((current) => {
      const latest = existing ? current.cards[existing.id] : undefined;
      if (existing && latest) {
        // Only the fields edited in the dialog: agents may have moved the card or added a run
        // (or deleted it) since the dialog opened.
        const edited = Object.fromEntries(
          Object.entries(draft).filter(
            ([field, value]) =>
              JSON.stringify(value) !== JSON.stringify(existing[field as keyof CardDraft]),
          ),
        );
        saved = { ...latest, ...edited, updatedAt: saved.updatedAt };
        if (draft.todoId === undefined && saved.todoId !== undefined) {
          const { todoId: _unlinked, ...rest } = saved;
          saved = rest;
        }
      }
      return { ...current, cards: { ...current.cards, [saved.id]: saved } };
    });
    return saved;
  };

  const moveCard = (id: string, column: BoardColumnId) => {
    const card = board?.cards[id];
    if (!card || card.column === column) return;
    const now = new Date().toISOString();
    void update((current) => {
      const latest = current.cards[id] ?? card;
      return {
        ...current,
        cards: {
          ...current.cards,
          [id]: movedCard(latest, column, now),
        },
      };
    });
  };

  /** Turning the judge on judges only turns from then on; turning it off drops its notice. */
  const setJudgeEnabled = (enabled: boolean) => {
    const now = new Date().toISOString();
    void update((current) => {
      const { judgeUnavailable: _notice, ...rest } = current;
      return enabled
        ? { ...rest, judgeEnabled: true, judgeSince: now }
        : { ...rest, judgeEnabled: false };
    });
  };

  const deleteCard = (card: BoardCard) => {
    const now = new Date().toISOString();
    void update((current) => ({
      ...current,
      cards: {
        ...current.cards,
        [card.id]: { ...(current.cards[card.id] ?? card), deletedAt: now, updatedAt: now },
      },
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
            onClick={() => setEditing({ card: null, column: "backlog" })}
          >
            <PlusIcon />
            <T>New task</T>
          </Button>
        </WorkspacePageHeader>

        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <Switch
              checked={board?.judgeEnabled === true}
              disabled={board === null}
              onCheckedChange={(checked) => setJudgeEnabled(Boolean(checked))}
            />
            <T>Goal judge</T>
          </label>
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
              <T>
                To do opens an investigation chat. Give the go-ahead there and agents build, review
                and QA it.
              </T>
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
                        thread={stateFor(card)}
                        pr={card.runs
                          .map((run) => runThread(run)?.pullRequests[0])
                          .findLast((entry) => entry !== undefined)}
                        projectTitle={projectTitle(card)}
                        pipelineSince={pipelineSince}
                        judgeSince={judgeSince}
                        onOpenRun={openRun}
                        onEdit={() => setEditing({ card, column: card.column })}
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
              <T>The board needs a connected local LazOS server.</T>
            ) : (
              <T>
                The board file at <Var>{load.path}</Var> can't be read. Fix or move it, and the
                board loads again.
              </T>
            )}
          </div>
        )}
      </div>

      {dialog !== null ? (
        <BoardCardDialog
          card={dialog.card}
          column={dialog.column}
          primaryEnvironmentId={primaryEnvironmentId}
          projects={projects}
          providersByEnvironment={providersByEnvironment}
          history={historyFor(dialog.card)}
          fromTodo={dialog.card === null ? fromTodo : undefined}
          todoOf={todoOf}
          onClose={closeDialog}
          onSave={async (draft, start) => {
            const existing = dialog.card;
            closeDialog();
            const saved = await saveCard(draft, existing);
            if (!start) return;
            // "Run this step": the card's column picks the step; Backlog and Blocked re-run
            // the last step, or start the pipeline from investigation.
            const role =
              columnRole(saved.column) ?? latestRun(saved)?.role ?? ("investigate" as const);
            await runStep(saved, role);
          }}
          onOpenRun={(index) => {
            const run = dialog.card?.runs[index];
            if (run) openRun(run);
            setEditing(null);
          }}
          onResetJudge={() => {
            const card = dialog.card;
            if (card === null) return;
            const now = new Date().toISOString();
            void update((current) => ({
              ...current,
              cards: {
                ...current.cards,
                [card.id]: resetJudge(current.cards[card.id] ?? card, now),
              },
            }));
            closeDialog();
          }}
          onDelete={() => {
            if (dialog.card) deleteCard(dialog.card);
            closeDialog();
          }}
        />
      ) : null}
    </SidebarInset>
  );
}

function BoardCardView({
  card,
  thread,
  pr,
  projectTitle,
  pipelineSince,
  judgeSince,
  onOpenRun,
  onEdit,
}: {
  card: BoardCard;
  thread: BoardThreadState | undefined;
  pr: EnvironmentThreadShell["pullRequests"][number] | undefined;
  projectTitle: string | null;
  pipelineSince: string;
  judgeSince: string | undefined;
  onOpenRun: (run: BoardRun) => void;
  onEdit: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const activity = cardActivity(card, thread);
  const due = autoStart(card, thread, pipelineSince, judgeSince);
  const waitingRun = threadToOpen(card, thread);
  const status =
    card.column === "blocked" && card.blockedReason
      ? { text: card.blockedReason, tone: "error" }
      : judgeSince !== undefined && card.judge?.tripped !== undefined
        ? { text: gt`Circuit breaker tripped: open the card to reset`, tone: "error" }
        : awaitsVerdict(card, thread, judgeSince)
          ? card.judge?.verdict === "needs_you"
            ? { text: gt`Needs you: ${{ reason: card.judge.reason ?? "" }}`, tone: "warning" }
            : { text: gt`Checking the step's goal`, tone: "muted" }
          : due !== null && activity.kind !== "working"
            ? { text: gt`${{ step: m(ROLE_LABEL[due]) }}: waiting for a free agent`, tone: "muted" }
            : atBuildLimit(card, activity)
              ? { text: gt`Build limit reached: your call`, tone: "warning" }
              : activity.kind === "working"
                ? {
                    text: gt`${{ step: m(ROLE_LABEL[activity.role]) }} agent working`,
                    tone: "info",
                  }
                : activity.kind === "needs-you"
                  ? { text: gt`Waiting on you`, tone: "warning" }
                  : activity.kind === "finished" && activity.role === "investigate"
                    ? { text: gt`Waiting on you`, tone: "warning" }
                    : activity.kind === "finished"
                      ? {
                          text: gt`${{ step: m(ROLE_LABEL[activity.role]) }} agent finished`,
                          tone: "success",
                        }
                      : activity.kind === "stopped"
                        ? { text: gt`Stopped: continue in the chat`, tone: "warning" }
                        : activity.kind === "failed"
                          ? {
                              text: gt`${{ step: m(ROLE_LABEL[activity.role]) }} agent failed: move the card back to retry`,
                              tone: "error",
                            }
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
    <div className="relative">
      <button
        type="button"
        aria-keyshortcuts="E"
        draggable
        onDragStart={(event) => {
          event.dataTransfer.setData("text/x-board-card", card.id);
          event.dataTransfer.effectAllowed = "move";
        }}
        onClick={() => (waitingRun === null ? onEdit() : onOpenRun(waitingRun))}
        onKeyDown={(event) => {
          if (event.key !== "e" || event.metaKey || event.ctrlKey || event.altKey) return;
          event.preventDefault();
          onEdit();
        }}
        className="flex w-full flex-col gap-1.5 rounded-md border bg-background p-2.5 text-left hover:border-ring focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className={`text-sm leading-snug font-medium ${waitingRun === null ? "" : "pr-6"}`}>
          {card.title}
        </span>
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
          {card.todoId !== undefined ? (
            <Badge size="sm" variant="outline">
              <T>To-do</T>
            </Badge>
          ) : null}
        </span>
        {status ? (
          <span className={`text-xs ${toneClass[status.tone as keyof typeof toneClass]}`}>
            {status.text}
          </span>
        ) : null}
      </button>
      {waitingRun === null ? null : (
        <Button
          size="icon-xs"
          variant="ghost"
          className="absolute top-1.5 right-1.5"
          aria-label={gt`Edit card (E)`}
          title={gt`Edit card (E)`}
          onClick={onEdit}
        >
          <PencilIcon />
        </Button>
      )}
    </div>
  );
}
