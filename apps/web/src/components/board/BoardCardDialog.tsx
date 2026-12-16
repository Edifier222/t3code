import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ServerProvider } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useState, type ReactNode } from "react";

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
import { BOARD_COLUMNS, type BoardCard, type BoardColumnId, type BoardRunRole } from "./boardModel";

export type CardDraft = Omit<
  BoardCard,
  "id" | "runs" | "autoKey" | "createdAt" | "updatedAt" | "deletedAt"
>;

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
  hasThread: boolean;
  onClose: () => void;
  onSave: (draft: CardDraft, start: BoardRunRole | null) => Promise<void>;
  onOpenThread: () => void;
  onDelete: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { card } = props;
  const projects = props.projects.filter((project) => project.isScratch !== true);
  const firstProject =
    projects.find((project) => project.environmentId === props.primaryEnvironmentId) ?? projects[0];
  const [draft, setDraft] = useState<CardDraft>(() => {
    if (card) {
      const { id: _id, runs: _runs, autoKey: _a, createdAt: _c, updatedAt: _u, ...rest } = card;
      return rest;
    }
    const options = agentOptions(
      firstProject ? props.providersByEnvironment.get(firstProject.environmentId) : undefined,
    );
    const agent = options.find((option) => option.isDefault) ?? options[0];
    return {
      title: "",
      details: "",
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
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = (patch: Partial<CardDraft>) => setDraft((current) => ({ ...current, ...patch }));

  const projectValue = `${draft.environmentId}${SEP}${draft.projectId}`;
  const agents = agentOptions(
    props.providersByEnvironment.get(draft.environmentId as EnvironmentId),
  );
  const agentValue = draft.agent ? `${draft.agent.instanceId}${SEP}${draft.agent.model}` : "";
  const canStart = draft.title.trim() !== "" && draft.agent !== null && draft.projectId !== "";

  const save = async (start: BoardRunRole | null) => {
    if (draft.title.trim() === "") return;
    setBusy(true);
    await props.onSave({ ...draft, title: draft.title.trim() }, start);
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
            void save(null);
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
                    value={draft.baseBranch}
                    onChange={(event) => set({ baseBranch: event.target.value })}
                  />
                </Field>
                <label className="flex items-center gap-2 pb-2 text-sm">
                  <Checkbox
                    checked={draft.plan}
                    onCheckedChange={(checked) => set({ plan: checked === true })}
                  />
                  <T>Plan first (you approve the plan)</T>
                </label>
              </div>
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
            {props.hasThread ? (
              <Button type="button" variant="outline" onClick={props.onOpenThread}>
                <T>Open thread</T>
              </Button>
            ) : null}
            {card && card.runs.length > 0 ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy || !canStart}
                onClick={() => void save("qa")}
              >
                <T>Start QA agent</T>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              disabled={busy || !canStart}
              onClick={() => void save("build")}
            >
              {card && card.runs.length > 0 ? <T>Run agent again</T> : <T>Start agent</T>}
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
