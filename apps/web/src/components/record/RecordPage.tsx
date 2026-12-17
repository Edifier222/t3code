import { useAtomValue } from "@effect/atom-react";
import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  filterRecord,
  groupRecord,
  NO_HAT,
  RECORD_KINDS,
  RECORD_LIMITS,
  type RecordItem,
  type RecordKind,
  type RecordResolution,
  type ReportPreset,
  type ReportRequest,
  reportRange,
} from "@t3tools/shared/lazosRecord";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { ScrollTextIcon } from "lucide-react";
import { useState } from "react";

import { isElectron } from "~/env";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { lazosRecord } from "~/state/lazosRecord";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

const NOT_PERMITTED = Atom.make(false).pipe(Atom.withLabel("web-record-resolve:none"));
const ALL = "__all";

type Resolve = (resolution: RecordResolution) => Promise<boolean>;
type Translate = ReturnType<typeof useGT>;

function kindLabel(kind: RecordKind, gt: Translate) {
  switch (kind) {
    case "reply":
      return gt`Reply`;
    case "todo":
      return gt`To-do`;
    case "project":
      return gt`Project`;
    case "problem":
      return gt`Problem`;
    case "card":
      return gt`Card`;
    case "errand":
      return gt`Errand`;
    case "answer":
      return gt`Answer`;
  }
}

/** A `YYYY-MM-DD` day in the viewer's language, without shifting it by a time zone. */
const formatDay = (day: string) =>
  new Date(`${day}T12:00:00`).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });

/**
 * Everything finished, newest first, by week and day. The person writes or edits each impact
 * line, accepts or dismisses an agent's proposal, and asks for a report, which is built from this
 * list by the server and is only copied or saved here, never sent.
 */
