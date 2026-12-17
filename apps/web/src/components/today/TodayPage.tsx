import { useAtomValue } from "@effect/atom-react";
import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  groupByHat,
  pendingProposals,
  type TodayFile,
  type TodayHat,
  type TodayItem,
  type TodayKind,
  type TodayMeeting,
  type TodayResolution,
  todayStatus,
} from "@t3tools/shared/lazosToday";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { CalendarCheckIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { isElectron } from "~/env";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { lazosToday } from "~/state/lazosToday";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatRelativeTimeLabel, formatShortTimestamp } from "~/timestampFormat";
import { BOARD_COLUMNS, type BoardCard, liveCards } from "../board/boardModel";
import { useBoard } from "../board/useBoard";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

const NOT_PERMITTED = Atom.make(false).pipe(Atom.withLabel("web-today-resolve:none"));
/** Meetings read longer ago than this are shown as stale. */
const STALE_MS = 24 * 60 * 60_000;
/** Done and dismissed items stay restorable here for a week. */
const CLOSED_WINDOW_MS = 7 * 24 * 60 * 60_000;
const NO_HAT = "__no-hat";

const localDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** Tomorrow at 9:00 in the person's own time. */
function tomorrowMorning(nowMs: number): string {
  const date = new Date(nowMs);
  date.setDate(date.getDate() + 1);
  date.setHours(9, 0, 0, 0);
  return date.toISOString();
}

/**
 * Today: the day's meetings, To-dos and Follow-ups under each Hat. Agents only propose; the
 * person accepts or dismisses each proposal here, and every decision can be taken back.
 */
export function TodayPage() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId);
  const connectedId =
    environmentId !== null &&
    availableScratchWorkspaceRoot(environment?.connection.phase, environment?.serverConfig) !== null
      ? environmentId
      : null;
  const query = useEnvironmentQuery(
    connectedId === null ? null : lazosToday.get({ environmentId: connectedId, input: {} }),
  );
  const resolveCommand = useAtomCommand(lazosToday.resolve, { reportFailure: false });
  const { load } = useBoard();
  const cards = load.state === "ready" ? liveCards(load.board) : [];
  const canResolve = useAtomValue(
    environmentId === null ? NOT_PERMITTED : lazosToday.resolve.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState(false);
  const now = `${useNowMinute()}:00.000Z`;
  const nowMs = Date.parse(now);

  const resolve = async (resolution: TodayResolution) => {
    if (connectedId === null) return false;
    setBusy(true);
    const result = await resolveCommand({ environmentId: connectedId, input: resolution });
    setBusy(false);
    if (result._tag !== "Success") {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Couldn't save that.`,
        description: failure instanceof Error ? failure.message : undefined,
      });
      return false;
    }
    query.refresh();
    return true;
  };

  const file = query.data;
  return (
    <SidebarInset
      {...workspaceAreaProps("today", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <CalendarCheckIcon className="size-4 text-muted-foreground" />
            <h1 className="truncate text-sm font-medium">
              <T>Today</T>
            </h1>
          </div>
        </WorkspacePageHeader>
        {connectedId === null ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                <T>Today lives on your Mac</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Connect to the primary environment to see your day.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-6">
              {query.error !== null ? (
                <p role="alert" className="text-xs text-warning-foreground">
                  {gt`Couldn't read Today: ${{ error: query.error }}`}
                </p>
              ) : null}
              {file === null ? null : (
                <TodayContent
                  file={file}
                  cardOf={(id) => cards.find((card) => card.todoId === id)}
                  now={now}
                  nowMs={nowMs}
                  disabled={!canResolve || busy}
                  onResolve={resolve}
                />
              )}
            </div>
          </div>
        )}
      </div>
    </SidebarInset>
  );
}

