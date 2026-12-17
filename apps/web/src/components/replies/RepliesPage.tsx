import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  inSort,
  inView,
  isPolishing,
  REPLY_SORT_FILTERS,
  REPLY_VIEWS,
  type Reply,
  type ReplyPolishRequest,
  type ReplyResolution,
  type ReplySortFilter,
  type ReplyView,
  repliesWithStatus,
  sortCounts,
  viewCounts,
} from "@t3tools/shared/replies";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { select, T, useGT, useMessages, Var } from "gt-react";
import { ChevronDownIcon, MailIcon, PenLineIcon, Undo2Icon } from "lucide-react";
import { type RefObject, useEffect, useEffectEvent, useRef, useState } from "react";

import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { isElectron } from "~/env";
import { useClientSettings } from "~/hooks/useSettings";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatDayAwareTimestamp, formatUpcomingTimestamp } from "~/timestampFormat";
import { ErrandRecipient } from "../ask/ErrandRecipient";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Kbd } from "../ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuShortcut, MenuTrigger } from "../ui/menu";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { HATS, snoozeTimes, SORT_LABELS, VIEW_LABELS } from "./repliesModel";
import { SendApproval } from "./SendApproval";
import { type SendingReady, useReplies } from "./useReplies";

/** How long a reply saved to Slack drafts stays in the list, so the person sees it landed. */
const SAVED_DRAFT_SHOWN_MS = 30 * 60_000;

const isEditable = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

