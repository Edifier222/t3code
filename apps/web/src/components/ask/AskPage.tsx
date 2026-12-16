import { useAtomValue } from "@effect/atom-react";
import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  type Answer,
  type AnswerConfidence,
  type AnswerSourceKind,
  type AskFile,
  type AskResolution,
  type Errand,
  type ErrandStatus,
  errandStatus,
  searchAnswers,
} from "@t3tools/shared/lazosAsk";
import type { RepliesFile, Reply } from "@t3tools/shared/replies";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { MessageCircleQuestionIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { isElectron } from "~/env";
import { useNowMinute } from "~/hooks/useNowMinute";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { lazosAsk } from "~/state/lazosAsk";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { useHomeSources } from "../home/useHome";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ErrandRecipient } from "./ErrandRecipient";
import { useOpenAsk } from "./useOpenAsk";

const NOT_PERMITTED = Atom.make(false).pipe(Atom.withLabel("web-ask-resolve:none"));
/** Closed errands and dismissed answers stay restorable here for a week. */
const CLOSED_WINDOW_MS = 7 * 24 * 60 * 60_000;
const CLOSED: ReadonlyArray<ErrandStatus> = ["done", "cancelled"];

/**
 * Ask: the errands given in the pinned Ask thread and the research answers it brought back.
 * The thread itself is where the person asks; this page is where they close and review.
 */
export function AskPage() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId);
  const connectedId =
    environmentId !== null &&
    availableScratchWorkspaceRoot(environment?.connection.phase, environment?.serverConfig) !== null
      ? environmentId
      : null;
  const query = useEnvironmentQuery(
    connectedId === null ? null : lazosAsk.get({ environmentId: connectedId, input: {} }),
  );
  const { sources } = useHomeSources({ withTasks: false });
  const resolveCommand = useAtomCommand(lazosAsk.resolve, { reportFailure: false });
  const canResolve = useAtomValue(
    environmentId === null ? NOT_PERMITTED : lazosAsk.resolve.permissionAtom(environmentId),
  );
  const { open, opening } = useOpenAsk();
  const [busy, setBusy] = useState(false);
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);

  const resolve = async (resolution: AskResolution) => {
    if (connectedId === null) return;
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
      return;
    }
    query.refresh();
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("ask", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <MessageCircleQuestionIcon className="size-4 text-muted-foreground" />
            <h1 className="truncate text-sm font-medium">
              <T>Ask</T>
            </h1>
          </div>
          {connectedId === null ? null : (
            <div className="flex items-center gap-1.5">
              <Button size="xs" variant="ghost" disabled={opening} onClick={() => void open(true)}>
                <PlusIcon />
                <T>New Ask thread</T>
              </Button>
              <Button size="xs" disabled={opening} onClick={() => void open()}>
                <T>Open Ask</T>
              </Button>
            </div>
          )}
        </WorkspacePageHeader>
        {connectedId === null ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                <T>Ask lives on your Mac</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Connect to the primary environment to see your errands and answers.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-6">
              <p className="text-sm text-muted-foreground">
                <T>
                  Ask LazOS anything, or give it an errand, in the pinned Ask thread. A message to
                  someone waits in Replies until you approve it, and LazOS tells you in the thread
                  when they answer.
                </T>
              </p>
              {query.error !== null ? (
                <p role="alert" className="text-xs text-warning-foreground">
                  {gt`Couldn't read Ask: ${{ error: query.error }}`}
                </p>
              ) : null}
              {query.data === null ? null : (
                <>
                  <Errands
                    file={query.data}
                    replies={sources.replies}
                    nowMs={nowMs}
                    disabled={!canResolve || busy}
                    onResolve={resolve}
                  />
                  <Answers
                    file={query.data}
                    nowMs={nowMs}
                    disabled={!canResolve || busy}
                    onResolve={resolve}
                  />
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </SidebarInset>
  );
}

function Errands({
  file,
  replies,
  nowMs,
  disabled,
  onResolve,
}: {
  file: AskFile;
  replies: RepliesFile | null;
  nowMs: number;
  disabled: boolean;
  onResolve: (resolution: AskResolution) => Promise<void>;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const rows = Object.values(file.errands)
    .map((errand) => ({ errand, status: errandStatus(errand, replies?.replies[errand.replyId]) }))
    .sort((a, b) => Date.parse(b.errand.updatedAt) - Date.parse(a.errand.updatedAt));
  const active = rows.filter((row) => !CLOSED.includes(row.status));
  const closed = rows.filter(
    (row) =>
      CLOSED.includes(row.status) && nowMs - Date.parse(row.errand.updatedAt) < CLOSED_WINDOW_MS,
  );
  const openReply = (id: string) => void navigate({ to: "/replies", search: { reply: id } });
  const row = (errand: Errand, status: ErrandStatus, actions: ReactNode) => (
    <ErrandRow
      key={errand.id}
      errand={errand}
      reply={replies?.replies[errand.replyId]}
      status={status}
      actions={actions}
    />
  );
  return (
    <Section title={gt`Errands`} count={active.length}>
      {active.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>No errands. Give one in the Ask thread, like "Slack Alleah and ask for the list".</T>
        </p>
      ) : null}
      {active.map(({ errand, status }) =>
        row(
          errand,
          status,
          <>
            {status === "replied" && errand.answerReplyId !== undefined ? (
              <Button size="xs" onClick={() => openReply(errand.answerReplyId!)}>
                <T>Read reply</T>
              </Button>
            ) : null}
            {status === "draft" || status === "failed" ? (
              <Button size="xs" onClick={() => openReply(errand.replyId)}>
                <T>Review draft</T>
              </Button>
            ) : null}
            <Button
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={() => void onResolve({ action: "errand-done", id: errand.id })}
            >
              <T>Done</T>
            </Button>
            {/* Once the message is out, cancelling is too late: Done closes the errand. */}
            {status === "draft" || status === "failed" || status === "sending" ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled}
                onClick={() => void onResolve({ action: "errand-cancel", id: errand.id })}
              >
                <T>Cancel</T>
              </Button>
            ) : null}
          </>,
        ),
      )}
      {closed.map(({ errand, status }) =>
        row(
          errand,
          status,
          <Button
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={() => void onResolve({ action: "errand-reopen", id: errand.id })}
          >
            <T>Reopen</T>
          </Button>,
        ),
      )}
    </Section>
  );
}