function TodayContent({
  file,
  cardOf,
  now,
  nowMs,
  disabled,
  onResolve,
}: {
  file: TodayFile;
  /** The live Board card that delivers this To-do. */
  cardOf: (todoId: string) => BoardCard | undefined;
  now: string;
  nowMs: number;
  disabled: boolean;
  onResolve: (resolution: TodayResolution) => Promise<boolean>;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const day = localDay(new Date(nowMs));
  const proposals = pendingProposals(file);
  const groups = groupByHat(file, now, day);
  const items = Object.values(file.items);
  const snoozed = items.filter((item) => todayStatus(item, now) === "snoozed");
  const closed = items
    .filter(
      (item) =>
        (item.status === "done" || item.status === "dismissed") &&
        nowMs - Date.parse(item.updatedAt) < CLOSED_WINDOW_MS,
    )
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const hatLabel = (id: string | undefined) => file.hats.find((hat) => hat.id === id)?.label;
  const readAt = file.meetings?.readAt;
  const stale = readAt !== undefined && nowMs - Date.parse(readAt) > STALE_MS;
  const row = (item: TodayItem, actions: ReactNode) => (
    <ItemRow
      key={item.id}
      item={item}
      hat={hatLabel(item.hat)}
      card={cardOf(item.id)}
      actions={actions}
    />
  );
  // A To-do sent to the Board becomes a card there; its Done closes the To-do.
  const boardButton = (item: TodayItem) => (
    <Button
      size="xs"
      variant="ghost"
      onClick={() => void navigate({ to: "/board", search: { todo: item.id } })}
    >
      {cardOf(item.id) === undefined ? <T>Send to Board</T> : <T>Open on Board</T>}
    </Button>
  );

  return (
    <>
      {proposals.length > 0 ? (
        <Section title={gt`Proposed`} count={proposals.length}>
          {proposals.map((item) =>
            row(
              item,
              <>
                <Button
                  size="xs"
                  disabled={disabled}
                  onClick={() => void onResolve({ action: "accept", id: item.id })}
                >
                  <T>Accept</T>
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => void onResolve({ action: "dismiss", id: item.id })}
                >
                  <T>Dismiss</T>
                </Button>
              </>,
            ),
          )}
        </Section>
      ) : null}

      <AddItem hats={file.hats} disabled={disabled} onResolve={onResolve} />

      {readAt === undefined ? (
        <p className="text-xs text-muted-foreground">
          <T>
            No meetings read yet. Turn on the look-around in Scheduled tasks to bring in Calendar
            and Granola.
          </T>
        </p>
      ) : (
        <p className={cn("text-xs", stale ? "text-warning-foreground" : "text-muted-foreground")}>
          {gt`Meetings read from Calendar ${{ age: formatRelativeTimeLabel(readAt, nowMs, m) }}`}
        </p>
      )}

      {groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>Nothing on your list today.</T>
        </p>
      ) : null}
      {groups.map((group) => (
        <Section
          key={group.hat?.id ?? NO_HAT}
          title={group.hat?.label ?? gt`No Hat`}
          count={group.meetings.length + group.todos.length + group.followUps.length}
        >
          {group.meetings.map((meeting) => (
            <MeetingRow key={meeting.id} meeting={meeting} />
          ))}
          {[...group.todos, ...group.followUps].map((item) =>
            row(
              item,
              <>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => void onResolve({ action: "done", id: item.id })}
                >
                  <T>Done</T>
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() =>
                    void onResolve({ action: "snooze", id: item.id, until: tomorrowMorning(nowMs) })
                  }
                >
                  <T>Snooze to tomorrow</T>
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => void onResolve({ action: "dismiss", id: item.id })}
                >
                  <T>Dismiss</T>
                </Button>
                {item.kind === "todo" ? boardButton(item) : null}
              </>,
            ),
          )}
        </Section>
      ))}

      {snoozed.length > 0 ? (
        <Section title={gt`Snoozed`} count={snoozed.length}>
          {snoozed.map((item) =>
            row(
              item,
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled}
                onClick={() => void onResolve({ action: "unsnooze", id: item.id })}
              >
                <T>Unsnooze</T>
              </Button>,
            ),
          )}
        </Section>
      ) : null}

      {closed.length > 0 ? (
        <Section title={gt`Done and dismissed this week`} count={closed.length}>
          {closed.map((item) =>
            row(
              item,
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled}
                onClick={() =>
                  void onResolve({
                    action: item.status === "done" ? "undo" : "restore",
                    id: item.id,
                  })
                }
              >
                {item.status === "done" ? <T>Undo</T> : <T>Restore</T>}
              </Button>,
            ),
          )}
        </Section>
      ) : null}
    </>
  );
}

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-medium">{title}</h2>
        <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
      </div>
      <div className="flex flex-col gap-1.5">{children}</div>
    </section>
  );
}

