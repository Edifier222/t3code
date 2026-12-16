import { useAtomValue } from "@effect/atom-react";
import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, SignalSource } from "@t3tools/contracts";
import {
  flagKey,
  type ProblemStep,
  problemStep,
  type ProjectKind,
  type ProjectProposal,
  type ProjectResolution,
  type ProjectView,
  type WatchFlag,
  type WatchView,
} from "@t3tools/shared/lazosProjects";
import { Atom } from "effect/reactivity";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { BriefcaseIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { isElectron } from "~/env";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { lazosProjects } from "~/state/lazosProjects";
import { lazosToday } from "~/state/lazosToday";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

const NOT_PERMITTED = Atom.make(false).pipe(Atom.withLabel("web-projects-resolve:none"));
/** A status line or sprint read older than this is shown as stale. */
const STALE_MS = 24 * 60 * 60_000;
const NO_HAT = "__no-hat";
const CONFIRM_SOURCES: ReadonlyArray<SignalSource> = ["jira", "slack", "gmail", "github"];

type Resolve = (resolution: ProjectResolution) => Promise<boolean>;

/**
 * Projects, Problems and sprint Watches. Agents only propose; the person accepts status lines,
 * walks each Problem from evidence to a confirmed fix, and closes, drops or reopens.
 */
export function ProjectsPage() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId);
  const connectedId =
    environmentId !== null &&
    availableScratchWorkspaceRoot(environment?.connection.phase, environment?.serverConfig) !== null
      ? environmentId
      : null;
  const query = useEnvironmentQuery(
    connectedId === null ? null : lazosProjects.get({ environmentId: connectedId, input: {} }),
  );
  const todayQuery = useEnvironmentQuery(
    connectedId === null ? null : lazosToday.get({ environmentId: connectedId, input: {} }),
  );
  const resolveCommand = useAtomCommand(lazosProjects.resolve, { reportFailure: false });
  const canResolve = useAtomValue(
    environmentId === null ? NOT_PERMITTED : lazosProjects.resolve.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState(false);
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);

  const resolve: Resolve = async (resolution) => {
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

  const view = query.data;
  const hats = todayQuery.data?.hats ?? [];
  const disabled = !canResolve || busy;
  const open = view?.projects.filter((project) => project.record.state === "open") ?? [];
  const closed = view?.projects.filter((project) => project.record.state !== "open") ?? [];

  return (
    <SidebarInset
      {...workspaceAreaProps("work", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <BriefcaseIcon className="size-4 text-muted-foreground" />
            <h1 className="truncate text-sm font-medium">
              <T>Projects</T>
            </h1>
          </div>
        </WorkspacePageHeader>
        {connectedId === null ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                <T>Projects live on your Mac</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Connect to the primary environment to see your Projects.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-6">
              {query.error !== null ? (
                <p role="alert" className="text-xs text-warning-foreground">
                  {gt`Couldn't read Projects: ${{ error: query.error }}`}
                </p>
              ) : null}
              <AddProject disabled={disabled} onResolve={resolve} />
              {view === null ? null : (
                <>
                  <Section title={gt`Open`} count={open.length}>
                    {open.length === 0 ? (
                      <p className="text-sm text-muted-foreground">
                        <T>No open Projects. Add one above, or approve one the Brain proposes.</T>
                      </p>
                    ) : null}
                    {open.map((project) => (
                      <ProjectCard
                        key={project.record.id}
                        project={project}
                        hats={hats}
                        nowMs={nowMs}
                        environmentId={connectedId}
                        disabled={disabled}
                        onResolve={resolve}
                      />
                    ))}
                  </Section>
                  <WatchesSection
                    watches={view.watches}
                    nowMs={nowMs}
                    disabled={disabled}
                    onResolve={resolve}
                  />
                  {closed.length > 0 ? (
                    <Section title={gt`Closed and dropped`} count={closed.length}>
                      {closed.map((project) => (
                        <div
                          key={project.record.id}
                          className="flex min-w-0 items-center gap-2 rounded-md border bg-background px-3 py-2"
                        >
                          <KindBadge kind={project.record.kind} />
                          <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
                            {project.title}
                          </span>
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {project.record.state === "closed" ? gt`Closed` : gt`Dropped`}
                          </span>
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={disabled}
                            onClick={() =>
                              void resolve({ action: "reopen", id: project.record.id })
                            }
                          >
                            <T>Reopen</T>
                          </Button>
                        </div>
                      ))}
                    </Section>
                  ) : null}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </SidebarInset>
  );
}

function Section({
  title,
  count,
  children,
  actions,
}: {
  title: string;
  count: number;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-medium">{title}</h2>
        <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
        <div className="flex-1" />
        {actions}
      </div>
      <div className="flex flex-col gap-1.5">{children}</div>
    </section>
  );
}

function KindBadge({ kind }: { kind: ProjectKind }) {
  const gt = useGT();
  return (
    <Badge size="sm" variant={kind === "problem" ? "warning" : "outline"}>
      {kind === "problem" ? gt`Problem` : gt`Project`}
    </Badge>
  );
}

function KindToggle({
  kind,
  onChange,
  disabled,
}: {
  kind: ProjectKind;
  onChange: (kind: ProjectKind) => void;
  disabled?: boolean;
}) {
  const gt = useGT();
  return (
    <ToggleGroup
      aria-label={gt`Kind`}
      value={[kind]}
      disabled={disabled}
      onValueChange={(value) => {
        if (value[0] === "project" || value[0] === "problem") onChange(value[0]);
      }}
      size="sm"
      variant="outline"
    >
      <Toggle value="project">{gt`Project`}</Toggle>
      <Toggle value="problem">{gt`Problem`}</Toggle>
    </ToggleGroup>
  );
}

function AddProject({ disabled, onResolve }: { disabled: boolean; onResolve: Resolve }) {
  const gt = useGT();
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<ProjectKind>("project");
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (title.trim() === "") return;
        void onResolve({ action: "add", title, kind }).then((saved) => {
          if (saved) setTitle("");
        });
      }}
    >
      <div className="min-w-48 flex-1">
        <Input
          size="sm"
          value={title}
          placeholder={kind === "problem" ? gt`Add a Problem…` : gt`Add a Project…`}
          aria-label={gt`Title`}
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      <KindToggle kind={kind} onChange={setKind} />
      <Button size="sm" type="submit" disabled={disabled || title.trim() === ""}>
        <T>Add</T>
      </Button>
    </form>
  );
}

function stepLabel(step: ProblemStep, gt: ReturnType<typeof useGT>) {
  switch (step) {
    case "evidence":
      return gt`Needs evidence`;
    case "options":
      return gt`Weigh 2–3 options and choose one`;
    case "owner":
      return gt`Needs an owner and a date`;
    case "fixing":
      return gt`Being fixed; closes when the source confirms`;
    case "confirmed":
      return gt`The source confirmed the fix`;
  }
}

function flagLabel(flag: WatchFlag, gt: ReturnType<typeof useGT>) {
  switch (flag.flag) {
    case "late":
      return gt({ context: "a Jira issue past its date" })`Late`;
    case "blocked":
      return gt({ context: "a Jira issue that can't move" })`Blocked`;
    case "stale":
      return gt({ context: "a Jira issue with no recent update" })`Stale`;
    case "unassigned":
      return gt({ context: "a Jira issue with no assignee" })`Unassigned`;
  }
}

function proposalKindLabel(proposal: ProjectProposal, gt: ReturnType<typeof useGT>) {
  switch (proposal.kind) {
    case "status":
      return gt`Status`;
    case "evidence":
      return gt`Evidence`;
    case "option":
      return gt`Option`;
    case "fixed":
      return gt`Fix confirmed`;
  }
}

function ProjectCard({
  project,
  hats,
  nowMs,
  environmentId,
  disabled,
  onResolve,
}: {
  project: ProjectView;
  hats: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  nowMs: number;
  environmentId: EnvironmentId;
  disabled: boolean;
  onResolve: Resolve;
}) {
  const gt = useGT();
  const m = useMessages();
  const { record } = project;
  const id = record.id;
  const [expanded, setExpanded] = useState(false);
  const [status, setStatus] = useState("");
  const pending = record.proposals.filter((proposal) => proposal.state === "proposed");
  const dismissed = record.proposals.filter((proposal) => proposal.state === "dismissed");
  const statusStale =
    record.status !== undefined && nowMs - Date.parse(record.status.at) > STALE_MS;
  const isProblem = record.kind === "problem";
  const canClose = !isProblem || record.fixed !== undefined;

  return (
    <div className="flex flex-col gap-2 rounded-md border bg-background px-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <KindBadge kind={record.kind} />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{project.title}</span>
        {project.ownerSide === "team" && !project.needsYou ? (
          <Badge size="sm" variant="secondary">
            {gt`Team has it`}
          </Badge>
        ) : null}
        {project.daysLate > 0 ? (
          <Badge size="sm" variant={project.needsYou ? "error" : "outline"}>
            {gt`${plural({ count: project.daysLate }, { one: "1 business day late", other: part`${{ count: project.daysLate }} business days late` })}`}
          </Badge>
        ) : null}
        <Button size="xs" variant="ghost" onClick={() => setExpanded(!expanded)}>
          {expanded ? <T>Less</T> : <T>More</T>}
        </Button>
      </div>
      <p
        className={cn("text-xs", statusStale ? "text-warning-foreground" : "text-muted-foreground")}
      >
        {record.status === undefined
          ? gt`No status line yet.`
          : gt`${{ status: record.status.text }} · ${{ age: formatRelativeTimeLabel(record.status.at, nowMs, m) }}`}
      </p>
      {isProblem ? (
        <p className="text-xs text-muted-foreground">{stepLabel(problemStep(record), gt)}</p>
      ) : null}

      {pending.map((proposal) => (
        <div key={proposal.key} className="flex flex-col gap-1 rounded-md bg-muted/40 px-2 py-1.5">
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <Badge size="sm" variant="info">
              {proposalKindLabel(proposal, gt)}
            </Badge>
            <span className="min-w-0 flex-1">{proposal.text}</span>
          </div>
          <p className="text-xs text-muted-foreground">
            {proposal.source === undefined
              ? proposal.why
              : gt`${{ why: proposal.why }} (${{ source: proposal.source.source }} ${{ ref: proposal.source.ref }})`}
          </p>
          <div className="flex gap-1">
            <Button
              size="xs"
              disabled={disabled}
              onClick={() => void onResolve({ action: "accept", id, key: proposal.key })}
            >
              <T>Accept</T>
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={disabled}
              onClick={() => void onResolve({ action: "dismiss", id, key: proposal.key })}
            >
              <T>Dismiss</T>
            </Button>
          </div>
        </div>
      ))}

      {expanded ? (
        <div className="flex flex-col gap-3 border-t pt-2">
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void onResolve({ action: "status", id, text: status }).then((saved) => {
                if (saved) setStatus("");
              });
            }}
          >
            <div className="flex-1">
              <Input
                size="sm"
                value={status}
                placeholder={gt`Write the status line…`}
                aria-label={gt`Status line`}
                onChange={(event) => setStatus(event.target.value)}
              />
            </div>
            <Button size="sm" type="submit" disabled={disabled || status.trim() === ""}>
              <T>Set status</T>
            </Button>
          </form>
          <div className="flex flex-wrap items-center gap-2">
            <KindToggle
              kind={record.kind}
              disabled={disabled}
              onChange={(kind) => void onResolve({ action: "kind", id, kind })}
            />
            <ToggleGroup
              aria-label={gt`Hat`}
              value={[record.hat ?? NO_HAT]}
              disabled={disabled}
              onValueChange={(value) => {
                if (value[0] !== undefined)
                  void onResolve({ action: "hat", id, hat: value[0] === NO_HAT ? "" : value[0] });
              }}
              size="sm"
              variant="outline"
            >
              <Toggle value={NO_HAT}>{gt`No hat`}</Toggle>
              {hats.map((hat) => (
                <Toggle key={hat.id} value={hat.id}>
                  {hat.label}
                </Toggle>
              ))}
            </ToggleGroup>
          </div>
          {isProblem ? (
            <ProblemFlow project={project} disabled={disabled} onResolve={onResolve} />
          ) : null}
          {dismissed.length > 0 ? (
            <div className="flex flex-col gap-1">
              <h3 className="text-xs font-medium">
                <T>Dismissed proposals</T>
              </h3>
              {dismissed.map((proposal) => (
                <div key={proposal.key} className="flex min-w-0 items-center gap-2 text-xs">
                  <span className="min-w-0 flex-1 truncate text-muted-foreground line-through">
                    {proposal.text}
                  </span>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={disabled}
                    onClick={() => void onResolve({ action: "restore", id, key: proposal.key })}
                  >
                    <T>Restore</T>
                  </Button>
                </div>
              ))}
            </div>
          ) : null}
          <Trail environmentId={environmentId} id={id} nowMs={nowMs} />
          <div className="flex gap-1">
            <Button
              size="xs"
              variant="outline"
              disabled={disabled || !canClose}
              title={
                canClose ? undefined : gt`A Problem closes only once its source confirms the fix.`
              }
              onClick={() => void onResolve({ action: "close", id })}
            >
              <T>Close</T>
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={disabled}
              onClick={() => void onResolve({ action: "drop", id })}
            >
              <T>Drop</T>
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ProblemFlow({
  project,
  disabled,
  onResolve,
}: {
  project: ProjectView;
  disabled: boolean;
  onResolve: Resolve;
}) {
  const gt = useGT();
  const { record } = project;
  const id = record.id;
  const [evidence, setEvidence] = useState("");
  const [option, setOption] = useState("");
  const [ownerName, setOwnerName] = useState(record.owner?.name ?? "");
  const [ownerAddress, setOwnerAddress] = useState(record.owner?.address ?? "");
  const [due, setDue] = useState(record.due ?? "");
  const [fixText, setFixText] = useState("");
  const [fixRef, setFixRef] = useState("");
  const [fixSource, setFixSource] = useState<SignalSource>("jira");

  const addNote = (list: "evidence" | "option", text: string, clear: () => void) =>
    void onResolve({ action: "note", id, list, text }).then((saved) => {
      if (saved) clear();
    });
  const remove = (noteId: string) => (
    <Button
      size="xs"
      variant="ghost"
      disabled={disabled}
      onClick={() => void onResolve({ action: "remove-note", id, noteId })}
    >
      <T>Remove</T>
    </Button>
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="text-xs font-medium">
          <T>Evidence</T>
        </h3>
        {record.evidence.map((note) => (
          <div key={note.id} className="flex min-w-0 items-center gap-2 text-sm">
            <span className="min-w-0 flex-1">{note.text}</span>
            {remove(note.id)}
          </div>
        ))}
        <NoteInput
          value={evidence}
          placeholder={gt`Add evidence…`}
          disabled={disabled}
          onChange={setEvidence}
          onSubmit={() => addNote("evidence", evidence, () => setEvidence(""))}
        />
      </div>
      <div className="flex flex-col gap-1">
        <h3 className="text-xs font-medium">
          <T>Options</T>
        </h3>
        {record.options.map((note) => (
          <div key={note.id} className="flex min-w-0 items-center gap-2 text-sm">
            <span className={cn("min-w-0 flex-1", record.chosen === note.id && "font-medium")}>
              {note.text}
            </span>
            <Button
              size="xs"
              variant={record.chosen === note.id ? "default" : "outline"}
              disabled={disabled}
              onClick={() =>
                void onResolve({
                  action: "choose",
                  id,
                  optionId: record.chosen === note.id ? "" : note.id,
                })
              }
            >
              {record.chosen === note.id ? <T>Chosen</T> : <T>Choose</T>}
            </Button>
            {remove(note.id)}
          </div>
        ))}
        {record.options.length < 3 ? (
          <NoteInput
            value={option}
            placeholder={gt`Add an option…`}
            disabled={disabled}
            onChange={setOption}
            onSubmit={() => addNote("option", option, () => setOption(""))}
          />
        ) : null}
      </div>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void onResolve({
            action: "owner",
            id,
            owner: { name: ownerName, address: ownerAddress },
            due,
          });
        }}
      >
        <div className="min-w-32 flex-1">
          <Input
            size="sm"
            value={ownerName}
            placeholder={gt`Owner`}
            aria-label={gt`Owner`}
            onChange={(event) => setOwnerName(event.target.value)}
          />
        </div>
        <div className="min-w-40 flex-1">
          <Input
            size="sm"
            value={ownerAddress}
            placeholder={gt`Owner's email`}
            aria-label={gt`Owner's email`}
            onChange={(event) => setOwnerAddress(event.target.value)}
          />
        </div>
        <Input
          size="sm"
          type="date"
          className="w-40"
          value={due}
          aria-label={gt`Due`}
          onChange={(event) => setDue(event.target.value)}
        />
        <Button size="sm" type="submit" variant="outline" disabled={disabled}>
          <T>Save owner and date</T>
        </Button>
      </form>
      {record.fixed !== undefined ? (
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <Badge size="sm" variant="success">
            {gt`Fix confirmed`}
          </Badge>
          <span className="min-w-0 flex-1">
            {record.fixed.source === undefined
              ? record.fixed.text
              : gt`${{ text: record.fixed.text }} (${{ source: record.fixed.source.source }} ${{ ref: record.fixed.source.ref }})`}
          </span>
          <Button
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={() => void onResolve({ action: "unconfirm", id })}
          >
            <T>Take back</T>
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void onResolve({
              action: "confirm",
              id,
              text: fixText,
              source: { source: fixSource, ref: fixRef },
            });
          }}
        >
          <ToggleGroup
            aria-label={gt`Source`}
            value={[fixSource]}
            onValueChange={(value) => {
              const next = CONFIRM_SOURCES.find((source) => source === value[0]);
              if (next !== undefined) setFixSource(next);
            }}
            size="sm"
            variant="outline"
          >
            {CONFIRM_SOURCES.map((source) => (
              <Toggle key={source} value={source}>
                {source}
              </Toggle>
            ))}
          </ToggleGroup>
          <div className="min-w-32 flex-1">
            <Input
              size="sm"
              value={fixRef}
              placeholder={gt`Ticket, thread or link`}
              aria-label={gt`Where the source confirms it`}
              onChange={(event) => setFixRef(event.target.value)}
            />
          </div>
          <div className="min-w-48 flex-1">
            <Input
              size="sm"
              value={fixText}
              placeholder={gt`What the source says…`}
              aria-label={gt`What the source says`}
              onChange={(event) => setFixText(event.target.value)}
            />
          </div>
          <Button
            size="sm"
            type="submit"
            variant="outline"
            disabled={disabled || fixText.trim() === "" || fixRef.trim() === ""}
          >
            <T>Confirm fix</T>
          </Button>
        </form>
      )}
    </div>
  );
}