function ErrandRow({
  errand,
  reply,
  status,
  actions,
}: {
  errand: Errand;
  reply: Reply | undefined;
  status: ErrandStatus;
  actions: ReactNode;
}) {
  const gt = useGT();
  const labels: Record<ErrandStatus, string> = {
    draft: gt`Draft waiting`,
    sending: gt`Sending`,
    failed: gt`Send failed`,
    sent: gt`Sent`,
    waiting: gt`Waiting for an answer`,
    replied: gt`Answered`,
    done: gt`Done`,
    cancelled: gt`Cancelled`,
  };
  const variant =
    status === "replied"
      ? "success"
      : status === "failed"
        ? "error"
        : status === "draft"
          ? "warning"
          : "outline";
  const channel = errand.channel === "slack" ? gt`Slack` : gt`Email`;
  return (
    <div className="flex flex-col gap-1.5 rounded-md border bg-background px-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <Badge size="sm" variant={variant}>
          {labels[status]}
        </Badge>
        <span
          className={
            CLOSED.includes(status)
              ? "min-w-0 flex-1 truncate text-sm text-muted-foreground line-through"
              : "min-w-0 flex-1 truncate text-sm font-medium"
          }
        >
          {errand.ask}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          {reply === undefined ? (
            <span className="truncate text-xs text-muted-foreground">
              {gt`To ${{ name: errand.to.name }} on ${{ channel }}`}
            </span>
          ) : (
            <ErrandRecipient reply={reply} />
          )}
        </div>
        <div className="flex items-center gap-1.5">{actions}</div>
      </div>
    </div>
  );
}