function ItemRow({
  item,
  hat,
  card,
  actions,
}: {
  item: TodayItem;
  hat: string | undefined;
  card: BoardCard | undefined;
  actions: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const column = BOARD_COLUMNS.find((entry) => entry.id === card?.column);
  const kind = item.kind === "todo" ? gt`To-do` : gt`Follow-up`;
  const person =
    item.person === undefined
      ? null
      : item.owes === "them"
        ? gt`${{ name: item.person.name }} owes you`
        : gt`You owe ${{ name: item.person.name }}`;
  return (
    <div className="flex flex-col gap-1.5 rounded-md border bg-background px-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <Badge size="sm" variant="outline">
          {kind}
        </Badge>
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-sm font-medium",
            (item.status === "done" || item.status === "dismissed") &&
              "text-muted-foreground line-through",
          )}
        >
          {item.title}
        </span>
        {item.due !== undefined ? (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {gt`Due ${{ due: item.due }}`}
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {hat !== undefined ? <span>{hat}</span> : null}
        {person !== null ? <span>{person}</span> : null}
        {item.minutes !== undefined ? <span>{gt`${{ minutes: item.minutes }} min`}</span> : null}
        {column !== undefined ? (
          <span className="text-info-foreground">
            {gt`On the Board: ${{ column: m(column.label) }}`}
          </span>
        ) : null}
        {item.inferred ? (
          <span>
            {item.source === undefined
              ? gt`Inferred`
              : gt`Inferred from ${{ source: item.source.source }}`}
          </span>
        ) : null}
      </div>
      {item.why !== undefined ? (
        <p className="line-clamp-2 text-xs text-muted-foreground">{item.why}</p>
      ) : null}
      <div className="flex flex-wrap gap-1">{actions}</div>
    </div>
  );
}

function MeetingRow({ meeting }: { meeting: TodayMeeting }) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-md border bg-background px-3 py-2">
      <Badge size="sm" variant="outline">
        {gt`Meeting`}
      </Badge>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {formatShortTimestamp(meeting.startsAt, timestampFormat)}
      </span>
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{meeting.title}</span>
      {meeting.attendees.length > 0 ? (
        <span className="max-w-56 shrink-0 truncate text-xs text-muted-foreground">
          {meeting.attendees.join(", ")}
        </span>
      ) : null}
    </div>
  );
}

function AddItem({
  hats,
  disabled,
  onResolve,
}: {
  hats: ReadonlyArray<TodayHat>;
  disabled: boolean;
  onResolve: (resolution: TodayResolution) => Promise<boolean>;
}) {
  const gt = useGT();
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<TodayKind>("todo");
  const [hat, setHat] = useState(NO_HAT);
  const add = async () => {
    if (title.trim() === "") return;
    const saved = await onResolve({
      action: "add",
      kind,
      title,
      ...(hat === NO_HAT ? {} : { hat }),
    });
    if (saved) setTitle("");
  };
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void add();
      }}
    >
      <div className="min-w-48 flex-1">
        <Input
          size="sm"
          value={title}
          placeholder={kind === "todo" ? gt`Add a To-do…` : gt`Add a Follow-up…`}
          aria-label={gt`Title`}
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      <ToggleGroup
        aria-label={gt`Kind`}
        value={[kind]}
        onValueChange={(value) => {
          if (value[0] === "todo" || value[0] === "follow-up") setKind(value[0]);
        }}
        size="sm"
        variant="outline"
      >
        <Toggle value="todo">{gt`To-do`}</Toggle>
        <Toggle value="follow-up">{gt`Follow-up`}</Toggle>
      </ToggleGroup>
      <ToggleGroup
        aria-label={gt`Hat`}
        value={[hat]}
        onValueChange={(value) => {
          if (value[0] !== undefined) setHat(value[0]);
        }}
        size="sm"
        variant="outline"
      >
        <Toggle value={NO_HAT}>{gt`No hat`}</Toggle>
        {hats.map((entry) => (
          <Toggle key={entry.id} value={entry.id}>
            {entry.label}
          </Toggle>
        ))}
      </ToggleGroup>
      <Button size="sm" type="submit" disabled={disabled || title.trim() === ""}>
        <T>Add</T>
      </Button>
    </form>
  );
}
