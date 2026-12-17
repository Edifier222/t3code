import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  LazosLearningInput,
  LazosLearningView,
  LearningRule,
} from "@t3tools/shared/lazosLearning";
import type { ReplySource } from "@t3tools/shared/replies";
import { msg, type Msg, T, useGT, useMessages, Var } from "gt-react";
import { type ReactNode, useState } from "react";

import { lazosBrain } from "~/state/lazosBrain";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";

const SOURCE_LABELS: Readonly<Record<ReplySource, string | Msg>> = {
  gmail: msg("Email"),
  slack: msg("Slack"),
};

const percent = (value: number) => `${Math.round(value * 100)}%`;

/**
 * Learning on the Brain page: rules proposed from the person's own edits with the drafts behind
 * them, the rules in effect and gone stale, the unedited-send share, and the nightly jobs.
 */
export function LearningPane({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const view = useEnvironmentQuery(lazosBrain.learning({ environmentId, input: {} }));
  const updateCommand = useAtomCommand(lazosBrain.learningUpdate, { reportFailure: false });
  const canUpdate = useAtomValue(lazosBrain.learningUpdate.permissionAtom(environmentId));
  const [busy, setBusy] = useState(false);

  const update = async (input: LazosLearningInput) => {
    setBusy(true);
    const result = await updateCommand({ environmentId, input });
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
    view.refresh();
    return true;
  };

  if (view.data === null)
    return view.error !== null ? (
      <p className="p-6 text-sm text-muted-foreground">{view.error}</p>
    ) : (
      <div className="flex justify-center p-6">
        <Spinner />
      </div>
    );
  const { file, metric } = view.data;
  const disabled = !canUpdate || busy;
  const of = (status: LearningRule["status"]) =>
    file.rules.filter((rule) => rule.status === status);
  const proposed = of("proposed");
  const approved = of("approved");
  const stale = of("stale");
  const rejected = of("rejected");

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <h2 className="text-lg font-medium">
          <T>Learning</T>
        </h2>
        <p className="text-sm">
          {metric.uneditedShare === null ? (
            <T>No drafts sent or dismissed in the last 30 days.</T>
          ) : (
            <T>
              <Var>{percent(metric.uneditedShare)}</Var> of drafts sent unedited in the last 30
              days.
            </T>
          )}
        </p>
        <dl className="grid grid-cols-5 gap-2 text-xs">
          <Count label={<T>Sent unedited</T>} value={metric.sent} />
          <Count label={<T>Sent edited</T>} value={metric.sentEdited} />
          <Count label={<T>Dismissed</T>} value={metric.dismissed} />
          <Count label={<T>No reply needed</T>} value={metric.noReply} />
          <Count label={<T>Answered elsewhere</T>} value={metric.notSent} />
        </dl>
        <p className="text-xs text-muted-foreground">
          <T>
            The share counts sent and dismissed drafts only: messages that needed no reply, and ones
            you answered elsewhere, say nothing about the draft. An edit becomes a proposed rule
            once it shows on 5 drafts over 3 different days and on at least a third of your edits.
            Approved rules only shape how drafts read.
          </T>
        </p>
      </header>

      <Section title={<T>Proposed rules</T>}>
        {proposed.length === 0 ? (
          <Muted>
            <T>Nothing to review.</T>
          </Muted>
        ) : (
          proposed.map((rule) => (
            <ProposedRule
              key={rule.id}
              rule={rule}
              disabled={disabled}
              onApprove={(text) => update({ action: "approve", id: rule.id, text })}
              onReject={() => void update({ action: "reject", id: rule.id })}
            />
          ))
        )}
      </Section>

      <Section title={<T>Rules in effect</T>}>
        {approved.length === 0 ? (
          <Muted>
            <T>No rules yet.</T>
          </Muted>
        ) : (
          approved.map((rule) => (
            <ApprovedRule
              key={rule.id}
              rule={rule}
              disabled={disabled}
              onSave={(text) => update({ action: "edit", id: rule.id, text })}
              onDelete={() => void update({ action: "delete", id: rule.id })}
            />
          ))
        )}
      </Section>

      {stale.length > 0 ? (
        <Section title={<T>Stale rules</T>}>
          <Muted>
            <T>
              These no longer shape drafts: no draft used them for 4 weeks, or you kept undoing
              them.
            </T>
          </Muted>
          {stale.map((rule) => (
            <RuleLine key={rule.id} rule={rule}>
              {rule.staleReason === "overridden" ? (
                <Badge size="sm" variant="warning">
                  <T>You kept overriding this</T>
                </Badge>
              ) : null}
              <Button
                size="xs"
                variant="outline"
                disabled={disabled}
                onClick={() => void update({ action: "revive", id: rule.id })}
              >
                <T>Revive</T>
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled}
                onClick={() => void update({ action: "delete", id: rule.id })}
              >
                <T>Delete</T>
              </Button>
            </RuleLine>
          ))}
        </Section>
      ) : null}

      {rejected.length > 0 ? (
        <Section title={<T>Rejected and deleted</T>}>
          {rejected.map((rule) => (
            <RuleLine key={rule.id} rule={rule} muted>
              <Button
                size="xs"
                variant="outline"
                disabled={disabled}
                onClick={() => void update({ action: "approve", id: rule.id })}
              >
                <T>Approve</T>
              </Button>
            </RuleLine>
          ))}
        </Section>
      ) : null}

      <Section title={<T>Brain upkeep</T>}>
        <JobRow
          label={<T>Nightly tidy</T>}
          description={
            <T>
              Proposes merges of entries that share an email or other key, and of look-alikes, for
              your review. Clears duplicate or month-old proposals, which can come back, and marks
              threads untouched for 60 days stale until they change again. No AI. Then runs the
              recall check.
            </T>
          }
          job={file.tidy}
          disabled={disabled}
          onToggle={(enabled) => void update({ action: "setJob", job: "tidy", enabled })}
          onRun={() => void update({ action: "runNow", job: "tidy" })}
        />
        {file.lastTidy !== undefined ? (
          <Muted>
            {gt`Last tidy ${{ day: file.lastTidy.day }}: proposed ${{ proposed: file.lastTidy.proposed }}, cleared ${{ setAside: file.lastTidy.setAside }}, marked stale ${{ staled: file.lastTidy.staled }}, active again ${{ revived: file.lastTidy.revived ?? 0 }}.`}
          </Muted>
        ) : null}
        <RecallLine view={view.data} />
        <JobRow
          label={<T>Weekly curator</T>}
          description={
            <T>Marks a rule stale when no draft used it for 4 weeks or you kept overriding it.</T>
          }
          job={file.curator}
          disabled={disabled}
          onToggle={(enabled) => void update({ action: "setJob", job: "curator", enabled })}
          onRun={() => void update({ action: "runNow", job: "curator" })}
        />
        <Muted>
          <T>
            The Brain review, which reads recent activity and proposes notes for review, is in
            Scheduled tasks. It starts off.
          </T>
        </Muted>
      </Section>
    </div>
  );
}

