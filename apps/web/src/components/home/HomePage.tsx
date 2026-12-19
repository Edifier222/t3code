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
  type LazosControlInput,
  type LazosGateKind,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import type { LaunchEntry } from "@t3tools/shared/lazosControl";
import { failureGroups, type JobSummary, summarizeJobs } from "@t3tools/shared/lazosRuns";
import type { Reply, ReplyResolution } from "@t3tools/shared/replies";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { HouseIcon, PauseIcon, PlayIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { isElectron } from "~/env";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "~/hooks/useLocalStorage";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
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
import { ChangeSummary } from "../brain/brainLabels";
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
} from "@t3tools/client-runtime/lazos-home";
import { ChiefFeed } from "./ChiefFeed";
import { GatesPanel, gateKindLabel, gateLevelLabel } from "./GatesPanel";
import { SetupCard } from "./SetupCard";
import { useHomeSources } from "./useHome";
import { useLazosControl } from "./useLazosControl";

const LAST_SEEN_KEY = "lazos:home:lastSeenAt";
const LastSeen = Schema.NullOr(Schema.String);
/** With no visit recorded on this device, Catch-up covers the last day. */
const FIRST_VISIT_WINDOW_MS = 24 * 60 * 60_000;
/** Thread requests whose details are loaded; the rest only link to their thread. */
const DETAIL_LIMIT = 5;
const TOP_DRAFTS = 3;
/** The jobs table covers this window. */
const JOBS_WINDOW_MS = 7 * 24 * 60 * 60_000;
const TOP_ERRORS = 3;