export function RepliesPage() {
  const gt = useGT();
  const m = useMessages();
  const { load, resolve, polish, canResolve, sendingReady, setUp } = useReplies();
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const now = `${useNowMinute()}:00.000Z`;
  const [view, setView] = useState<ReplyView>("all");
  const [sortFilter, setSortFilter] = useState<ReplySortFilter>("any");
  const linkedReply = useSearch({ from: "/_chat/replies", select: (search) => search.reply });
  const [selectedId, setSelectedId] = useState<string | null>(linkedReply ?? null);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [laterOpen, setLaterOpen] = useState(false);
  const draftBox = useRef<HTMLTextAreaElement>(null);

  const open = load.state === "ready" ? repliesWithStatus(load.file, "open", now) : [];
  const counts = viewCounts(open);
  const viewItems = open.filter((reply) => inView(reply, view));
  const sorts = sortCounts(viewItems);
  const items = view === "fyi" ? viewItems : viewItems.filter((reply) => inSort(reply, sortFilter));
  const fyi = open.filter((reply) => inView(reply, "fyi"));
  const outbox =
    load.state === "ready"
      ? (["sending", "approved", "failed"] as const).flatMap((status) =>
          repliesWithStatus(load.file, status, now),
        )
      : [];
  const savedDrafts =
    load.state === "ready"
      ? repliesWithStatus(load.file, "sent", now).filter(
          (reply) =>
            reply.savedAsDraft === true &&
            Date.parse(now) - Date.parse(reply.sentAt ?? "") < SAVED_DRAFT_SHOWN_MS,
        )
      : [];
  // The server runs at most two sends at once; this also caps the thread subscriptions.
  const approvalThreadIds = outbox
    .flatMap((reply) =>
      reply.status === "sending" && reply.sendThreadId !== undefined ? [reply.sendThreadId] : [],
    )
    .slice(0, 2);
  const current =
    view === "fyi" ? null : (items.find((reply) => reply.id === selectedId) ?? items[0] ?? null);
  const draftOf = (reply: Reply) => (editing?.id === reply.id ? editing.text : reply.draft);

  const save = async (ids: ReadonlyArray<string>, resolution: ReplyResolution) => {
    const { saved, refused } = await resolve(ids, resolution);
    if (!saved)
      toastManager.add({ type: "error", title: gt`Couldn't save to Replies. Try again.` });
    else if (refused.length > 0)
      toastManager.add({
        type: "warning",
        title: gt`Replies didn't change that.`,
        description: refused.join("\n"),
      });
    return saved && refused.length === 0;
  };

  const openThread = (threadId: string) => {
    if (environmentId === null) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(
        scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId)),
      ),
    });
  };

  /** Keeps an unsaved draft edit when the user moves on. */
  const finishEditing = () => {
    if (editing === null) return;
    const reply = items.find((entry) => entry.id === editing.id);
    if (reply && reply.draft !== editing.text)
      void save([reply.id], { action: "edit", draft: editing.text });
    setEditing(null);
  };

  const select = (id: string) => {
    if (id === current?.id) return;
    finishEditing();
    setLaterOpen(false);
    setSelectedId(id);
  };

  const move = (step: number) => {
    if (current === null || items.length === 0) return;
    const index = items.findIndex((reply) => reply.id === current.id);
    const next = items[(index + step + items.length) % items.length];
    if (!next) return;
    select(next.id);
    document
      .querySelector(`[data-reply-id="${CSS.escape(next.id)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  };

  const decide = async (reply: Reply, resolution: ReplyResolution, title: string) => {
    const index = items.findIndex((entry) => entry.id === reply.id);
    setSelectedId(items[index + 1]?.id ?? items[index - 1]?.id ?? null);
    setEditing(null);
    setLaterOpen(false);
    if (!(await save([reply.id], resolution))) return;
    const toastId = toastManager.add({
      type: "success",
      title,
      timeout: 6_000,
      actionProps: {
        children: gt`Undo`,
        onClick: () => {
          toastManager.close(toastId);
          setSelectedId(reply.id);
          void save([reply.id], { action: "reopen" });
        },
      },
    });
  };

  const needsSetUp = (source: Reply["source"]) =>
    toastManager.add({
      type: "warning",
      title: source === "slack" ? gt`Set up Slack to send this.` : gt`Set up Gmail to send this.`,
    });
  const send = (reply: Reply) =>
    !setUp[reply.source]
      ? needsSetUp(reply.source)
      : decide(
          reply,
          { action: "approve", draft: draftOf(reply) },
          sendingReady[reply.source] ? gt`Approved. Sending now.` : gt`Approved.`,
        );
  const saveAsSlackDraft = (reply: Reply) =>
    !setUp.slack
      ? needsSetUp("slack")
      : decide(
          reply,
          { action: "approve", draft: draftOf(reply), saveAsDraft: true },
          sendingReady.slack ? gt`Approved. Saving to your Slack drafts.` : gt`Approved.`,
        );
  /** Saves an unsaved edit first, so the agent rewrites what the person sees. */
  const startPolish = async (reply: Reply, request: ReplyPolishRequest) => {
    if (editing?.id === reply.id) {
      const text = editing.text;
      setEditing(null);
      if (text !== reply.draft && !(await save([reply.id], { action: "edit", draft: text })))
        return false;
    }
    const refusal = await polish(reply.id, request);
    if (refusal === null) return true;
    toastManager.add({
      type: "error",
      title: gt`Couldn't polish the draft.`,
      ...(refusal === "" ? {} : { description: refusal }),
    });
    return false;
  };
  const restorePrevious = (reply: Reply) => {
    if (reply.previousDraft === undefined) return;
    setEditing(null);
    void save([reply.id], { action: "edit", draft: reply.previousDraft });
  };
  const dismiss = (reply: Reply) => decide(reply, { action: "dismiss" }, gt`Dismissed.`);
  const snooze = (reply: Reply, at: Date) => {
    const time = formatUpcomingTimestamp(
      at.toISOString(),
      timestampFormat,
      undefined,
      undefined,
      m,
    );
    void decide(
      reply,
      { action: "snooze", snoozedUntil: at.toISOString(), draft: draftOf(reply) },
      gt`Snoozed until ${{ time }}.`,
    );
  };
  const toggleEditing = (reply: Reply) => {
    if (editing?.id === reply.id) {
      finishEditing();
      return;
    }
    setEditing({ id: reply.id, text: reply.draft });
    draftBox.current?.focus();
  };
  const markAllRead = async () => {
    const ids = fyi.map((reply) => reply.id);
    if (!(await save(ids, { action: "dismiss", dismissReason: "read" }))) return;
    const count = ids.length;
    const toastId = toastManager.add({
      type: "success",
      title: gt`Cleared ${{ count }} updates from Replies.`,
      timeout: 6_000,
      actionProps: {
        children: gt`Undo`,
        onClick: () => {
          toastManager.close(toastId);
          void save(ids, { action: "reopen" });
        },
      },
    });
  };

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isCommandPaletteOpen() || isEditable(event.target) || current === null || !canResolve)
      return;
    if (
      event.target instanceof Element &&
      event.target.closest("[role=dialog],[role=alertdialog],[role=menu]") !== null
    )
      return;
    const key = event.key.toLowerCase();
    if (key === "j") move(1);
    else if (key === "k") move(-1);
    else if (event.key === "Enter") {
      // A focused control answers its own Enter; a focused list row does not.
      const control = event.target instanceof Element ? event.target.closest("button,a") : null;
      if (control !== null && !control.hasAttribute("data-reply-id")) return;
      void send(current);
    } else if (key === "e") toggleEditing(current);
    else if (key === "h") setLaterOpen(true);
    else if (key === "p" && !isPolishing(current, now))
      void startPolish(current, { mode: "polish" });
    else if (key === "d") void dismiss(current);
    else return;
    event.preventDefault();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keys for the list's shortcuts
  useEffect(() => {
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const caughtUp = (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <T>You're all caught up</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>New messages addressed to you show up here with a reply already drafted.</T>
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );

  return (
    <SidebarInset
      {...workspaceAreaProps("replies", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <MailIcon className="size-4 text-muted-foreground" />
            <h1 className="truncate text-sm font-medium">
              <T>Replies</T>
            </h1>
          </div>
        </WorkspacePageHeader>

        {load.state === "ready" ? (
          <>
            <div className="flex items-center gap-2 border-b px-4 py-2">
              <ToggleGroup
                value={[view]}
                onValueChange={(value) => {
                  const next = REPLY_VIEWS.find((entry) => entry === value[0]);
                  if (next === undefined) return;
                  finishEditing();
                  setView(next);
                  setSelectedId(null);
                }}
                size="sm"
                variant="outline"
              >
                {REPLY_VIEWS.map((entry) => (
                  <Toggle key={entry} value={entry}>
                    {m(VIEW_LABELS[entry])}
                    <span className="text-muted-foreground tabular-nums">{counts[entry]}</span>
                  </Toggle>
                ))}
              </ToggleGroup>
              {view === "fyi" ? null : (
                <ToggleGroup
                  aria-label={gt`Filter by sort`}
                  className="ml-auto"
                  value={[sortFilter]}
                  onValueChange={(value) => {
                    const next = REPLY_SORT_FILTERS.find((entry) => entry === value[0]);
                    if (next === undefined) return;
                    finishEditing();
                    setSortFilter(next);
                    setSelectedId(null);
                  }}
                  size="sm"
                  variant="outline"
                >
                  {REPLY_SORT_FILTERS.map((entry) => (
                    <Toggle key={entry} value={entry}>
                      {m(SORT_LABELS[entry])}
                      <span className="text-muted-foreground tabular-nums">{sorts[entry]}</span>
                    </Toggle>
                  ))}
                </ToggleGroup>
              )}
            </div>
            <div className="flex min-h-0 flex-1">
              <section
                aria-label={m(VIEW_LABELS[view])}
                className="flex w-80 shrink-0 flex-col gap-0.5 overflow-y-auto border-r p-1.5"
              >
                {outbox.length > 0 || savedDrafts.length > 0 ? (
                  <div className="mb-1 flex flex-col gap-0.5 border-b pb-1.5">
                    <h2 className="px-3 pt-1 text-xs font-medium text-muted-foreground">
                      <T>Sending</T>
                    </h2>
                    {outbox.map((reply) => (
                      <SendingRow
                        key={reply.id}
                        reply={reply}
                        sendingReady={sendingReady}
                        environmentId={environmentId}
                        showApproval={
                          reply.status === "sending" &&
                          reply.sendThreadId !== undefined &&
                          approvalThreadIds.includes(reply.sendThreadId)
                        }
                        disabled={!canResolve}
                        onOpenThread={openThread}
                        onRetry={() => void save([reply.id], { action: "retry" })}
                        onReopen={() => void save([reply.id], { action: "reopen" })}
                      />
                    ))}
                    {savedDrafts.map((reply) => (
                      <div key={reply.id} className="flex flex-col gap-1 rounded-md px-3 py-2">
                        <span className="truncate text-sm font-medium">{reply.from.name}</span>
                        <span className="text-xs text-success-foreground">
                          <T>Saved to your Slack drafts</T>
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}
                {items.length === 0 && (view !== "all" || fyi.length === 0) ? (
                  <p className="p-3 text-sm text-muted-foreground">
                    <T>Nothing here.</T>
                  </p>
                ) : null}
                {items.map((reply) => (
                  <ReplyRow
                    key={reply.id}
                    reply={reply}
                    selected={reply.id === current?.id}
                    time={formatDayAwareTimestamp(
                      reply.receivedAt,
                      timestampFormat,
                      undefined,
                      undefined,
                      m,
                    )}
                    onSelect={view === "fyi" ? null : () => select(reply.id)}
                  />
                ))}
                {view === "all" && fyi.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      finishEditing();
                      setView("fyi");
                    }}
                    className="mt-1 flex items-center gap-2 rounded-md border border-dashed px-3 py-2 text-left text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <span className="flex-1">
                      <T>
                        <Var>{fyi.length}</Var> updates that need no reply
                      </T>
                    </span>
                    <span className="text-xs">
                      <T>Review</T>
                    </span>
                  </button>
                ) : null}
              </section>
              <main className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both">
                {view === "fyi" ? (
                  fyi.length === 0 ? (
                    caughtUp
                  ) : (
                    <div className="mx-auto flex max-w-2xl flex-col gap-3 p-6">
                      <h2 className="text-lg font-medium">
                        <T>Updates that need no reply</T>
                      </h2>
                      {fyi.map((reply) => (
                        <div key={reply.id} className="rounded-lg border bg-card p-3">
                          <div className="text-sm font-medium">{reply.from.name}</div>
                          <div className="text-sm text-muted-foreground">{reply.wants}</div>
                        </div>
                      ))}
                      <div>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!canResolve}
                          onClick={() => void markAllRead()}
                        >
                          <T>Mark all read</T>
                        </Button>
                      </div>
                    </div>
                  )
                ) : current === null ? (
                  caughtUp
                ) : (
                  <ReplyFocus
                    key={current.id}
                    reply={current}
                    draft={draftOf(current)}
                    editing={editing?.id === current.id}
                    disabled={!canResolve}
                    draftBox={draftBox}
                    time={formatDayAwareTimestamp(
                      current.receivedAt,
                      timestampFormat,
                      undefined,
                      undefined,
                      m,
                    )}
                    laterOpen={laterOpen}
                    snoozeOptions={snoozeTimes(new Date(now)).map((option) => ({
                      ...option,
                      label: formatUpcomingTimestamp(
                        option.at.toISOString(),
                        timestampFormat,
                        undefined,
                        undefined,
                        m,
                      ),
                    }))}
                    polishing={isPolishing(current, now)}
                    onPolish={(request) => startPolish(current, request)}
                    onRestorePrevious={() => restorePrevious(current)}
                    onSaveAsSlackDraft={() => void saveAsSlackDraft(current)}
                    onDraftChange={(text) => setEditing({ id: current.id, text })}
                    onCancelEdit={() => setEditing(null)}
                    canSend={setUp[current.source]}
                    onSend={() => void send(current)}
                    onToggleEdit={() => toggleEditing(current)}
                    onLaterOpenChange={setLaterOpen}
                    onSnooze={(at) => snooze(current, at)}
                    onDismiss={() => void dismiss(current)}
                    onRemindChange={(remindIfNoReply) =>
                      void save([current.id], { action: "edit", remindIfNoReply })
                    }
                  />
                )}
              </main>
            </div>
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
            {load.state === "loading" ? (
              <T>Loading replies…</T>
            ) : load.state === "unavailable" ? (
              <T>Replies need a connected local LazOS server.</T>
            ) : (
              <T>
                Couldn't read the replies file at <Var>{load.path}</Var>. Fix or move it, and
                Replies load again.
              </T>
            )}
          </div>
        )}
      </div>
    </SidebarInset>
  );
}

function HatDot({ hat }: { hat: string | undefined }) {
  const m = useMessages();
  if (hat === undefined) return null;
  const known = HATS[hat];
  return (
    <span
      className={cn("size-2 shrink-0 rounded-full", known?.dot ?? "bg-muted-foreground")}
      role="img"
      aria-label={known ? m(known.label) : hat}
    />
  );
}

function SortChip({ reply }: { reply: Reply }) {
  const m = useMessages();
  if (reply.sort === undefined || reply.sort === "skip") return null;
  return (
    <Badge
      variant={reply.sort === "dispatch" ? "success" : reply.sort === "prep" ? "info" : "warning"}
      size="sm"
    >
      {m(SORT_LABELS[reply.sort])}
    </Badge>
  );
}

function ReplyRow({
  reply,
  selected,
  time,
  onSelect,
}: {
  reply: Reply;
  selected: boolean;
  time: string;
  onSelect: (() => void) | null;
}) {
  const content = (
    <>
      <span className="flex items-center gap-2">
        <HatDot hat={reply.hat} />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{reply.from.name}</span>
        <SortChip reply={reply} />
        <span className="shrink-0 text-xs text-muted-foreground">{time}</span>
      </span>
      <span className="truncate text-sm text-muted-foreground">{reply.wants}</span>
    </>
  );
  if (onSelect === null)
    return <div className="flex flex-col gap-0.5 rounded-md px-3 py-2">{content}</div>;
  return (
    <button
      type="button"
      data-reply-id={reply.id}
      aria-current={selected ? "true" : undefined}
      onClick={onSelect}
      className={cn(
        "flex w-full flex-col gap-0.5 rounded-md px-3 py-2 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
        selected && "bg-accent",
      )}
    >
      {content}
    </button>
  );
}

function SendingRow({
  reply,
  sendingReady,
  environmentId,
  showApproval,
  disabled,
  onOpenThread,
  onRetry,
  onReopen,
}: {
  reply: Reply;
  sendingReady: SendingReady;
  environmentId: EnvironmentId | null;
  showApproval: boolean;
  disabled: boolean;
  onOpenThread: (threadId: string) => void;
  onRetry: () => void;
  onReopen: () => void;
}) {
  const gt = useGT();
  const failed = reply.status === "failed";
  const threadId = reply.status === "sending" ? reply.sendThreadId : undefined;
  const sendingLabel = reply.saveAsDraft === true ? gt`Saving to your Slack drafts…` : gt`Sending…`;
  const status = failed
    ? (reply.failReason ?? gt`Sending failed.`)
    : reply.status === "sending"
      ? sendingLabel
      : sendingReady[reply.source]
        ? sendingLabel
        : reply.source === "slack"
          ? gt`Slack sending isn't set up. Ask an agent to run lazos_slack_setup.`
          : gt`Gmail sending isn't set up. Ask an agent to run lazos_gmail_setup.`;
  return (
    <div className="flex flex-col gap-1 rounded-md px-3 py-2">
      <span className="truncate text-sm font-medium">{reply.from.name}</span>
      <span
        className={cn("text-xs", failed ? "text-destructive-foreground" : "text-muted-foreground")}
      >
        {status}
      </span>
      {failed && reply.maybeSent === true ? (
        <span className="text-xs text-warning-foreground">
          {reply.source === "slack" ? (
            <T>This may already have been sent on Slack; check before retrying.</T>
          ) : (
            <T>
              This email may already have been sent. Check your Sent mail; to send it anyway, reopen
              it and approve it again.
            </T>
          )}
        </span>
      ) : null}
      {showApproval && threadId !== undefined && environmentId !== null ? (
        <SendApproval environmentId={environmentId} threadId={threadId} reply={reply} />
      ) : null}
      {threadId !== undefined || reply.status !== "sending" ? (
        <span className="flex flex-wrap gap-1">
          {threadId !== undefined ? (
            <Button size="xs" variant="outline" onClick={() => onOpenThread(threadId)}>
              <T>Open thread</T>
            </Button>
          ) : null}
          {failed ? (
            <Button size="xs" variant="outline" disabled={disabled} onClick={onRetry}>
              <T>Retry</T>
            </Button>
          ) : null}
          {reply.status !== "sending" ? (
            <Button size="xs" variant="outline" disabled={disabled} onClick={onReopen}>
              <T>Reopen</T>
            </Button>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

function ReplyFocus({
  reply,
  draft,
  editing,
  disabled,
  draftBox,
  time,
  laterOpen,
  snoozeOptions,
  polishing,
  onPolish,
  onRestorePrevious,
  onSaveAsSlackDraft,
  onDraftChange,
  onCancelEdit,
  canSend,
  onSend,
  onToggleEdit,
  onLaterOpenChange,
  onSnooze,
  onDismiss,
  onRemindChange,
}: {
  reply: Reply;
  draft: string;
  editing: boolean;
  disabled: boolean;
  draftBox: RefObject<HTMLTextAreaElement | null>;
  time: string;
  laterOpen: boolean;
  snoozeOptions: ReadonlyArray<{
    choice: "today" | "tomorrow" | "monday";
    at: Date;
    label: string;
  }>;
  polishing: boolean;
  onPolish: (request: ReplyPolishRequest) => Promise<boolean>;
  onRestorePrevious: () => void;
  onSaveAsSlackDraft: () => void;
  onDraftChange: (text: string) => void;
  onCancelEdit: () => void;
  canSend: boolean;
  onSend: () => void;
  onToggleEdit: () => void;
  onLaterOpenChange: (open: boolean) => void;
  onSnooze: (at: Date) => void;
  onDismiss: () => void;
  onRemindChange: (remind: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const hat = reply.hat === undefined ? null : (HATS[reply.hat] ?? null);
  const firstName = reply.from.name.split(" ")[0] ?? reply.from.name;
  const source = reply.source;
  const choiceLabel = {
    today: gt`Later today`,
    tomorrow: gt`Tomorrow`,
    monday: gt`Monday`,
  } as const;
  const [instruction, setInstruction] = useState("");
  const [context, setContext] = useState("");
  const [contextOpen, setContextOpen] = useState(false);
  const canRestore =
    !editing && !polishing && reply.previousDraft !== undefined && reply.previousDraft !== draft;
  const polishDisabled = disabled || polishing;
  const runPolish = async (mode: ReplyPolishRequest["mode"]) => {
    const trimmed = context.trim();
    const started = await onPolish({
      mode,
      ...(mode === "revise" ? { instruction: instruction.trim() } : {}),
      ...(trimmed === "" ? {} : { context: trimmed }),
    });
    if (!started) return;
    if (mode === "revise") setInstruction("");
    setContext("");
    setContextOpen(false);
  };
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 p-6">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{reply.from.name}</div>
          <div className="truncate text-xs text-muted-foreground">
            {[reply.source === "slack" ? "Slack" : "Gmail", reply.where, time]
              .filter(Boolean)
              .join(" · ")}
          </div>
        </div>
        {reply.hat !== undefined ? (
          <Badge variant="outline">
            <HatDot hat={reply.hat} />
            {hat ? m(hat.label) : reply.hat}
          </Badge>
        ) : null}
      </div>

      <h2 className="text-lg leading-snug font-medium">{reply.wants}</h2>
      {reply.errandId === undefined ? (
        <p className="text-sm whitespace-pre-wrap text-muted-foreground">{reply.body}</p>
      ) : (
        <div className="flex flex-col gap-1">
          <p className="text-sm text-muted-foreground">
            <T>A new message for your errand in Ask. LazOS tells you there when they answer.</T>
          </p>
          <ErrandRecipient reply={reply} />
        </div>
      )}

      {reply.nextStep !== undefined ? (
        <div className="flex items-center gap-2 text-sm">
          <SortChip reply={reply} />
          <span className="text-muted-foreground">
            <T>Next step:</T>
          </span>
          <span className="min-w-0 flex-1">{reply.nextStep}</span>
        </div>
      ) : null}

      <div className="rounded-lg border bg-card">
        <div className="flex items-baseline gap-2 border-b px-3 py-2 text-sm">
          <span className="font-medium">
            <T>Draft ready</T>
          </span>
          <span className="text-xs text-muted-foreground">
            {gt`to ${{ firstName }} ${select({ source }, { slack: "on Slack", other: "by email" })}`}
          </span>
          {polishing ? (
            <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
              <Spinner size="xs" />
              <T>Polishing…</T>
            </span>
          ) : canRestore ? (
            <Button
              className="ml-auto"
              size="xs"
              variant="ghost-muted"
              disabled={disabled}
              onClick={onRestorePrevious}
            >
              <Undo2Icon />
              <T>Undo change</T>
            </Button>
          ) : null}
        </div>
        <div className="p-3">
          <Textarea
            ref={draftBox}
            aria-label={gt`Draft reply`}
            value={draft}
            readOnly={!editing}
            rows={6}
            onChange={(event) => onDraftChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && editing) {
                event.preventDefault();
                onCancelEdit();
              } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                onSend();
              }
            }}
          />
        </div>
        <div className="flex flex-col gap-2 border-t px-3 py-2">
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={polishDisabled}
              onClick={() => void runPolish("polish")}
            >
              <PenLineIcon />
              <T>Polish</T>
              <Kbd>P</Kbd>
            </Button>
            <Input
              size="sm"
              className="min-w-0 flex-1"
              aria-label={gt`How to revise the draft`}
              placeholder={gt`How should it change? For example, shorter`}
              value={instruction}
              disabled={polishDisabled}
              onChange={(event) => setInstruction(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && instruction.trim() !== "") {
                  event.preventDefault();
                  void runPolish("revise");
                }
              }}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={polishDisabled || instruction.trim() === ""}
              onClick={() => void runPolish("revise")}
            >
              <T>Revise</T>
            </Button>
            <Button
              size="sm"
              variant="ghost-muted"
              aria-expanded={contextOpen}
              disabled={polishDisabled}
              onClick={() => setContextOpen((open) => !open)}
            >
              <T>Add context</T>
            </Button>
          </div>
          {contextOpen ? (
            <Textarea
              aria-label={gt`Context for the draft`}
              placeholder={gt`Facts the draft is missing. Polish and Revise use them.`}
              rows={2}
              value={context}
              disabled={polishDisabled}
              onChange={(event) => setContext(event.target.value)}
            />
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t px-3 py-2">
          {canSend ? null : (
            <p className="basis-full text-xs text-warning-foreground">
              {reply.source === "slack" ? (
                <T>Set up Slack to send this. Your draft stays here.</T>
              ) : (
                <T>Set up Gmail to send this. Your draft stays here.</T>
              )}
            </p>
          )}
          <Button size="sm" disabled={disabled || !canSend} onClick={onSend}>
            <T>Send</T>
            <Kbd>↵</Kbd>
          </Button>
          {reply.source === "slack" ? (
            <Button
              size="sm"
              variant="outline"
              disabled={disabled || !canSend}
              onClick={onSaveAsSlackDraft}
            >
              <T>Save as Slack draft</T>
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || polishing}
            onClick={onToggleEdit}
          >
            {editing ? <T>Done editing</T> : <T>Edit</T>}
            <Kbd>E</Kbd>
          </Button>
          <Menu open={laterOpen} onOpenChange={onLaterOpenChange}>
            <MenuTrigger render={<Button size="sm" variant="outline" disabled={disabled} />}>
              <T>Later</T>
              <Kbd>H</Kbd>
            </MenuTrigger>
            <MenuPopup align="start">
              {snoozeOptions.map((option) => (
                <MenuItem key={option.choice} onClick={() => onSnooze(option.at)}>
                  {choiceLabel[option.choice]}
                  <MenuShortcut>{option.label}</MenuShortcut>
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
          <Button size="sm" variant="outline" disabled={disabled} onClick={onDismiss}>
            <T>Dismiss</T>
            <Kbd>D</Kbd>
          </Button>
          <label className="ml-auto flex cursor-pointer items-center gap-2 text-sm text-muted-foreground">
            <Checkbox
              checked={reply.remindIfNoReply}
              disabled={disabled}
              onCheckedChange={onRemindChange}
            />
            <T>Remind me if no reply</T>
          </label>
        </div>
      </div>

      {reply.why.length > 0 ? (
        <Collapsible>
          <CollapsibleTrigger render={<Button variant="ghost-muted" size="xs" />}>
            <T>Why this draft</T>
            <ChevronDownIcon />
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <ul className="mt-2 list-disc space-y-1 pl-6 text-sm text-muted-foreground">
              {reply.why.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </CollapsiblePanel>
        </Collapsible>
      ) : null}

      <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
        <span className="flex items-center gap-1">
          <Kbd>J</Kbd>
          <Kbd>K</Kbd>
          <T>next and previous</T>
        </span>
      </div>
    </div>
  );
}