function Answers({
  file,
  nowMs,
  disabled,
  onResolve,
}: {
  file: AskFile;
  nowMs: number;
  disabled: boolean;
  onResolve: (resolution: AskResolution) => Promise<void>;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const all = Object.values(file.answers);
  const listed =
    query.trim() === ""
      ? all
          .filter((answer) => answer.status !== "dismissed")
          .sort(
            (a, b) =>
              Number(a.status !== "draft") - Number(b.status !== "draft") ||
              Date.parse(b.createdAt) - Date.parse(a.createdAt),
          )
      : searchAnswers(file, query, 20);
  const dismissed = all.filter(
    (answer) =>
      answer.status === "dismissed" && nowMs - Date.parse(answer.updatedAt) < CLOSED_WINDOW_MS,
  );
  const drafts = all.filter((answer) => answer.status === "draft").length;
  return (
    <Section title={gt`Answers`} count={drafts}>
      <Input
        type="search"
        size="sm"
        value={query}
        placeholder={gt`Search past answers`}
        aria-label={gt`Search past answers`}
        onChange={(event) => setQuery(event.target.value)}
      />
      {listed.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {query.trim() === "" ? (
            <T>No answers yet. Ask a question in the Ask thread.</T>
          ) : (
            <T>No past answer matches.</T>
          )}
        </p>
      ) : null}
      {[...listed, ...(query.trim() === "" ? dismissed : [])].map((answer) => (
        <AnswerCard
          key={answer.id}
          answer={answer}
          actions={
            answer.status === "dismissed" ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled}
                onClick={() => void onResolve({ action: "answer-restore", id: answer.id })}
              >
                <T>Restore</T>
              </Button>
            ) : (
              <>
                {answer.status === "draft" ? (
                  <Button
                    size="xs"
                    disabled={disabled}
                    onClick={() => void onResolve({ action: "answer-keep", id: answer.id })}
                  >
                    <T>Keep</T>
                  </Button>
                ) : null}
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => void onResolve({ action: "answer-dismiss", id: answer.id })}
                >
                  <T>Dismiss</T>
                </Button>
              </>
            )
          }
        />
      ))}
    </Section>
  );
}

function AnswerCard({ answer, actions }: { answer: Answer; actions: ReactNode }) {
  const gt = useGT();
  const confidence: Record<AnswerConfidence, string> = {
    high: gt`High confidence`,
    medium: gt`Medium confidence`,
    low: gt`Low confidence`,
  };
  const kinds: Record<AnswerSourceKind, string> = {
    code: gt`Code`,
    redshift: gt`Redshift`,
    jira: gt`Jira`,
    wiki: gt`Wiki`,
    sop: gt`SOP`,
    answer: gt`Past answer`,
  };
  const variant =
    answer.confidence === "high" ? "success" : answer.confidence === "medium" ? "info" : "warning";
  return (
    <div className="flex flex-col gap-2 rounded-md border bg-background px-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        {answer.status === "draft" ? (
          <Badge size="sm" variant="outline">
            <T>Draft</T>
          </Badge>
        ) : null}
        <span
          className={
            answer.status === "dismissed"
              ? "min-w-0 flex-1 truncate text-sm text-muted-foreground line-through"
              : "min-w-0 flex-1 truncate text-sm font-medium"
          }
        >
          {answer.question}
        </span>
        <Badge size="sm" variant={variant}>
          {confidence[answer.confidence]}
        </Badge>
      </div>
      <p className="line-clamp-6 text-sm whitespace-pre-wrap text-muted-foreground">
        {answer.answer}
      </p>
      {answer.sources.length > 0 ? (
        <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
          {answer.sources.map((source) => (
            <li key={`${source.kind}:${source.ref}`} className="truncate">
              <span className="font-medium text-foreground">{kinds[source.kind]}</span>{" "}
              {source.title ?? source.ref}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-center justify-end gap-1.5">{actions}</div>
    </div>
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