export function HomePage() {
  const gt = useGT();
  const messages = useMessages();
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

  const control = useLazosControl();
  const [pausing, setPausing] = useState(false);
  const paused = control.pausedSince ?? null;
  const setPaused = async (next: boolean) => {
    setPausing(true);
    const outcome = await control.setPaused(next);
    setPausing(false);
    if (!outcome.ok)
      toastManager.add({
        type: "error",
        title: next ? gt`Couldn't pause the agents.` : gt`Couldn't unpause the agents.`,
        description: outcome.error,
      });
  };

  const running = runningItems(sources);
  const openProjects = (sources.projects?.projects ?? []).filter(
    (project) => project.record.state === "open",
  );
  const weekAgo = new Date(nowMs - JOBS_WINDOW_MS).toISOString();
  const jobs = summarizeJobs(sources.runs ?? [], weekAgo, sources.now);
  const errors = failureGroups(sources.runs ?? [], weekAgo).slice(0, TOP_ERRORS);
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
            <span className="flex-1" />
            {control.pausedSince !== undefined ? (
              <Button
                size="xs"
                variant={paused === null ? "outline" : "default"}
                disabled={!control.available || pausing}
                aria-pressed={paused !== null}
                onClick={() => void setPaused(paused === null)}
              >
                {paused === null ? <PauseIcon /> : <PlayIcon />}
                {paused === null ? <T>Pause all agents</T> : <T>Unpause agents</T>}
              </Button>
            ) : null}
          </div>
        </WorkspacePageHeader>
        {paused !== null ? (
          <div
            role="status"
            className="flex items-center gap-3 border-b bg-warning/8 px-4 py-2 text-warning-foreground"
          >
            <PauseIcon className="size-4 shrink-0" />
            <p className="min-w-0 flex-1 text-xs">
              {gt`All LazOS agents are paused since ${{ since: formatRelativeTimeLabel(paused, nowMs, messages) }}. Scheduled jobs skip, approved replies wait and the Board starts no new step; threads already running finish.`}
            </p>
            <Button
              size="xs"
              variant="outline"
              disabled={!control.available || pausing}
              onClick={() => void setPaused(false)}
            >
              <T>Unpause</T>
            </Button>
          </div>
        ) : null}
        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-6">
            <SetupCard environmentId={environmentId} nowMs={nowMs} onOpenThread={openThread} />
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

            <ChiefFeed environmentId={environmentId} nowMs={nowMs} />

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

            {openProjects.length > 0 ? (
              <Section title={gt`Projects`} count={openProjects.length} empty="">
                {openProjects.map((project) => (
                  <button
                    key={project.record.id}
                    type="button"
                    className="flex min-w-0 items-center gap-2 rounded-md border bg-background px-3 py-2 text-left hover:bg-accent/50"
                    onClick={() => void navigate({ to: "/work" })}
                  >
                    <span className="max-w-56 shrink-0 truncate text-sm font-medium">
                      {project.title}
                    </span>
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate text-xs",
                        project.needsYou ? "text-warning-foreground" : "text-muted-foreground",
                      )}
                    >
                      {project.record.status?.text ?? gt`No status line yet.`}
                    </span>
                    {project.record.status !== undefined ? (
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                        {formatRelativeTimeLabel(project.record.status.at, nowMs, messages)}
                      </span>
                    ) : null}
                  </button>
                ))}
              </Section>
            ) : null}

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

            {jobs.length > 0 ? (
              <Section title={gt`Scheduled jobs this week`} count={jobs.length} empty="">
                <JobsTable jobs={jobs} errors={errors} />
              </Section>
            ) : null}

            {home.gatesPath !== null ? (
              <section aria-label={gt`Gates`} className="flex flex-col gap-2">
                <h2 className="text-sm font-medium">
                  <T>Gates</T>
                </h2>
                <GatesPanel gates={sources.gates} gatesPath={home.gatesPath} />
              </section>
            ) : null}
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
              : item.reason === "judge"
                ? gt`Goal check: ${{ reason: card.judge?.reason ?? gt`needs you` }}`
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
    case "job-failing": {
      const { summary } = item;
      return (
        <Row
          source={gt`Scheduled`}
          title={jobLabel(summary.job, gt)}
          age={age}
          actions={
            <>
              <Button
                size="xs"
                variant="outline"
                onClick={() => void navigate({ to: "/settings/scheduled-tasks" })}
              >
                <T>Open scheduled tasks</T>
              </Button>
              {doneButton}
            </>
          }
        >
          <span className="text-xs text-destructive-foreground">
            {gt`${plural({ count: summary.failingStreak }, { one: "Failed once", other: part`Failed ${{ count: summary.failingStreak }} times in a row` })}`}
          </span>
          {summary.lastFailure?.error !== undefined ? (
            <span className="line-clamp-2 text-xs text-muted-foreground">
              {summary.lastFailure.error}
            </span>
          ) : null}
          {summary.retryAt !== null ? (
            <span className="text-xs text-muted-foreground">
              {gt`Runs again after the usage reset ${{ resetAt: formatUpcomingTimestamp(summary.retryAt, timestampFormat, nowMs, undefined, m) }}`}
            </span>
          ) : null}
        </Row>
      );
    }
    case "brain-proposals": {
      const count = item.proposals.length;
      return (
        <Row
          source={gt`Brain`}
          title={gt`${plural({ count }, { one: "1 Brain change waits for your review", other: part`${{ count }} Brain changes wait for your review` })}`}
          age={age}
          actions={
            <Button size="xs" variant="outline" onClick={() => void navigate({ to: "/brain" })}>
              <T>Review</T>
            </Button>
          }
        >
          <ul className="flex flex-col">
            {item.proposals.slice(0, TOP_DRAFTS).map((proposal) => (
              <li key={proposal.id}>
                <button
                  type="button"
                  onClick={() => void navigate({ to: "/brain", search: { proposal: proposal.id } })}
                  className="flex w-full min-w-0 items-center gap-2 rounded-sm px-1 py-0.5 text-left text-xs hover:bg-accent"
                >
                  <span className="min-w-0 flex-1 truncate">
                    <ChangeSummary change={proposal.change} />
                  </span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">
                    {formatRelativeTimeLabel(proposal.proposedAt, nowMs, m)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Row>
      );
    }
    case "rule-proposals": {
      const count = item.rules.length;
      return (
        <Row
          source={gt`Brain`}
          title={gt`${plural({ count }, { one: "1 style rule from your edits waits for your review", other: part`${{ count }} style rules from your edits wait for your review` })}`}
          age={age}
          actions={
            <Button
              size="xs"
              variant="outline"
              onClick={() => void navigate({ to: "/brain", search: { learning: true } })}
            >
              <T>Review</T>
            </Button>
          }
        >
          <ul className="flex flex-col">
            {item.rules.slice(0, TOP_DRAFTS).map((rule) => (
              <li key={rule.id} className="truncate px-1 py-0.5 text-xs">
                {rule.text}
              </li>
            ))}
          </ul>
        </Row>
      );
    }
    case "recall-drop": {
      const percent = (value: number) => `${Math.round(value * 100)}%`;
      return (
        <Row
          source={gt`Brain`}
          title={gt`Brain recall fell from ${{ from: percent(item.drop.from.recall) }} to ${{ to: percent(item.drop.to.recall) }} after the nightly tidy`}
          age={age}
          actions={
            <Button
              size="xs"
              variant="outline"
              onClick={() => void navigate({ to: "/brain", search: { learning: true } })}
            >
              <T>Open</T>
            </Button>
          }
        />
      );
    }
    case "today-proposals": {
      const count = item.proposals.length;
      return (
        <Row
          source={gt`Today`}
          title={gt`${plural({ count }, { one: "1 proposed To-do or Follow-up waits for you", other: part`${{ count }} proposed To-dos and Follow-ups wait for you` })}`}
          age={age}
          actions={
            <Button size="xs" variant="outline" onClick={() => void navigate({ to: "/today" })}>
              <T>Review</T>
            </Button>
          }
        >
          <ul className="flex flex-col">
            {item.proposals.slice(0, TOP_DRAFTS).map((proposal) => (
              <li key={proposal.id} className="flex min-w-0 items-center gap-2 px-1 py-0.5 text-xs">
                <span className="min-w-0 flex-1 truncate">{proposal.title}</span>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {formatRelativeTimeLabel(proposal.createdAt, nowMs, m)}
                </span>
              </li>
            ))}
          </ul>
        </Row>
      );
    }
    case "errand-replied": {
      const answerId = item.errand.answerReplyId;
      return (
        <Row
          source={gt`Ask`}
          title={gt`${{ name: item.errand.to.name }} answered your errand`}
          age={age}
          actions={
            <>
              {answerId === undefined ? null : (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => void navigate({ to: "/replies", search: { reply: answerId } })}
                >
                  <T>Read reply</T>
                </Button>
              )}
              <Button size="xs" variant="outline" onClick={() => void navigate({ to: "/ask" })}>
                <T>Open Ask</T>
              </Button>
            </>
          }
        >
          <p className="truncate px-1 text-xs text-muted-foreground">{item.errand.ask}</p>
        </Row>
      );
    }
    case "answers": {
      const count = item.answers.length;
      return (
        <Row
          source={gt`Ask`}
          title={gt`${plural({ count }, { one: "1 research answer waits for review", other: part`${{ count }} research answers wait for review` })}`}
          age={age}
          actions={
            <Button size="xs" variant="outline" onClick={() => void navigate({ to: "/ask" })}>
              <T>Review</T>
            </Button>
          }
        >
          <ul className="flex flex-col">
            {item.answers.slice(0, TOP_DRAFTS).map((answer) => (
              <li key={answer.id} className="flex min-w-0 items-center gap-2 px-1 py-0.5 text-xs">
                <span className="min-w-0 flex-1 truncate">{answer.question}</span>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {formatRelativeTimeLabel(answer.createdAt, nowMs, m)}
                </span>
              </li>
            ))}
          </ul>
        </Row>
      );
    }
    case "project-proposals": {
      const count = item.proposals.length;
      return (
        <Row
          source={gt`Projects`}
          title={gt`${plural({ count }, { one: "1 Project update waits for you", other: part`${{ count }} Project updates wait for you` })}`}
          age={age}
          actions={
            <Button size="xs" variant="outline" onClick={() => void navigate({ to: "/work" })}>
              <T>Review</T>
            </Button>
          }
        >
          <ul className="flex flex-col">
            {item.proposals.slice(0, TOP_DRAFTS).map(({ title, proposal }) => (
              <li
                key={`${title}:${proposal.key}`}
                className="flex min-w-0 items-center gap-2 px-1 py-0.5 text-xs"
              >
                <span className="shrink-0 text-muted-foreground">{title}</span>
                <span className="min-w-0 flex-1 truncate">{proposal.text}</span>
              </li>
            ))}
          </ul>
        </Row>
      );
    }
    case "project-late": {
      const { project } = item;
      const count = project.daysLate;
      return (
        <Row
          source={project.record.kind === "problem" ? gt`Problem` : gt`Project`}
          title={project.title}
          age={age}
          actions={
            <Button size="xs" variant="outline" onClick={() => void navigate({ to: "/work" })}>
              <T>Open</T>
            </Button>
          }
        >
          <p className="text-xs text-muted-foreground">
            {project.record.owner === undefined
              ? gt`${plural({ count }, { one: "1 business day late, with no owner", other: part`${{ count }} business days late, with no owner` })}`
              : gt`${plural({ count }, { one: part`1 business day late; ${{ owner: project.record.owner.name }} owns it`, other: part`${{ count }} business days late; ${{ owner: project.record.owner.name }} owns it` })}`}
          </p>
        </Row>
      );
    }
    case "watch-flags": {
      const { watch } = item;
      const count = watch.yours.length;
      return (
        <Row
          source={gt`Watch`}
          title={gt`${plural({ count }, { one: part`1 issue in ${{ label: watch.watch.label }} needs a look`, other: part`${{ count }} issues in ${{ label: watch.watch.label }} need a look` })}`}
          age={age}
          actions={
            <Button size="xs" variant="outline" onClick={() => void navigate({ to: "/work" })}>
              <T>Open</T>
            </Button>
          }
        >
          <ul className="flex flex-col">
            {watch.yours.slice(0, TOP_DRAFTS).map((flag) => (
              <li
                key={`${flag.issue}:${flag.flag}`}
                className="flex min-w-0 items-center gap-2 px-1 py-0.5 text-xs"
              >
                <span className="shrink-0 font-medium">{flag.issue}</span>
                <span className="min-w-0 flex-1 truncate">{flag.summary}</span>
              </li>
            ))}
          </ul>
        </Row>
      );
    }
    case "promotion":
      return <PromotionRow kind={item.suggestion.kind} streak={item.suggestion.streak} age={age} />;
    case "judge-unavailable":
      return (
        <Row
          source={gt`Board`}
          title={gt`Goal judge unavailable`}
          age={age}
          actions={
            <>
              <Button size="xs" variant="outline" onClick={() => void navigate({ to: "/board" })}>
                <T>Open Board</T>
              </Button>
              {doneButton}
            </>
          }
        >
          <span className="text-xs text-warning-foreground">
            <T>The judge couldn't run, so finished steps moved on unchecked.</T>
          </span>
          <span className="line-clamp-2 text-xs text-muted-foreground">{item.reason}</span>
        </Row>
      );
    case "web-check":
      return (
        <Row
          source={gt`Agents`}
          title={gt`Web check not working: browsing is blocked until fixed`}
          age={age}
          actions={doneButton}
        >
          <span className="text-xs text-muted-foreground">
            <T>
              Agents can't search the web or browse until the check works. Restart LazOS after
              fixing it.
            </T>
          </span>
          <span className="line-clamp-2 text-xs text-muted-foreground">{item.reason}</span>
        </Row>
      );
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

function jobLabel(job: string, gt: ReturnType<typeof useGT>) {
  switch (job) {
    case "gmail-inbox":
      return gt`Gmail inbox`;
    case "slack-inbox":
      return gt`Slack inbox`;
    case "github-prs":
      return gt`GitHub PRs`;
    case "meeting-prep":
      return gt`Meeting prep`;
    case "look-around":
      return gt`Look-around`;
    case "one-on-one-prep":
      return gt`1:1 prep`;
    case "vendor-follow-ups":
      return gt`Vendor follow-ups`;
    case "tns-digest":
      return gt`Weekly T&S digest`;
    case "pm-weekly":
      return gt`PM weekly`;
    case "sprint-watch":
      return gt`Sprint watch`;
    case "projects-review":
      return gt`Projects review`;
    case "brain-review":
      return gt`Brain review`;
    case "chief":
      return gt`Chief of staff`;
    default:
      return job;
  }
}

const formatTokens = (count: number) =>
  new Intl.NumberFormat(undefined, { notation: "compact" }).format(count);

/** Per LazOS job over the last week: runs, skips, missed slots and tokens, then the top errors. */
function JobsTable({
  jobs,
  errors,
}: {
  jobs: ReadonlyArray<JobSummary>;
  errors: ReturnType<typeof failureGroups>;
}) {
  const gt = useGT();
  return (
    <div className="flex flex-col gap-2">
      <table className="w-full text-xs">
        <thead className="text-muted-foreground">
          <tr className="text-left">
            <th className="py-1 font-normal">
              <T>Job</T>
            </th>
            <th className="py-1 text-right font-normal">
              <T>Runs</T>
            </th>
            <th className="py-1 text-right font-normal">
              <T>Failed</T>
            </th>
            <th className="py-1 text-right font-normal">
              <T>Skipped</T>
            </th>
            <th className="py-1 text-right font-normal">
              <T>Missed</T>
            </th>
            <th className="py-1 text-right font-normal">
              <T>Tokens in / out</T>
            </th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {jobs.map((job) => (
            <tr key={job.job} className="border-t">
              <td className="py-1">{jobLabel(job.job, gt)}</td>
              <td className="py-1 text-right">{job.runs}</td>
              <td
                className={
                  job.failed > 0 ? "py-1 text-right text-destructive-foreground" : "py-1 text-right"
                }
              >
                {job.failed}
              </td>
              <td className="py-1 text-right">{job.skipped}</td>
              <td className="py-1 text-right">{job.missed}</td>
              <td className="py-1 text-right">
                {job.runsWithUsage === 0
                  ? "–"
                  : `${formatTokens(job.inputTokens)} / ${formatTokens(job.outputTokens)}`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {errors.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">
            <T>Errors this week</T>
          </span>
          {errors.map((group) => (
            <div key={group.signature} className="flex min-w-0 gap-2 text-xs">
              <span className="shrink-0 tabular-nums text-muted-foreground">×{group.count}</span>
              <span className="min-w-0 flex-1 line-clamp-2">
                {group.latest.error ?? group.signature}
              </span>
              <span className="shrink-0 text-muted-foreground">
                {group.jobs.map((job) => jobLabel(job, gt)).join(", ")}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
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
      className="flex min-w-0 flex-col gap-0.5 rounded-md border bg-background px-3 py-2 text-left hover:border-ring"
    >
      <span className="flex min-w-0 items-center gap-2">
        <Badge size="sm" variant="outline">
          {source}
        </Badge>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{item.title}</span>
        <span className="shrink-0 text-xs text-info-foreground">{status}</span>
        <span className="w-10 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
          {formatElapsedDurationLabel(item.startedAt, nowMs, m)}
        </span>
      </span>
      <LaunchReason launch={item.launch} nowMs={nowMs} />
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
      className="flex min-w-0 flex-col gap-0.5 rounded-md px-3 py-1.5 text-left hover:bg-accent"
    >
      <span className="flex min-w-0 items-center gap-2">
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
      </span>
      {item.kind === "card-done" ? null : <LaunchReason launch={item.launch} nowMs={nowMs} />}
    </button>
  );
}

/** Why LazOS started a thread: which approval, schedule or retry, and who approved it when. */
function LaunchReason({ launch, nowMs }: { launch: LaunchEntry | null; nowMs: number }) {
  const gt = useGT();
  const m = useMessages();
  if (launch === null) return null;
  const when =
    launch.approvedAt === undefined ? null : formatRelativeTimeLabel(launch.approvedAt, nowMs, m);
  let reason: string;
  switch (launch.cause) {
    case "reply-send":
      reason =
        when === null
          ? gt`Sends a reply you approved`
          : gt`Sends the reply you approved ${{ when }}`;
      break;
    case "slack-draft":
      reason =
        when === null
          ? gt`Saves a Slack draft you approved`
          : gt`Saves the Slack draft you approved ${{ when }}`;
      break;
    case "polish":
      reason = when === null ? gt`You asked for a polish` : gt`You asked for a polish ${{ when }}`;
      break;
    case "scheduled":
      reason = gt`Started by its schedule, which you turned on`;
      break;
    case "catch-up":
      reason = gt`Catch-up for runs missed while the Mac slept or LazOS was off`;
      break;
    case "retry":
      reason = gt`Retry after the usage limit reset`;
      break;
    case "board-judge":
      reason = gt`Checks whether a Board step reached its goal`;
      break;
  }
  const gate =
    launch.gate === undefined
      ? null
      : gt`Gate: ${{ gate: gateKindLabel(launch.gate, gt) }} (${{ level: gateLevelLabel(launch.level ?? "", gt) }})`;
  return (
    <span className="truncate text-xs text-muted-foreground">
      {gate === null ? reason : `${reason} · ${gate}`}
    </span>
  );
}

/** A gate kind the person keeps approving unchanged: let it run, or keep asking. */
function PromotionRow({ kind, streak, age }: { kind: LazosGateKind; streak: number; age: string }) {
  const gt = useGT();
  const control = useLazosControl();
  const [busy, setBusy] = useState(false);
  const act = async (input: LazosControlInput) => {
    setBusy(true);
    const outcome = await control.run(input, [control.gatesPath]);
    setBusy(false);
    if (!outcome.ok)
      toastManager.add({
        type: "error",
        title: gt`Couldn't change that gate.`,
        description: outcome.error,
      });
  };
  return (
    <Row
      source={gt`Gates`}
      title={gateKindLabel(kind, gt)}
      age={age}
      actions={
        <>
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !control.available}
            onClick={() => void act({ action: "setGate", kind, level: "run" })}
          >
            <T>Let it run without asking</T>
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={busy || !control.available}
            onClick={() => void act({ action: "dismissPromotion", kind })}
          >
            <T>Keep asking</T>
          </Button>
        </>
      }
    >
      <span className="text-xs text-muted-foreground">
        {gt`You approved this ${{ streak }} times in a row without changes.`}
      </span>
    </Row>
  );
}
