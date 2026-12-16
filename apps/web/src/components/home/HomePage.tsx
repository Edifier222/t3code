import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  fullAccessOverrideExplanation,
  PUSH_HOOKS_APPROVAL_QUESTION,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import type { Reply, ReplyResolution } from "@t3tools/shared/replies";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { HouseIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { isElectron } from "~/env";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "~/hooks/useLocalStorage";
import { useClientSettings } from "~/hooks/useSettings";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useProjects } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { lazosReplies } from "~/state/lazosReplies";
import { useEnvironmentScope } from "~/state/session";
import { environmentThreadDetails, threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import {
  formatElapsedDurationLabel,
  formatRelativeTimeLabel,
  formatUpcomingTimestamp,
} from "~/timestampFormat";
import { ROLE_LABEL } from "../board/BoardPipeline";
import { ApprovalText } from "../chat/ApprovalText";
import { ComposerPendingApprovalActions } from "../chat/ComposerPendingApprovalActions";
import { PushHooksApprovalDetails } from "../chat/PushHooksApprovalDetails";
import { SendApproval } from "../replies/SendApproval";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  type CatchUpItem,
  catchUpItems,
  type HomeThread,
  needsAnswer,
  type NeedsYouItem,
  type RunningItem,
  runningItems,
} from "./homeModel";
import { useHomeSources } from "./useHome";

const LAST_SEEN_KEY = "lazos:home:lastSeenAt";
const LastSeen = Schema.NullOr(Schema.String);
/** With no visit recorded on this device, Catch-up covers the last day. */
const FIRST_VISIT_WINDOW_MS = 24 * 60 * 60_000;
/** Thread requests whose details are loaded; the rest only link to their thread. */
const DETAIL_LIMIT = 5;
const TOP_DRAFTS = 3;

export function HomePage() {
  const gt = useGT();
  const navigate = useNavigate();
  const home = useHomeSources({ withTasks: true });
  const { sources, environmentId } = home;
  const nowMs = Date.parse(sources.now);
  const projects = useProjects();
  const [openedAt] = useState(() => new Date().toISOString());
  const [since, setSince] = useState(
    () =>
      readLocalStorageValue(LAST_SEEN_KEY, null, LastSeen) ??
      new Date(Date.now() - FIRST_VISIT_WINDOW_MS).toISOString(),
  );
  const [, setLastSeen] = useLocalStorage(LAST_SEEN_KEY, null, LastSeen);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leaving Home records this visit in localStorage, so the next Catch-up starts here.
  useEffect(
    () => () =>
      writeLocalStorageValue(
        LAST_SEEN_KEY,
        (current) => (current !== null && current > openedAt ? current : openedAt),
        null,
        LastSeen,
      ),
    [openedAt],
  );

  const running = runningItems(sources);
  const catchUp = catchUpItems(sources, since);
  const withDetails = new Set(
    home.needsYou
      .filter((item) => item.kind === "thread" && (item.ask === "approval" || item.ask === "input"))
      .slice(0, DETAIL_LIMIT)
      .map((item) => item.key),
  );

  const projectTitle = (thread: HomeThread) =>
    projects.find(
      (project) =>
        project.environmentId === thread.environmentId && project.id === thread.projectId,
    )?.title ?? null;

  const openThread = (environment: string, threadId: string) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(
        scopeThreadRef(EnvironmentId.make(environment), ThreadId.make(threadId)),
      ),
    });
  };

  const markAllSeen = () => {
    const now = new Date().toISOString();
    setSince(now);
    setLastSeen(now);
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <HouseIcon className="size-4 text-muted-foreground" />
            <h1 className="truncate text-sm font-medium">
              <T>Home</T>
            </h1>
          </div>
        </WorkspacePageHeader>
        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-6">
            <Section
              title={gt`Needs you now`}
              count={home.needsYou.length}
              empty={gt`Nothing is waiting on you.`}
            >
              {home.repliesUnreadable ? (
                <Notice>
                  <T>Couldn&apos;t read Replies. Drafts and sends may be missing here.</T>
                </Notice>
              ) : null}
              {home.boardUnreadable ? (
                <Notice>
                  <T>Couldn&apos;t read the Board. Its cards may be missing here.</T>
                </Notice>
              ) : null}
              {home.needsYou.map((item) => (
                <NeedsYouRow
                  key={item.key}
                  item={item}
                  nowMs={nowMs}
                  environmentId={environmentId}
                  showDetails={withDetails.has(item.key)}
                  projectTitle={projectTitle}
                  onOpenThread={openThread}
                  onMarkDone={needsAnswer(item) ? null : () => home.markDone(item.key)}
                />
              ))}
            </Section>

            <Section title={gt`Running`} count={running.length} empty={gt`No agents are working.`}>
              {running.map((item) => (
                <RunningRow
                  key={item.key}
                  item={item}
                  nowMs={nowMs}
                  project={item.thread === null ? null : projectTitle(item.thread)}
                  onOpen={() =>
                    item.thread !== null
                      ? openThread(item.thread.environmentId, item.thread.id)
                      : void navigate({ to: "/settings/scheduled-tasks" })
                  }
                />
              ))}
            </Section>

            <Section
              title={gt`Catch-up`}
              count={catchUp.length}
              empty={gt`Nothing finished since you last looked.`}
              action={
                catchUp.length > 0 ? (
                  <Button size="xs" variant="outline" onClick={markAllSeen}>
                    <T>Mark all seen</T>
                  </Button>
                ) : null
              }
            >
              {home.tasksError !== null ? <Notice>{home.tasksError}</Notice> : null}
              {catchUp.map((item) => (
                <CatchUpRow
                  key={item.key}
                  item={item}
                  nowMs={nowMs}
                  onOpen={() => {
                    if (item.kind === "run" && item.task.threadId !== null && environmentId)
                      openThread(environmentId, item.task.threadId);
                    else if (item.kind === "run")
                      void navigate({ to: "/settings/scheduled-tasks" });
                    else if (item.kind === "card-done") void navigate({ to: "/board" });
                    else void navigate({ to: "/replies" });
                  }}
                />
              ))}
            </Section>
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}