function Section({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{title}</h3>
      {children}
    </section>
  );
}

function Count({ label, value }: { label: ReactNode; value: number }) {
  return (
    <div className="flex flex-col rounded-md border px-2 py-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium tabular-nums">{value}</dd>
    </div>
  );
}

function Muted({ children }: { children: ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

function SourceBadge({ source }: { source: ReplySource }) {
  const m = useMessages();
  return (
    <Badge size="sm" variant="outline">
      {m(SOURCE_LABELS[source])}
    </Badge>
  );
}

function RuleLine({
  rule,
  muted = false,
  children,
}: {
  rule: LearningRule;
  muted?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-md border px-3 py-2">
      <SourceBadge source={rule.source} />
      <span
        className={
          muted ? "min-w-0 flex-1 text-sm text-muted-foreground" : "min-w-0 flex-1 text-sm"
        }
      >
        {rule.text}
      </span>
      {children}
    </div>
  );
}

function ProposedRule({
  rule,
  disabled,
  onApprove,
  onReject,
}: {
  rule: LearningRule;
  disabled: boolean;
  onApprove: (text: string) => Promise<boolean>;
  onReject: () => void;
}) {
  const gt = useGT();
  const [text, setText] = useState(rule.text);
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <div className="flex items-center gap-2">
        <SourceBadge source={rule.source} />
        {rule.again === true ? (
          <Badge size="sm" variant="warning">
            <T>Proposed again</T>
          </Badge>
        ) : null}
        <Input
          size="sm"
          value={text}
          aria-label={gt`Rule text`}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      {rule.words.length > 0 ? (
        <Muted>
          <T>
            Your words: <Var>{rule.words.join(" · ")}</Var>
          </T>
        </Muted>
      ) : null}
      <ul className="flex flex-col gap-2">
        {rule.examples.map((example) => (
          <li key={example.replyId} className="flex flex-col gap-1 text-xs">
            <span className="text-muted-foreground">{example.day}</span>
            <div className="grid grid-cols-2 gap-2">
              <pre className="line-clamp-6 rounded-sm bg-muted/40 p-2 font-sans whitespace-pre-wrap text-muted-foreground">
                {example.before}
              </pre>
              <pre className="line-clamp-6 rounded-sm bg-muted/40 p-2 font-sans whitespace-pre-wrap">
                {example.after}
              </pre>
            </div>
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Button size="sm" disabled={disabled} onClick={() => void onApprove(text)}>
          <T>Approve</T>
        </Button>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={onReject}>
          <T>Reject</T>
        </Button>
      </div>
    </div>
  );
}

function ApprovedRule({
  rule,
  disabled,
  onSave,
  onDelete,
}: {
  rule: LearningRule;
  disabled: boolean;
  onSave: (text: string) => Promise<boolean>;
  onDelete: () => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null)
    return (
      <RuleLine rule={rule}>
        <Button size="xs" variant="outline" disabled={disabled} onClick={() => setDraft(rule.text)}>
          <T>Edit</T>
        </Button>
        <Button size="xs" variant="ghost" disabled={disabled} onClick={onDelete}>
          <T>Delete</T>
        </Button>
      </RuleLine>
    );
  return (
    <div className="flex items-center gap-2 rounded-md border px-3 py-2">
      <SourceBadge source={rule.source} />
      <Input
        size="sm"
        value={draft}
        aria-label={gt`Rule text`}
        onChange={(event) => setDraft(event.target.value)}
      />
      <Button
        size="xs"
        disabled={disabled}
        onClick={() => void onSave(draft).then((saved) => saved && setDraft(null))}
      >
        <T>Save</T>
      </Button>
      <Button size="xs" variant="ghost" onClick={() => setDraft(null)}>
        <T>Cancel</T>
      </Button>
    </div>
  );
}

function JobRow({
  label,
  description,
  job,
  disabled,
  onToggle,
  onRun,
}: {
  label: ReactNode;
  description: ReactNode;
  job: LazosLearningView["file"]["tidy"];
  disabled: boolean;
  onToggle: (enabled: boolean) => void;
  onRun: () => void;
}) {
  return (
    <div className="flex items-start gap-3 rounded-md border px-3 py-2">
      <Switch
        checked={job.enabled}
        disabled={disabled}
        onCheckedChange={(checked) => onToggle(Boolean(checked))}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium">{label}</span>
        <span className="text-xs text-muted-foreground">{description}</span>
        <span className="text-xs text-muted-foreground">
          {job.lastDay === undefined ? (
            <T>Never ran.</T>
          ) : (
            <T>
              Last ran <Var>{job.lastDay}</Var>.
            </T>
          )}
        </span>
      </div>
      <Button size="xs" variant="outline" disabled={disabled} onClick={onRun}>
        <T>Run now</T>
      </Button>
    </div>
  );
}

function RecallLine({ view }: { view: LazosLearningView }) {
  const latest = view.file.recall.at(-1);
  if (latest === undefined)
    return (
      <Muted>
        <T>
          No recall score yet. Put your questions in brain/recall.eval.json and the tidy scores
          them.
        </T>
      </Muted>
    );
  return (
    <p
      className={
        view.recallDrop === null
          ? "text-xs text-muted-foreground"
          : "text-xs text-destructive-foreground"
      }
    >
      {view.recallDrop === null ? (
        <T>
          Recall <Var>{percent(latest.recall)}</Var> on <Var>{latest.cases}</Var> questions (
          <Var>{latest.day}</Var>).
        </T>
      ) : (
        <T>
          Recall fell from <Var>{percent(view.recallDrop.from.recall)}</Var> to{" "}
          <Var>{percent(latest.recall)}</Var> on <Var>{latest.cases}</Var> questions (
          <Var>{latest.day}</Var>).
        </T>
      )}
    </p>
  );
}