function NoteInput({
  value,
  placeholder,
  disabled,
  onChange,
  onSubmit,
}: {
  value: string;
  placeholder: string;
  disabled: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
}) {
  const gt = useGT();
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (value.trim() !== "") onSubmit();
      }}
    >
      <div className="flex-1">
        <Input
          size="sm"
          value={value}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
      <Button size="sm" type="submit" variant="outline" disabled={disabled || value.trim() === ""}>
        {gt`Add`}
      </Button>
    </form>
  );
}

function Trail({
  environmentId,
  id,
  nowMs,
}: {
  environmentId: EnvironmentId;
  id: string;
  nowMs: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const query = useEnvironmentQuery(lazosProjects.trail({ environmentId, input: { id } }));
  const entries = query.data?.entries ?? [];
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-xs font-medium">
        <T>Trail</T>
      </h3>
      {query.error !== null ? (
        <p className="text-xs text-warning-foreground">{gt`Couldn't read the Trail.`}</p>
      ) : query.data !== null && entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>
            Nothing linked yet. Hard keys such as Jira tickets on the Brain entity link things here.
          </T>
        </p>
      ) : null}
      {entries.slice(0, 30).map((entry) => (
        <div
          key={`${entry.kind}:${entry.ref ?? ""}:${entry.title}:${entry.at ?? ""}`}
          className="flex min-w-0 items-center gap-2 text-xs"
        >
          {entry.source !== undefined ? (
            <Badge size="sm" variant="outline">
              {entry.source}
            </Badge>
          ) : null}
          <span className="min-w-0 flex-1 truncate">{entry.title}</span>
          {entry.at !== undefined ? (
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {formatRelativeTimeLabel(entry.at, nowMs, m)}
            </span>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function WatchesSection({
  watches,
  nowMs,
  disabled,
  onResolve,
}: {
  watches: ReadonlyArray<WatchView>;
  nowMs: number;
  disabled: boolean;
  onResolve: Resolve;
}) {
  const gt = useGT();
  const [jiraProject, setJiraProject] = useState("");
  const [label, setLabel] = useState("");
  return (
    <Section title={gt`Sprint Watches`} count={watches.length}>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void onResolve({ action: "watch-add", jiraProject, label }).then((saved) => {
            if (saved) {
              setJiraProject("");
              setLabel("");
            }
          });
        }}
      >
        <Input
          size="sm"
          className="w-32"
          value={jiraProject}
          placeholder={gt`Jira key`}
          aria-label={gt`Jira project key`}
          onChange={(event) => setJiraProject(event.target.value)}
        />
        <div className="min-w-40 flex-1">
          <Input
            size="sm"
            value={label}
            placeholder={gt`Team or sprint name`}
            aria-label={gt`Label`}
            onChange={(event) => setLabel(event.target.value)}
          />
        </div>
        <Button
          size="sm"
          type="submit"
          disabled={disabled || jiraProject.trim() === "" || label.trim() === ""}
        >
          <T>Watch sprint</T>
        </Button>
      </form>
      {watches.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>
            Watch a team's Jira sprint. Turn on the sprint watch in Scheduled tasks to read it each
            weekday morning.
          </T>
        </p>
      ) : null}
      {watches.map((view) => (
        <WatchCard
          key={view.watch.id}
          view={view}
          nowMs={nowMs}
          disabled={disabled}
          onResolve={onResolve}
        />
      ))}
    </Section>
  );
}

function WatchCard({
  view,
  nowMs,
  disabled,
  onResolve,
}: {
  view: WatchView;
  nowMs: number;
  disabled: boolean;
  onResolve: Resolve;
}) {
  const gt = useGT();
  const m = useMessages();
  const { watch } = view;
  const report = watch.report;
  const stale = report !== undefined && nowMs - Date.parse(report.readAt) > STALE_MS;
  const flagRow = (flag: WatchFlag, action: "flag-dismiss" | "flag-restore") => (
    <div key={flagKey(flag)} className="flex min-w-0 items-center gap-2 text-xs">
      <Badge size="sm" variant="outline">
        {flagLabel(flag, gt)}
      </Badge>
      <span className="shrink-0 font-medium">{flag.issue}</span>
      <span className="min-w-0 flex-1 truncate">{flag.summary}</span>
      {flag.assignee !== undefined ? (
        <span className="shrink-0 text-muted-foreground">{flag.assignee.name}</span>
      ) : null}
      <Button
        size="xs"
        variant="ghost"
        disabled={disabled}
        onClick={() => void onResolve({ action, watchId: watch.id, key: flagKey(flag) })}
      >
        {action === "flag-dismiss" ? <T>Dismiss</T> : <T>Restore</T>}
      </Button>
    </div>
  );
  return (
    <div className="flex flex-col gap-2 rounded-md border bg-background px-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <Badge size="sm" variant="outline">
          {watch.jiraProject}
        </Badge>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{watch.label}</span>
        <Button
          size="xs"
          variant="ghost"
          disabled={disabled}
          onClick={() => void onResolve({ action: "watch-remove", watchId: watch.id })}
        >
          <T>Stop watching</T>
        </Button>
      </div>
      {watch.failure !== undefined ? (
        <p role="alert" className="text-xs text-warning-foreground">
          {gt`Couldn't read the sprint ${{ age: formatRelativeTimeLabel(watch.failure.at, nowMs, m) }}: ${{ detail: watch.failure.detail }}`}
        </p>
      ) : null}
      <p className={cn("text-xs", stale ? "text-warning-foreground" : "text-muted-foreground")}>
        {report === undefined
          ? gt`Not read yet.`
          : gt`${{ sprint: report.sprint }}, read ${{ age: formatRelativeTimeLabel(report.readAt, nowMs, m) }}`}
      </p>
      {view.yours.map((flag) => flagRow(flag, "flag-dismiss"))}
      {view.team.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-xs text-muted-foreground">
            {gt`Team has it: ${{ count: view.team.length }}`}
          </summary>
          <div className="mt-1 flex flex-col gap-1">
            {view.team.map((flag) => flagRow(flag, "flag-dismiss"))}
          </div>
        </details>
      ) : null}
      {view.watching.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-xs text-muted-foreground">
            {gt`Watching: ${{ count: view.watching.length }}`}
          </summary>
          <div className="mt-1 flex flex-col gap-1">
            {view.watching.map((flag) => flagRow(flag, "flag-dismiss"))}
          </div>
        </details>
      ) : null}
      {view.dismissed.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-xs text-muted-foreground">
            {gt`Dismissed: ${{ count: view.dismissed.length }}`}
          </summary>
          <div className="mt-1 flex flex-col gap-1">
            {view.dismissed.map((flag) => flagRow(flag, "flag-restore"))}
          </div>
        </details>
      ) : null}
    </div>
  );
}
