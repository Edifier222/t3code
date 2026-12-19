import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ServerProvider } from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState, type ReactNode } from "react";

import { boardAtoms } from "~/state/board";
import { useEnvironmentQuery } from "~/state/query";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import {
  BOARD_COLUMNS,
  type BoardCard,
  type BoardColumnId,
  type BoardRunRole,
  JUDGE_TURN_BUDGET,
  MAX_BUILD_ATTEMPTS,
} from "./boardModel";
import { ROLE_LABEL } from "./BoardPipeline";

const STEPS = [
  "investigate",
  "build",
  "review",
  "qa",
] as const satisfies ReadonlyArray<BoardRunRole>;

export interface BoardRunEntry {
  readonly key: string;
  readonly role: BoardRunRole;
  readonly title: string;
  readonly startedAt: string;
  readonly status: string | null;
}

export type CardDraft = Omit<
  BoardCard,
  | "id"
  | "runs"
  | "autoKey"
  | "createdAt"
  | "updatedAt"
  | "deletedAt"
  | "blockedReason"
  | "blockedTurn"
  | "rerunAt"
  | "todoClosedAt"
  | "doneErrandId"
  | "doneNote"
  | "judge"
  | "judgeResetAt"
>;

/** The LazOS To-do a card delivers, as the dialog shows it. */
export interface LinkedTodo {
  readonly id: string;
  readonly title: string;
  readonly done: boolean;
}

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
const RUNTIME_MODES = ["approval-required", "auto-accept-edits", "auto", "full-access"] as const;
const SEP = "\n";

interface AgentOption {
  readonly value: string;
  readonly label: string;
  readonly instanceId: string;
  readonly model: string;
  readonly isDefault: boolean;
}

function agentOptions(providers: ReadonlyArray<ServerProvider> | undefined): AgentOption[] {
  return (providers ?? [])
    .filter((provider) => provider.enabled && provider.status !== "disabled")
    .flatMap((provider) =>
      provider.models
        .filter((model) => !model.isLegacy)
        .map((model) => ({
          value: `${provider.instanceId}${SEP}${model.slug}`,
          label: `${provider.displayName ?? provider.instanceId} · ${model.name}`,
          instanceId: provider.instanceId,
          model: model.slug,
          isDefault: model.isDefault === true && provider.driver === "claudeAgent",
        })),
    );
}

function Field({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
      {label}
      {children}
    </label>
  );
}