export function RecordPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId);
  const connectedId =
    environmentId !== null &&
    availableScratchWorkspaceRoot(environment?.connection.phase, environment?.serverConfig) !== null
      ? environmentId
      : null;
  const query = useEnvironmentQuery(
    connectedId === null ? null : lazosRecord.get({ environmentId: connectedId, input: {} }),
  );
  const resolveCommand = useAtomCommand(lazosRecord.resolve, { reportFailure: false });
  const canResolve = useAtomValue(
    environmentId === null ? NOT_PERMITTED : lazosRecord.resolve.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState(false);
  const [hat, setHat] = useState(ALL);
  const [kinds, setKinds] = useState<ReadonlyArray<RecordKind>>([]);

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
  const disabled = !canResolve || busy;
  const hatFilter = hat === ALL ? "" : hat;
  // A report names one Hat or all of them; "No hat" only narrows the list.
  const reportHat = hatFilter === NO_HAT ? "" : hatFilter;
  const shown = view === null ? [] : filterRecord(view.items, { hat: hatFilter, kinds });
  const weeks = groupRecord(shown);
  const hatLabel = (id: string | undefined) =>
    id === undefined ? undefined : (view?.hats.find((entry) => entry.id === id)?.label ?? id);

  return (
    <SidebarInset
      {...workspaceAreaProps("record", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <ScrollTextIcon className="size-4 text-muted-foreground" />
            <h1 className="truncate text-sm font-medium">
              <T>Record</T>
            </h1>
          </div>
          <Button size="xs" variant="ghost" onClick={() => void navigate({ to: "/usage" })}>
            <T>Plan usage</T>
          </Button>
        </WorkspacePageHeader>
        {connectedId === null ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                <T>The Record lives on your Mac</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Connect to the primary environment to see what you finished.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-6">
              {query.error !== null ? (
                <p role="alert" className="text-xs text-warning-foreground">
                  {gt`Couldn't read the Record: ${{ error: query.error }}`}
                </p>
              ) : null}
              {view !== null && view.unreadable.length > 0 ? (
                <p role="status" className="text-xs text-warning-foreground">
                  {gt`Couldn't read ${{ sources: view.unreadable.join(", ") }}, so some finished items may be missing.`}
                </p>
              ) : null}
              {view === null ? null : (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <ToggleGroup
                      aria-label={gt`Hat`}
                      value={[hat]}
                      onValueChange={(value) => {
                        if (value[0] !== undefined) setHat(value[0]);
                      }}
                      size="sm"
                      variant="outline"
                    >
                      <Toggle value={ALL}>{gt`All hats`}</Toggle>
                      <Toggle value={NO_HAT}>{gt`No hat`}</Toggle>
                      {view.hats.map((entry) => (
                        <Toggle key={entry.id} value={entry.id}>
                          {entry.label}
                        </Toggle>
                      ))}
                    </ToggleGroup>
                    <ToggleGroup
                      multiple
                      aria-label={gt`Kind`}
                      value={[...kinds]}
                      onValueChange={(value) =>
                        setKinds(RECORD_KINDS.filter((kind) => value.includes(kind)))
                      }
                      size="sm"
                      variant="outline"
                    >
                      {RECORD_KINDS.map((kind) => (
                        <Toggle key={kind} value={kind}>
                          {kindLabel(kind, gt)}
                        </Toggle>
                      ))}
                    </ToggleGroup>
                  </div>
                  {weeks.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      <T>
                        Nothing finished yet. Sent replies, done To-dos and closed Projects land
                        here.
                      </T>
                    </p>
                  ) : null}
                  {weeks.map((week) => (
                    <section
                      key={week.week}
                      aria-label={gt`Week of ${{ date: formatDay(week.week) }}`}
                      className="flex flex-col gap-3"
                    >
                      <h2 className="text-sm font-medium">
                        {gt`Week of ${{ date: formatDay(week.week) }}`}
                      </h2>
                      {week.days.map((day) => (
                        <div key={day.day} className="flex flex-col gap-1.5">
                          <h3 className="text-xs font-medium text-muted-foreground">
                            {day.day === view.today ? gt`Today` : formatDay(day.day)}
                          </h3>
                          {day.items.map((item) => (
                            <RecordRow
                              key={item.key}
                              item={item}
                              hatLabel={hatLabel(item.hat)}
                              disabled={disabled}
                              onResolve={resolve}
                            />
                          ))}
                        </div>
                      ))}
                    </section>
                  ))}
                  {view.truncated ? (
                    <p className="text-xs text-muted-foreground">
                      {gt`Showing the newest ${{ count: RECORD_LIMITS.shown }}. A report reads all of it.`}
                    </p>
                  ) : null}
                  <ReportSection
                    environmentId={connectedId}
                    today={view.today}
                    hat={reportHat}
                    hatName={reportHat === "" ? undefined : hatLabel(reportHat)}
                    kinds={kinds}
                    saved={view.reports}
                    disabled={disabled}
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

function RecordRow({
  item,
  hatLabel,
  disabled,
  onResolve,
}: {
  item: RecordItem;
  hatLabel: string | undefined;
  disabled: boolean;
  onResolve: Resolve;
}) {
  const gt = useGT();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const startEditing = () => {
    setText(item.impact?.text ?? "");
    setEditing(true);
  };
  return (
    <div className="flex flex-col gap-1 rounded-md border bg-background px-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <Badge size="sm" variant={item.kind === "problem" ? "warning" : "outline"}>
          {kindLabel(item.kind, gt)}
        </Badge>
        <span className="min-w-0 flex-1 truncate text-sm">{item.title}</span>
        {hatLabel === undefined ? null : (
          <span className="shrink-0 text-xs text-muted-foreground">{hatLabel}</span>
        )}
      </div>
      {item.detail === undefined ? null : (
        <p className="truncate text-xs text-muted-foreground">{item.detail}</p>
      )}
      {editing ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void onResolve({ action: "impact", key: item.key, text }).then((saved) => {
              if (saved) setEditing(false);
            });
          }}
        >
          <div className="min-w-48 flex-1">
            <Input
              size="sm"
              value={text}
              maxLength={RECORD_LIMITS.impactChars}
              placeholder={gt`What changed because of this?`}
              aria-label={gt`Impact line`}
              onChange={(event) => setText(event.target.value)}
            />
          </div>
          <Button size="xs" type="submit" disabled={disabled}>
            <T>Save</T>
          </Button>
          <Button size="xs" variant="ghost" type="button" onClick={() => setEditing(false)}>
            <T>Cancel</T>
          </Button>
        </form>
      ) : item.impact === undefined ? (
        item.proposal === undefined ? (
          <div>
            <Button size="xs" variant="ghost" disabled={disabled} onClick={startEditing}>
              <T>Add impact line</T>
            </Button>
          </div>
        ) : null
      ) : (
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span className="font-medium">
            <T>Impact</T>
          </span>
          <span className="min-w-0 flex-1">{item.impact.text}</span>
          <Button size="xs" variant="ghost" disabled={disabled} onClick={startEditing}>
            <T>Edit</T>
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={() => void onResolve({ action: "impact", key: item.key, text: "" })}
          >
            <T>Clear</T>
          </Button>
        </div>
      )}
      {item.proposal === undefined || editing ? null : (
        <div className="flex flex-col gap-1 rounded-md bg-muted/40 px-2 py-1.5 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            <Badge size="sm" variant="outline">
              <T>Proposed</T>
            </Badge>
            <span className="min-w-0 flex-1">{item.proposal.text}</span>
          </div>
          <p className="text-muted-foreground">{item.proposal.why}</p>
          <div className="flex gap-1">
            <Button
              size="xs"
              disabled={disabled}
              onClick={() => void onResolve({ action: "accept", key: item.key })}
            >
              <T>Accept</T>
            </Button>
            <Button size="xs" variant="ghost" disabled={disabled} onClick={startEditing}>
              <T>Write my own</T>
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={disabled}
              onClick={() => void onResolve({ action: "dismiss", key: item.key })}
            >
              <T>Dismiss</T>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

const PRESETS: ReadonlyArray<ReportPreset> = [
  "this-week",
  "last-week",
  "this-month",
  "last-month",
  "last-30",
];

function presetLabel(preset: ReportPreset, gt: Translate) {
  switch (preset) {
    case "this-week":
      return gt`This week`;
    case "last-week":
      return gt`Last week`;
    case "this-month":
      return gt`This month`;
    case "last-month":
      return gt`Last month`;
    case "last-30":
      return gt`Last 30 days`;
  }
}

function ReportSection({
  environmentId,
  today,
  hat,
  hatName,
  kinds,
  saved,
  disabled,
  onResolve,
}: {
  environmentId: NonNullable<ReturnType<typeof usePrimaryEnvironmentId>>;
  today: string;
  hat: string;
  hatName: string | undefined;
  kinds: ReadonlyArray<RecordKind>;
  saved: ReadonlyArray<{ name: string; savedAt: string; bytes: number }>;
  disabled: boolean;
  onResolve: Resolve;
}) {
  const gt = useGT();
  const initial = reportRange("last-week", today);
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  /** What the person asked to see: a new report, or one saved earlier. */
  const [shown, setShown] = useState<ReportRequest | { name: string } | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const report = useEnvironmentQuery(
    shown === null ? null : lazosRecord.report({ environmentId, input: shown }),
  );
  const request: ReportRequest = {
    from,
    to,
    ...(hat === "" ? {} : { hat }),
    ...(kinds.length === 0 ? {} : { kinds: [...kinds] }),
  };
  const showingNew = shown !== null && !("name" in shown);
  return (
    <section aria-label={gt`Reports`} className="flex flex-col gap-3 border-t pt-6">
      <h2 className="text-sm font-medium">
        <T>Report</T>
      </h2>
      <p className="text-xs text-muted-foreground">
        {hatName === undefined
          ? gt`Built from the Record, with the kinds chosen above. Nothing is sent anywhere.`
          : gt`Built from the Record for ${{ hat: hatName }}, with the kinds chosen above. Nothing is sent anywhere.`}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup
          aria-label={gt`Period`}
          value={[]}
          onValueChange={(value) => {
            const preset = PRESETS.find((entry) => entry === value[0]);
            if (preset === undefined) return;
            const range = reportRange(preset, today);
            setFrom(range.from);
            setTo(range.to);
          }}
          size="sm"
          variant="outline"
        >
          {PRESETS.map((preset) => (
            <Toggle key={preset} value={preset}>
              {presetLabel(preset, gt)}
            </Toggle>
          ))}
        </ToggleGroup>
        <Input
          size="sm"
          type="date"
          className="w-36"
          value={from}
          aria-label={gt`From`}
          onChange={(event) => setFrom(event.target.value)}
        />
        <Input
          size="sm"
          type="date"
          className="w-36"
          value={to}
          aria-label={gt`To`}
          onChange={(event) => setTo(event.target.value)}
        />
        <Button size="sm" disabled={from === "" || to === ""} onClick={() => setShown(request)}>
          <T>Build report</T>
        </Button>
      </div>
      {report.error !== null ? (
        <p role="alert" className="text-xs text-warning-foreground">
          {report.error}
        </p>
      ) : null}
      {shown === null || report.data === null ? null : (
        <div className="flex flex-col gap-2">
          <pre className="max-h-96 overflow-auto rounded-md border bg-muted/30 p-3 text-xs whitespace-pre-wrap">
            {report.data.markdown}
          </pre>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => copyToClipboard(report.data?.markdown ?? "", undefined)}
            >
              {isCopied ? gt`Copied` : gt`Copy`}
            </Button>
            {showingNew ? (
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => void onResolve({ action: "report-save", request: shown })}
              >
                <T>Save as a file</T>
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => setShown(null)}>
              <T>Close</T>
            </Button>
          </div>
        </div>
      )}
      {saved.length === 0 ? null : (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-xs font-medium">
            <T>Saved reports</T>
          </h3>
          {saved.map((file) => (
            <div
              key={file.name}
              className="flex min-w-0 items-center gap-2 rounded-md border bg-background px-3 py-1.5 text-xs"
            >
              <span className="min-w-0 flex-1 truncate">{file.name}</span>
              <Button size="xs" variant="ghost" onClick={() => setShown({ name: file.name })}>
                <T>View</T>
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled}
                onClick={() => {
                  if (shown !== null && "name" in shown && shown.name === file.name) setShown(null);
                  void onResolve({ action: "report-delete", name: file.name });
                }}
              >
                <T>Delete</T>
              </Button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