function Section({
  title,
  count,
  empty,
  action,
  children,
}: {
  title: string;
  count: number;
  empty: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-medium">{title}</h2>
        <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
        <span className="flex-1" />
        {action}
      </div>
      <div className="flex flex-col gap-1.5">
        {children}
        {count === 0 ? <p className="text-sm text-muted-foreground">{empty}</p> : null}
      </div>
    </section>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return <p className="text-xs text-warning-foreground">{children}</p>;
}

function Row({
  source,
  title,
  age,
  children,
  actions,
}: {
  source: string;
  title: string;
  age: string;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5 rounded-md border bg-background px-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <Badge size="sm" variant="outline">
          {source}
        </Badge>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{age}</span>
      </div>
      {children}
      {actions ? <div className="flex flex-wrap gap-1">{actions}</div> : null}
    </div>
  );
}

function NeedsYouRow({
  item,
  nowMs,
  environmentId,
  showDetails,
  projectTitle,
  onOpenThread,
  onMarkDone,
}: {
  item: NeedsYouItem;
  nowMs: number;
  environmentId: EnvironmentId | null;
  showDetails: boolean;
  projectTitle: (thread: HomeThread) => string | null;
  onOpenThread: (environmentId: string, threadId: string) => void;
  onMarkDone: (() => void) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const age = formatRelativeTimeLabel(item.at, nowMs, m);
  const doneButton =
    onMarkDone === null ? null : (
      <Button size="xs" variant="ghost" onClick={onMarkDone}>
        <T>Mark done</T>
      </Button>
    );

  switch (item.kind) {
    case "thread": {
      const { thread } = item;
      const project = projectTitle(thread);
      const asks = {
        approval: gt`Asks for your approval`,
        input: gt`Asks you a question`,
        plan: gt`A plan is ready for your review`,
        guest: gt`A guest message waits for you`,
      }[item.ask];
      return (
        <Row
          source={item.card !== null ? gt`Board` : (project ?? gt`Thread`)}
          title={item.card?.title ?? thread.title}
          age={age}
          actions={
            <Button
              size="xs"
              variant="outline"
              onClick={() => onOpenThread(thread.environmentId, thread.id)}
            >
              <T>Open thread</T>
            </Button>
          }
        >
          <span className="text-xs text-muted-foreground">
            {item.card !== null ? `${thread.title} · ${asks}` : asks}
          </span>
          {showDetails ? (
            <ThreadRequestDetails
              thread={{ environmentId: thread.environmentId, threadId: thread.id }}
            />
          ) : null}
        </Row>
      );
    }
    case "send-approval":
      return (
        <Row source={sourceLabel(item.reply, gt)} title={item.reply.from.name} age={age}>
          {environmentId !== null ? (
            <SendApproval
              environmentId={environmentId}
              threadId={item.threadId}
              reply={item.reply}
            />
          ) : null}
        </Row>
      );
    case "send-failed":
      return <FailedSendRow reply={item.reply} age={age} />;
    case "drafts": {
      const count = item.replies.length;
      return (
        <Row
          source={gt`Replies`}
          title={gt`${plural({ count }, { one: "1 draft waits for you", other: part`${{ count }} drafts wait for you` })}`}
          age={age}
          actions={
            <Button size="xs" variant="outline" onClick={() => void navigate({ to: "/replies" })}>
              <T>Open Replies</T>
            </Button>
          }
        >
          <ul className="flex flex-col">
            {item.replies.slice(0, TOP_DRAFTS).map((reply) => (
              <li key={reply.id}>
                <button
                  type="button"
                  onClick={() => void navigate({ to: "/replies", search: { reply: reply.id } })}
                  className="flex w-full min-w-0 items-center gap-2 rounded-sm px-1 py-0.5 text-left text-xs hover:bg-accent"
                >
                  <span className="shrink-0 font-medium">{reply.from.name}</span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {reply.wants}
                  </span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">
                    {formatRelativeTimeLabel(reply.receivedAt, nowMs, m)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Row>
      );
    }
    case "card": {
      const { card } = item;
      const run = card.runs.at(-1);
      const reason =
        item.reason === "blocked"
          ? (card.blockedReason ?? gt`Blocked`)
          : item.reason === "build-limit"
            ? gt`Build limit reached: your call`
            : item.reason === "your-turn"
              ? gt`Investigation finished: your turn`
              : run !== undefined
                ? gt`${{ step: m(ROLE_LABEL[run.role]) }} agent waits on you`
                : gt`Waits on you`;
      return (
        <Row
          source={gt`Board`}
          title={card.title}
          age={age}
          actions={
            <>
              {run !== undefined ? (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => onOpenThread(run.environmentId, run.threadId)}
                >
                  <T>Open thread</T>
                </Button>
              ) : null}
              <Button size="xs" variant="outline" onClick={() => void navigate({ to: "/board" })}>
                <T>Open Board</T>
              </Button>
              {doneButton}
            </>
          }
        >
          <span
            className={
              item.reason === "blocked"
                ? "text-xs text-destructive-foreground"
                : "text-xs text-warning-foreground"
            }
          >
            {reason}
          </span>
        </Row>
      );
    }
    case "usage-limit": {
      const count = item.threads.length;
      return (
        <Row
          source={gt`Usage`}
          title={gt`Usage limit reached`}
          age={age}
          actions={
            <>
              <Button size="xs" variant="outline" onClick={() => void navigate({ to: "/usage" })}>
                <T>Open Usage</T>
              </Button>
              {count === 1 ? (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => onOpenThread(item.threads[0]!.environmentId, item.threads[0]!.id)}
                >
                  <T>Open thread</T>
                </Button>
              ) : null}
              {doneButton}
            </>
          }
        >
          <span className="text-xs text-warning-foreground">
            {gt`${plural({ count }, { one: "1 thread stopped.", other: part`${{ count }} threads stopped.` })}`}
          </span>
          {item.resetAt !== null ? (
            <span className="text-xs text-muted-foreground">
              {gt`Resets ${{ resetAt: formatUpcomingTimestamp(item.resetAt, timestampFormat, nowMs, undefined, m) }}`}
            </span>
          ) : null}
        </Row>
      );
    }
  }
}

function sourceLabel(reply: Reply, gt: ReturnType<typeof useGT>) {
  return reply.source === "slack" ? gt`Slack` : gt`Gmail`;
}

/** What a waiting thread asks, answered with the same command as the thread view. */
function ThreadRequestDetails({ thread }: { thread: ScopedThreadRef }) {
  const gt = useGT();
  const messages = useMessages();
  const requests = useAtomValue(environmentThreadDetails.pendingRequestsAtom(thread));
  const canRespond = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const approval = requests?.approvals[0];
  const question = requests?.userInputs[0]?.questions[0];
  if (approval === undefined)
    return question === undefined ? null : (
      <p className="text-sm whitespace-pre-wrap">{question.question}</p>
    );
  return (
    <div className="flex flex-col gap-1.5 text-xs">
      {approval.pushHooks ? (
        <>
          <p>{messages(PUSH_HOOKS_APPROVAL_QUESTION)}</p>
          <PushHooksApprovalDetails pushHooks={approval.pushHooks} />
        </>
      ) : (
        <ApprovalText text={approval.detail || approval.requestKind} />
      )}
      {approval.reason ? <p className="text-muted-foreground">{approval.reason}</p> : null}
      {approval.fullAccessOverride ? (
        <p className="text-muted-foreground">
          {fullAccessOverrideExplanation(approval.fullAccessOverride, messages)}
        </p>
      ) : null}
      {approval.responseCapability !== "live" ? (
        <p className="text-warning-foreground">
          <T>The agent stopped. Open the thread to restart it.</T>
        </p>
      ) : null}
      <div className="flex flex-wrap gap-1">
        <ComposerPendingApprovalActions
          requestId={approval.requestId}
          isResponding={responding}
          canRespond={approval.responseCapability === "live"}
          disabled={!canRespond}
          options={approval.options}
          onRespondToApproval={async (requestId, decision) => {
            if (!canRespond || responding) return;
            setResponding(true);
            setError(null);
            const result = await respond({
              environmentId: thread.environmentId,
              input: { threadId: thread.threadId, requestId, decision },
            });
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const failure = squashAtomCommandFailure(result);
              setError(
                failure instanceof Error
                  ? failure.message
                  : gt`Failed to submit approval decision.`,
              );
            }
            setResponding(false);
            return result;
          }}
        />
      </div>
      {error !== null ? (
        <p role="alert" className="text-destructive-foreground">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function FailedSendRow({ reply, age }: { reply: Reply; age: string }) {
  const gt = useGT();
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const resolve = useAtomCommand(lazosReplies.resolve, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const act = async (resolution: ReplyResolution) => {
    if (environmentId === null || busy) return;
    setBusy(true);
    const result = await resolve({ environmentId, input: { ids: [reply.id], resolution } });
    setBusy(false);
    if (result._tag !== "Success")
      toastManager.add({ type: "error", title: gt`Couldn't save to Replies. Try again.` });
    else if (result.value.refused.length > 0)
      toastManager.add({
        type: "warning",
        title: gt`Replies didn't change that.`,
        description: result.value.refused.join("\n"),
      });
  };
  return (
    <Row
      source={sourceLabel(reply, gt)}
      title={reply.from.name}
      age={age}
      actions={
        <>
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => void act({ action: "retry" })}
          >
            <T>Retry</T>
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => void act({ action: "reopen" })}
          >
            <T>Reopen</T>
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void navigate({ to: "/replies", search: { reply: reply.id } })}
          >
            <T>Open Replies</T>
          </Button>
        </>
      }
    >
      <span className="text-xs text-destructive-foreground">
        {reply.failReason ?? gt`Sending failed.`}
      </span>
      {reply.maybeSent === true ? (
        <span className="text-xs text-warning-foreground">
          <T>This may already have been sent on Slack; check before retrying.</T>
        </span>
      ) : null}
    </Row>
  );
}

function RunningRow({
  item,
  nowMs,
  project,
  onOpen,
}: {
  item: RunningItem;
  nowMs: number;
  project: string | null;
  onOpen: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const source =
    item.source === "board"
      ? gt`Board`
      : item.source === "send"
        ? gt`Sending`
        : item.source === "scheduled"
          ? gt`Scheduled`
          : (project ?? gt`Thread`);
  const run = item.source === "board" ? item.card.runs.at(-1) : undefined;
  const status =
    run === undefined ? gt`Working` : gt`${{ step: m(ROLE_LABEL[run.role]) }} agent working`;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-w-0 items-center gap-2 rounded-md border bg-background px-3 py-2 text-left hover:border-ring"
    >
      <Badge size="sm" variant="outline">
        {source}
      </Badge>
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{item.title}</span>
      <span className="shrink-0 text-xs text-info-foreground">{status}</span>
      <span className="w-10 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
        {formatElapsedDurationLabel(item.startedAt, nowMs, m)}
      </span>
    </button>
  );
}

function CatchUpRow({
  item,
  nowMs,
  onOpen,
}: {
  item: CatchUpItem;
  nowMs: number;
  onOpen: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [source, title, outcome, failed] =
    item.kind === "reply-sent"
      ? [sourceLabel(item.reply, gt), item.reply.from.name, gt`Reply sent`, false]
      : item.kind === "card-done"
        ? [gt`Board`, item.card.title, gt`Card done`, false]
        : [
            gt`Scheduled`,
            item.task.title,
            item.ok ? gt`Run finished` : (item.task.lastRunError ?? gt`Run failed`),
            !item.ok,
          ];
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-w-0 items-center gap-2 rounded-md px-3 py-1.5 text-left hover:bg-accent"
    >
      <Badge size="sm" variant="outline">
        {source}
      </Badge>
      <span className="min-w-0 flex-1 truncate text-sm">{title}</span>
      <span
        className={
          failed
            ? "max-w-60 shrink-0 truncate text-xs text-destructive-foreground"
            : "shrink-0 text-xs text-muted-foreground"
        }
      >
        {outcome}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {formatRelativeTimeLabel(item.at, nowMs, m)}
      </span>
    </button>
  );
}
