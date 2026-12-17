import { useAtomValue } from "@effect/atom-react";
import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  BRAIN_KINDS,
  type BrainChange,
  type BrainEntity,
  type BrainHit,
  type BrainKind,
  type BrainProposal,
  factValidOn,
  decodeBrainChange,
} from "@t3tools/shared/lazosBrain";
import type { Reply } from "@t3tools/shared/replies";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { BrainIcon } from "lucide-react";
import { type ReactNode, useDeferredValue, useState } from "react";

import { isElectron } from "~/env";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { lazosBrain } from "~/state/lazosBrain";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ChangeSummary, KIND_FILTER_LABELS, KIND_LABELS } from "./brainLabels";
import { LearningPane } from "./LearningPane";

const KIND_FILTERS = ["all", ...BRAIN_KINDS] as const;
const BROWSE_LIMIT = 100;
const NOT_PERMITTED = Atom.make(false).pipe(Atom.withLabel("web-brain-review:none"));

/**
 * The Brain: search people, Projects, threads, tickets and orgs, read one with its dated facts and
 * linked replies, and review what agents proposed in `_inbox/`. Agents can only propose; this
 * page is where a proposal lands or goes.
 */
export function BrainPage() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const selection = useSearch({ from: "/_chat/brain" });
  const environmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId);
  const connectedId =
    environmentId !== null &&
    availableScratchWorkspaceRoot(environment?.connection.phase, environment?.serverConfig) !== null
      ? environmentId
      : null;
  const connected = connectedId !== null;
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<BrainKind | "all">("all");
  const searchText = useDeferredValue(query.trim());
  const searchInput = {
    query: searchText,
    limit: BROWSE_LIMIT,
    ...(kind === "all" ? {} : { kinds: [kind] }),
  };
  const results = useEnvironmentQuery(
    connectedId === null
      ? null
      : lazosBrain.search({ environmentId: connectedId, input: searchInput }),
  );
  const inbox = useEnvironmentQuery(
    connectedId === null ? null : lazosBrain.inbox({ environmentId: connectedId, input: {} }),
  );
  const learning = useEnvironmentQuery(
    connectedId === null ? null : lazosBrain.learning({ environmentId: connectedId, input: {} }),
  );
  const proposedRules = (learning.data?.file.rules ?? []).filter(
    (rule) => rule.status === "proposed",
  ).length;
  const unedited = learning.data?.metric.uneditedShare ?? null;
  const reviewCommand = useAtomCommand(lazosBrain.review, { reportFailure: false });
  const seedCommand = useAtomCommand(lazosBrain.seed, { reportFailure: false });
  const canReview = useAtomValue(
    environmentId === null ? NOT_PERMITTED : lazosBrain.review.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState(false);

  const proposals = inbox.data?.proposals ?? [];
  const hits = results.data?.hits ?? [];
  const showLearning = selection.learning === true;
  const selectedProposal =
    showLearning || selection.proposal === undefined
      ? null
      : (proposals.find((proposal) => proposal.id === selection.proposal) ?? null);
  const selectedEntityId =
    selectedProposal === null && !showLearning ? (selection.entity ?? hits[0]?.id ?? null) : null;

  const select = (next: { entity?: string; proposal?: string; learning?: true }) =>
    void navigate({ to: "/brain", search: next, replace: true });

  const review = async (
    proposal: BrainProposal,
    action: "approve" | "reject",
    change?: BrainChange,
  ) => {
    if (connectedId === null) return;
    setBusy(true);
    const result = await reviewCommand({
      environmentId: connectedId,
      input: { id: proposal.id, action, ...(change === undefined ? {} : { change }) },
    });
    setBusy(false);
    if (result._tag !== "Success") {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: action === "approve" ? gt`Couldn't approve the change.` : gt`Couldn't reject it.`,
        description: failure instanceof Error ? failure.message : undefined,
      });
      return;
    }
    inbox.refresh();
    results.refresh();
    const next = proposals.find((entry) => entry.id !== proposal.id);
    const changed = result.value.changed[0];
    select(
      next !== undefined ? { proposal: next.id } : changed !== undefined ? { entity: changed } : {},
    );
  };

  const seed = async () => {
    if (connectedId === null) return;
    setBusy(true);
    const result = await seedCommand({ environmentId: connectedId, input: {} });
    setBusy(false);
    if (result._tag !== "Success") {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Couldn't seed the Brain.`,
        description: failure instanceof Error ? failure.message : undefined,
      });
      return;
    }
    results.refresh();
    toastManager.add({
      type: "success",
      title: gt`Added ${{ created: result.value.created }} people and updated ${{ updated: result.value.updated }} from about-me.md.`,
    });
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("brain", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <BrainIcon className="size-4 text-muted-foreground" />
            <h1 className="truncate text-sm font-medium">
              <T>Brain</T>
            </h1>
          </div>
          <Button
            size="xs"
            variant="outline"
            disabled={!connected || !canReview || busy}
            onClick={() => void seed()}
          >
            <T>Seed from about-me</T>
          </Button>
        </WorkspacePageHeader>

        {!connected ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                <T>The Brain lives on your Mac</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Connect to the primary environment to search and review it.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <div className="flex items-center gap-2 border-b px-4 py-2">
              <div className="w-72">
                <Input
                  size="sm"
                  type="search"
                  value={query}
                  placeholder={gt`Search people, projects, tickets…`}
                  aria-label={gt`Search the Brain`}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
              <ToggleGroup
                className="ml-auto"
                aria-label={gt`Filter by kind`}
                value={[kind]}
                onValueChange={(value) => {
                  const next = KIND_FILTERS.find((entry) => entry === value[0]);
                  if (next !== undefined) setKind(next);
                }}
                size="sm"
                variant="outline"
              >
                {KIND_FILTERS.map((entry) => (
                  <Toggle key={entry} value={entry}>
                    {m(KIND_FILTER_LABELS[entry])}
                  </Toggle>
                ))}
              </ToggleGroup>
            </div>
            <div className="flex min-h-0 flex-1">
              <section
                aria-label={gt`Brain entities`}
                className="flex w-80 shrink-0 flex-col gap-0.5 overflow-y-auto border-r p-1.5"
              >
                <button
                  type="button"
                  onClick={() => select({ learning: true })}
                  className={cn(
                    "mb-1 flex flex-col gap-0.5 rounded-md border-b px-3 py-2 text-left hover:bg-accent",
                    showLearning && "bg-accent",
                  )}
                >
                  <span className="text-sm font-medium">
                    <T>Rules and learning</T>
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {proposedRules > 0
                      ? gt`${plural({ count: proposedRules }, { one: "1 rule waits for your review", other: part`${{ count: proposedRules }} rules wait for your review` })}`
                      : unedited !== null
                        ? gt`${{ share: `${Math.round(unedited * 100)}%` }} of drafts sent unedited`
                        : gt`Rules from your edits to drafts`}
                  </span>
                </button>
                {proposals.length > 0 || (inbox.data?.unreadable.length ?? 0) > 0 ? (
                  <div className="mb-1 flex flex-col gap-0.5 border-b pb-1.5">
                    <h2 className="px-3 pt-1 text-xs font-medium text-muted-foreground">
                      <T>
                        Waiting for your review (<Var>{proposals.length}</Var>)
                      </T>
                    </h2>
                    {proposals.map((proposal) => (
                      <button
                        key={proposal.id}
                        type="button"
                        onClick={() => select({ proposal: proposal.id })}
                        className={cn(
                          "flex flex-col gap-0.5 rounded-md px-3 py-2 text-left hover:bg-accent",
                          proposal.id === selectedProposal?.id && "bg-accent",
                        )}
                      >
                        <span className="line-clamp-2 text-sm">
                          <ChangeSummary change={proposal.change} />
                        </span>
                        <span className="truncate text-xs text-muted-foreground">
                          {proposal.why}
                        </span>
                      </button>
                    ))}
                    {(inbox.data?.unreadable ?? []).map((name) => (
                      <p key={name} className="px-3 py-1 text-xs text-destructive-foreground">
                        <T>
                          <Var>{name}</Var> in the review queue can't be read. Fix or delete the
                          file.
                        </T>
                      </p>
                    ))}
                  </div>
                ) : null}
                {results.isPending && hits.length === 0 ? (
                  <div className="flex justify-center p-3">
                    <Spinner />
                  </div>
                ) : null}
                {!results.isPending && hits.length === 0 ? (
                  <p className="p-3 text-sm text-muted-foreground">
                    {searchText === "" ? (
                      <T>
                        The Brain is empty. Seed it from about-me.md, or approve what agents
                        propose.
                      </T>
                    ) : (
                      <T>Nothing matches.</T>
                    )}
                  </p>
                ) : null}
                {hits.map((hit) => (
                  <HitRow
                    key={hit.id}
                    hit={hit}
                    selected={hit.id === selectedEntityId}
                    onSelect={() => select({ entity: hit.id })}
                  />
                ))}
              </section>
              <main className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both">
                {showLearning && connectedId !== null ? (
                  <LearningPane environmentId={connectedId} />
                ) : selectedProposal !== null ? (
                  <ProposalPane
                    key={selectedProposal.id}
                    proposal={selectedProposal}
                    disabled={!canReview || busy}
                    onReview={(action, change) => void review(selectedProposal, action, change)}
                  />
                ) : selectedEntityId !== null && connectedId !== null ? (
                  <EntityPane
                    environmentId={connectedId}
                    id={selectedEntityId}
                    onSelect={(id) => select({ entity: id })}
                  />
                ) : null}
              </main>
            </div>
          </>
        )}
      </div>
    </SidebarInset>
  );
}