export function BoardCardDialog(props: {
  card: BoardCard | null;
  column: BoardColumnId;
  primaryEnvironmentId: EnvironmentId | null;
  projects: ReadonlyArray<EnvironmentProject>;
  providersByEnvironment: ReadonlyMap<EnvironmentId, ReadonlyArray<ServerProvider>>;
  history: ReadonlyArray<BoardRunEntry>;
  /** The To-do a new card starts from ("Send to Board" in Today). */
  fromTodo?: LinkedTodo | undefined;
  /** Looks up the linked To-do; `undefined` while Today loads or when it is gone. */
  todoOf: (id: string) => LinkedTodo | undefined;
  onClose: () => void;
  onSave: (draft: CardDraft, start: boolean) => Promise<void>;
  onOpenRun: (index: number) => void;
  onDelete: () => void;
  onResetJudge: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { card } = props;
  // The primary server runs the pipeline, so cards use its projects. A card made on another
  // machine keeps its own project listed, so the dialog still shows it.
  const projects = props.projects.filter(
    (project) =>
      project.isScratch !== true &&
      (project.environmentId === props.primaryEnvironmentId ||
        (project.environmentId === card?.environmentId && project.id === card.projectId)),
  );
  const firstProject = projects[0];
  const [draft, setDraft] = useState<CardDraft>(() => {
    if (card) {
      const {
        id: _id,
        runs: _runs,
        autoKey: _a,
        createdAt: _c,
        updatedAt: _u,
        deletedAt: _d,
        blockedReason: _b,
        blockedTurn: _bt,
        rerunAt: _r,
        todoClosedAt: _t,
        doneErrandId: _e,
        doneNote: _n,
        judge: _j,
        ...rest
      } = card;
      return rest;
    }
    const options = agentOptions(
      firstProject ? props.providersByEnvironment.get(firstProject.environmentId) : undefined,
    );
    const agent = options.find((option) => option.isDefault) ?? options[0];
    return {
      title: props.fromTodo?.title ?? "",
      details: "",
      ...(props.fromTodo === undefined ? {} : { todoId: props.fromTodo.id }),
      column: props.column,
      kind: "eng",
      priority: "normal",
      environmentId: firstProject?.environmentId ?? "",
      projectId: firstProject?.id ?? "",
      ticket: "",
      agent: agent ? { instanceId: agent.instanceId, model: agent.model } : null,
      effort: "medium",
      plan: false,
      baseBranch: "",
      runtimeMode: "auto",
    };
  });
  // A new card starts from the project's default branch, so it gets its own worktree, until the
  // person edits the field; clearing it is the explicit choice to work in the project folder.
  const [baseTouched, setBaseTouched] = useState(card !== null);
  const defaultBase = useEnvironmentQuery(
    baseTouched || draft.projectId === "" || draft.environmentId === ""
      ? null
      : boardAtoms.defaultBaseBranch({
          environmentId: draft.environmentId as EnvironmentId,
          input: { projectId: draft.projectId },
        }),
  );
  const baseBranch = baseTouched ? draft.baseBranch : (defaultBase.data?.branch ?? "");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = (patch: Partial<CardDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const unlink = () =>
    setDraft((current) => {
      const { todoId: _todo, ...rest } = current;
      return rest;
    });
  const todo = draft.todoId === undefined ? undefined : props.todoOf(draft.todoId);
  const judge = card?.judge;
  const verdictLabel = (verdict: NonNullable<typeof judge>["verdict"]) =>
    verdict === "done"
      ? gt`done`
      : verdict === "continue"
        ? gt`continue`
        : verdict === "needs_you"
          ? gt`needs you`
          : verdict === "blocked"
            ? gt`blocked`
            : gt`checking`;

  const projectValue = `${draft.environmentId}${SEP}${draft.projectId}`;
  const agents = agentOptions(
    props.providersByEnvironment.get(draft.environmentId as EnvironmentId),
  );
  const agentValue = draft.agent ? `${draft.agent.instanceId}${SEP}${draft.agent.model}` : "";
  const canStart = draft.title.trim() !== "" && draft.agent !== null && draft.projectId !== "";

  const save = async (start: boolean) => {
    if (draft.title.trim() === "") return;
    setBusy(true);
    await props.onSave({ ...draft, baseBranch, title: draft.title.trim() }, start);
    setBusy(false);
  };

  const runtimeLabel = (mode: (typeof RUNTIME_MODES)[number]) =>
    mode === "approval-required"
      ? gt`Ask before changes`
      : mode === "auto-accept-edits"
        ? gt`Accept edits`
        : mode === "auto"
          ? gt`Auto`
          : gt`Full access`;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) props.onClose();
      }}
    >
      <DialogPopup className="sm:max-w-2xl">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void save(false);
          }}
        >
          <DialogHeader>
            <DialogTitle>{card ? <T>Edit task</T> : <T>New task</T>}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              <Field label={<T>Title</T>}>
                <Input
                  autoFocus
                  required
                  value={draft.title}
                  onChange={(event) => set({ title: event.target.value })}
                />
              </Field>
              {draft.todoId !== undefined ? (
                <div className="flex min-w-0 items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                  <span className="shrink-0 text-xs text-muted-foreground">
                    <T>To-do</T>
                  </span>
                  <span className="min-w-0 flex-1 truncate">
                    {todo === undefined ? gt`To-do not found` : todo.title}
                    {todo?.done ? ` · ${gt`done`}` : ""}
                  </span>
                  <Button type="button" size="xs" variant="ghost" onClick={unlink}>
                    <T>Unlink</T>
                  </Button>
                </div>
              ) : null}
              {draft.todoId !== undefined && card?.todoId === draft.todoId ? (
                <p className="text-xs text-muted-foreground">
                  {card.doneNote ??
                    gt`When this card reaches Done, LazOS closes the To-do (Undo in Today) and drafts a "done" message for you to approve in Replies.`}
                </p>
              ) : null}
              <Field label={<T>Goal and details. The agent gets this as its brief.</T>}>
                <Textarea
                  className="min-h-32"
                  value={draft.details}
                  onChange={(event) => set({ details: event.target.value })}
                />
              </Field>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field label={<T>Status</T>}>
                  <Select
                    value={draft.column}
                    onValueChange={(value) => value && set({ column: value })}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue>
                        {m(
                          (BOARD_COLUMNS.find((c) => c.id === draft.column) ?? BOARD_COLUMNS[0])
                            .label,
                        )}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {BOARD_COLUMNS.map((column) => (
                        <SelectItem key={column.id} value={column.id}>
                          {m(column.label)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </Field>
                <Field label={<T>Kind</T>}>
                  <Select
                    value={draft.kind}
                    onValueChange={(value) => value && set({ kind: value })}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue>{draft.kind === "pm" ? gt`PM` : gt`Engineering`}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="eng">
                        <T>Engineering</T>
                      </SelectItem>
                      <SelectItem value="pm">
                        <T>PM</T>
                      </SelectItem>
                    </SelectPopup>
                  </Select>
                </Field>
                <Field label={<T>Priority</T>}>
                  <Select
                    value={draft.priority}
                    onValueChange={(value) => value && set({ priority: value })}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue>
                        {draft.priority === "high"
                          ? gt`High`
                          : draft.priority === "low"
                            ? gt`Low`
                            : gt`Normal`}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="high">
                        <T>High</T>
                      </SelectItem>
                      <SelectItem value="normal">
                        <T>Normal</T>
                      </SelectItem>
                      <SelectItem value="low">
                        <T>Low</T>
                      </SelectItem>
                    </SelectPopup>
                  </Select>
                </Field>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label={<T>Project</T>}>
                  <Select
                    value={projectValue}
                    onValueChange={(value) => {
                      if (!value) return;
                      const [environmentId = "", projectId = ""] = value.split(SEP);
                      set({ environmentId, projectId });
                    }}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue>
                        {projects.find(
                          (p) =>
                            p.environmentId === draft.environmentId && p.id === draft.projectId,
                        )?.title ?? gt`Pick a project`}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {projects.map((project) => (
                        <SelectItem
                          key={`${project.environmentId}${SEP}${project.id}`}
                          value={`${project.environmentId}${SEP}${project.id}`}
                        >
                          {project.title}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </Field>
                <Field label={<T>Ticket (optional)</T>}>
                  <Input
                    // oxlint-disable-next-line t3code/no-untranslated-copy -- a Jira key format, the same in every language.
                    placeholder="WB-1234"
                    value={draft.ticket}
                    onChange={(event) => set({ ticket: event.target.value })}
                  />
                </Field>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field label={<T>Agent</T>}>
                  <Select
                    value={agentValue}
                    onValueChange={(value) => {
                      if (value === null) return;
                      const [instanceId = "", model = ""] = value.split(SEP);
                      set({ agent: value === "" ? null : { instanceId, model } });
                    }}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue>
                        {agents.find((agent) => agent.value === agentValue)?.label ??
                          gt`Me (no agent)`}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="">
                        <T>Me (no agent)</T>
                      </SelectItem>
                      {agents.map((agent) => (
                        <SelectItem key={agent.value} value={agent.value}>
                          {agent.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </Field>
                <Field label={<T>Effort</T>}>
                  <Select
                    value={draft.effort}
                    onValueChange={(value) => value && set({ effort: value })}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue>{draft.effort}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {EFFORTS.map((effort) => (
                        <SelectItem key={effort} value={effort}>
                          {effort}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </Field>
                <Field label={<T>Permissions</T>}>
                  <Select
                    value={draft.runtimeMode}
                    onValueChange={(value) => value && set({ runtimeMode: value })}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue>{runtimeLabel(draft.runtimeMode)}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {RUNTIME_MODES.map((mode) => (
                        <SelectItem key={mode} value={mode}>
                          {runtimeLabel(mode)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </Field>
              </div>
              <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
                <Field label={<T>Worktree base branch (empty: work in the project folder)</T>}>
                  <Input
                    placeholder="staging"
                    value={baseBranch}
                    onChange={(event) => {
                      setBaseTouched(true);
                      set({ baseBranch: event.target.value });
                    }}
                  />
                  {baseBranch.trim() === "" ? (
                    <span className="text-xs text-muted-foreground">
                      <T>Runs in your project folder and asks before each step.</T>
                    </span>
                  ) : null}
                </Field>
                <label className="flex items-center gap-2 pb-2 text-sm">
                  <Checkbox
                    checked={draft.plan}
                    onCheckedChange={(checked) => set({ plan: checked === true })}
                  />
                  <T>Plan first (you approve the plan)</T>
                </label>
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-xs text-muted-foreground">
                  <T>Model per step (a cheaper model often does well for review or QA)</T>
                </span>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {STEPS.map((step) => {
                    const override = draft.stepAgents?.[step];
                    const value = override ? `${override.instanceId}${SEP}${override.model}` : "";
                    return (
                      <Field key={step} label={m(ROLE_LABEL[step])}>
                        <Select
                          value={value}
                          onValueChange={(next) => {
                            if (next === null) return;
                            const [instanceId = "", model = ""] = next.split(SEP);
                            const others = Object.fromEntries(
                              Object.entries(draft.stepAgents ?? {}).filter(
                                ([key]) => key !== step,
                              ),
                            );
                            set({
                              stepAgents:
                                next === ""
                                  ? others
                                  : {
                                      ...others,
                                      [step]: { instanceId, model, effort: draft.effort },
                                    },
                            });
                          }}
                        >
                          <SelectTrigger size="sm">
                            <SelectValue>
                              {agents.find((agent) => agent.value === value)?.label ??
                                gt`Same as the card`}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            <SelectItem value="">
                              <T>Same as the card</T>
                            </SelectItem>
                            {agents.map((agent) => (
                              <SelectItem key={agent.value} value={agent.value}>
                                {agent.label}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </Field>
                    );
                  })}
                </div>
              </div>
              {judge !== undefined ? (
                <div className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                  <span className="min-w-0 flex-1">
                    {judge.tripped !== undefined
                      ? gt`Circuit breaker tripped: ${{ reason: judge.tripped }}`
                      : gt`Goal check: ${{ verdict: verdictLabel(judge.verdict) }}`}
                    {judge.tripped === undefined && judge.reason !== undefined ? (
                      <span className="text-muted-foreground"> · {judge.reason}</span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {gt`${{ turns: judge.turns }} of ${{ budget: JUDGE_TURN_BUDGET }} turns`}
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant={judge.tripped !== undefined ? "outline" : "ghost"}
                    onClick={props.onResetJudge}
                  >
                    <T>Reset</T>
                  </Button>
                </div>
              ) : null}
              {props.history.length > 0 ? (
                <div className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">
                    <T>
                      Steps so far (review and QA can send work back to the engineer, up to{" "}
                      <Var>{MAX_BUILD_ATTEMPTS}</Var> builds)
                    </T>
                  </span>
                  <ol className="flex flex-col divide-y rounded-md border">
                    {props.history.map((entry, index) => (
                      <li key={entry.key} className="flex items-center gap-2 px-2.5 py-1.5 text-sm">
                        <span className="w-24 shrink-0 font-medium">
                          {m(ROLE_LABEL[entry.role])}
                        </span>
                        <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                        {entry.status ? (
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {entry.status}
                          </span>
                        ) : null}
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => props.onOpenRun(index)}
                        >
                          <T>Open</T>
                        </Button>
                      </li>
                    ))}
                  </ol>
                </div>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter className="flex-wrap">
            {card ? (
              <Button
                type="button"
                variant="destructive-outline"
                className="sm:mr-auto"
                onClick={() => (confirmDelete ? props.onDelete() : setConfirmDelete(true))}
              >
                {confirmDelete ? <T>Click again to delete</T> : <T>Delete</T>}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              disabled={busy || !canStart}
              onClick={() => void save(true)}
            >
              {card && card.runs.length > 0 ? <T>Run this step again</T> : <T>Start agent</T>}
            </Button>
            <Button type="submit" disabled={busy || draft.title.trim() === ""}>
              <T>Save</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