function HitRow({
  hit,
  selected,
  onSelect,
}: {
  hit: BrainHit;
  selected: boolean;
  onSelect: () => void;
}) {
  const m = useMessages();
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "flex flex-col gap-0.5 rounded-md px-3 py-2 text-left hover:bg-accent",
        selected && "bg-accent",
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{hit.title}</span>
        <span className="shrink-0 text-xs text-muted-foreground">{m(KIND_LABELS[hit.kind])}</span>
      </span>
      {hit.tags.length > 0 ? (
        <span className="truncate text-xs text-muted-foreground">{hit.tags.join(" · ")}</span>
      ) : null}
      {hit.snippet || hit.facts.at(-1) ? (
        <span className="line-clamp-2 text-xs text-muted-foreground">
          {hit.snippet || hit.facts.at(-1)}
        </span>
      ) : null}
    </button>
  );
}

function EntityPane({
  environmentId,
  id,
  onSelect,
}: {
  environmentId: EnvironmentId;
  id: string;
  onSelect: (id: string) => void;
}) {
  const m = useMessages();
  const navigate = useNavigate();
  const today = useNowMinute().slice(0, 10);
  const view = useEnvironmentQuery(lazosBrain.get({ environmentId, input: { id } }));
  if (view.data === null)
    return view.error !== null ? (
      <p className="p-6 text-sm text-muted-foreground">{view.error}</p>
    ) : (
      <div className="flex justify-center p-6">
        <Spinner />
      </div>
    );
  const { entity, replies, related } = view.data;
  const current = entity.facts.filter((fact) => factValidOn(fact, today));
  const earlier = entity.facts.filter((fact) => !current.includes(fact));
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-5 p-6">
      <header className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-medium">{entity.title}</h2>
          <Badge variant="outline">{m(KIND_LABELS[entity.kind])}</Badge>
        </div>
        {entity.aliases.length > 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>
              Also known as <Var>{entity.aliases.join(", ")}</Var>
            </T>
          </p>
        ) : null}
        {entity.tags.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {entity.tags.map((tag) => (
              <Badge key={tag} variant="secondary">
                {tag}
              </Badge>
            ))}
          </div>
        ) : null}
        {entity.keys.length > 0 ? (
          <ul className="flex flex-col gap-0.5 font-mono text-xs text-muted-foreground">
            {entity.keys.map((key) => (
              <li key={key} className="truncate">
                {key}
              </li>
            ))}
          </ul>
        ) : null}
      </header>
      {entity.notes !== "" ? <p className="text-sm whitespace-pre-wrap">{entity.notes}</p> : null}
      <EntitySection title={<T>Facts</T>}>
        {current.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>No current facts.</T>
          </p>
        ) : (
          <FactList facts={current} />
        )}
        {earlier.length > 0 ? (
          <>
            <h4 className="mt-2 text-xs font-medium text-muted-foreground">
              <T>No longer true</T>
            </h4>
            <FactList facts={earlier} muted />
          </>
        ) : null}
      </EntitySection>
      {replies.length > 0 ? (
        <EntitySection title={<T>Linked replies</T>}>
          <ul className="flex flex-col gap-0.5">
            {replies.map((reply) => (
              <li key={reply.id}>
                <LinkedReply
                  reply={reply}
                  onOpen={() => void navigate({ to: "/replies", search: { reply: reply.id } })}
                />
              </li>
            ))}
          </ul>
        </EntitySection>
      ) : null}
      {related.length > 0 ? (
        <EntitySection title={<T>Linked by the same keys</T>}>
          <ul className="flex flex-col gap-0.5">
            {related.map((hit) => (
              <li key={hit.id}>
                <button
                  type="button"
                  onClick={() => onSelect(hit.id)}
                  className="flex w-full items-center gap-2 rounded-sm px-1 py-0.5 text-left text-sm hover:bg-accent"
                >
                  <span className="min-w-0 flex-1 truncate">{hit.title}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {m(KIND_LABELS[hit.kind])}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </EntitySection>
      ) : null}
    </div>
  );
}

function EntitySection({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-sm font-medium">{title}</h3>
      {children}
    </section>
  );
}

function FactList({ facts, muted = false }: { facts: BrainEntity["facts"]; muted?: boolean }) {
  return (
    <ul className="flex flex-col gap-1">
      {facts.map((fact) => (
        <li
          key={`${fact.validFrom}:${fact.text}`}
          className={cn("flex gap-3 text-sm", muted && "text-muted-foreground")}
        >
          <span className="w-44 shrink-0 font-mono text-xs leading-5 text-muted-foreground tabular-nums">
            {fact.validTo === undefined ? (
              <T>
                since <Var>{fact.validFrom}</Var>
              </T>
            ) : (
              `${fact.validFrom} – ${fact.validTo}`
            )}
          </span>
          <span className="min-w-0 flex-1">
            {fact.text}
            {fact.source !== undefined ? (
              <span className="ml-1 text-xs text-muted-foreground">({fact.source})</span>
            ) : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

function LinkedReply({ reply, onOpen }: { reply: Reply; onOpen: () => void }) {
  const m = useMessages();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full min-w-0 items-center gap-2 rounded-sm px-1 py-0.5 text-left text-sm hover:bg-accent"
    >
      <span className="shrink-0 font-medium">{reply.from.name}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{reply.wants}</span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {formatRelativeTimeLabel(reply.receivedAt, nowMs, m)}
      </span>
    </button>
  );
}

function ProposalPane({
  proposal,
  disabled,
  onReview,
}: {
  proposal: BrainProposal;
  disabled: boolean;
  onReview: (action: "approve" | "reject", change?: BrainChange) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const original = JSON.stringify(proposal.change, null, 2);
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);

  const approve = () => {
    if (draft === null || draft === original) return onReview("approve");
    const change = decodeBrainChange(draft);
    if (change === null) {
      setInvalid(true);
      return;
    }
    onReview("approve", change);
  };

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 p-6">
      <header className="flex flex-col gap-1">
        <h2 className="text-lg font-medium">
          <ChangeSummary change={proposal.change} />
        </h2>
        <p className="text-xs text-muted-foreground">
          {gt`Proposed by ${{ by: proposal.proposedBy }} ${{ age: formatRelativeTimeLabel(proposal.proposedAt, nowMs, m) }}`}
        </p>
      </header>
      {proposal.why !== "" ? (
        <p className="text-sm">
          <T>
            Why: <Var>{proposal.why}</Var>
          </T>
        </p>
      ) : null}
      {draft === null ? (
        <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs">
          {original}
        </pre>
      ) : (
        <Textarea
          className="min-h-48"
          aria-label={gt`The change, as JSON`}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setInvalid(false);
          }}
        />
      )}
      {invalid ? (
        <p className="text-xs text-destructive-foreground">
          <T>That isn't a valid change. Check the JSON and its fields.</T>
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button size="sm" disabled={disabled} onClick={approve}>
          <T>Approve</T>
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => {
            setDraft(draft === null ? original : null);
            setInvalid(false);
          }}
        >
          {draft === null ? <T>Edit</T> : <T>Cancel edit</T>}
        </Button>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onReview("reject")}>
          <T>Reject</T>
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        <T>
          Nothing an agent proposes changes the Brain until you approve it. Rejected proposals are
          kept in the Brain's _rejected folder.
        </T>
      </p>
    </div>
  );
}
