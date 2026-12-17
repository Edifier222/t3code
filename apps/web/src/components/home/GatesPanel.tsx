import type { LazosGateKind, LazosGateLevel } from "@t3tools/contracts";
import {
  allowedLevels,
  BACKUPS_DIR_NAME,
  GATE_KINDS,
  gateLock,
  type Gates,
} from "@t3tools/shared/lazosControl";
import { T, useGT } from "gt-react";
import { LockIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { useLazosControl } from "./useLazosControl";

export function gateKindLabel(kind: string, gt: ReturnType<typeof useGT>): string {
  switch (kind) {
    case "email":
      return gt`Email to a person`;
    case "slack-message":
      return gt`Slack message`;
    case "jira-comment":
      return gt`Jira comment`;
    case "pr-comment":
      return gt`PR comment`;
    case "pr-reviewer-request":
      return gt`PR reviewer request`;
    case "calendar-invite":
      return gt`Calendar invite`;
    case "pr-push":
      return gt`PR push`;
    case "jira-status":
      return gt`Jira status change`;
    case "board-move":
      return gt`Board move`;
    case "mark-read":
      return gt`Mark mail read`;
    case "mail-delete":
      return gt`Archive, trash or delete mail`;
    default:
      return kind;
  }
}

export function gateLevelLabel(level: string, gt: ReturnType<typeof useGT>): string {
  switch (level) {
    case "run":
      return gt({ context: "gate level: no prompt" })`Run`;
    case "approve":
      return gt({ context: "gate level: ask each time" })`Approve`;
    case "draft-only":
      return gt`Draft only`;
    default:
      return level;
  }
}

const LEVELS: ReadonlyArray<LazosGateLevel> = ["run", "approve", "draft-only"];

/**
 * The person's Gates: one level per kind of action, enforced by the agents' Claude rules. Rows
 * that reach a person, and deleting mail, are locked. Also backups and how to restore one.
 */
export function GatesPanel({
  gates,
  gatesPath,
}: {
  gates: Gates | null;
  gatesPath: string | null;
}) {
  const gt = useGT();
  const control = useLazosControl();
  const [busy, setBusy] = useState<string | null>(null);
  // The folder holding the LazOS folder; backups sit beside it.
  const base = gatesPath === null ? "~/.t3" : gatesPath.replace(/[\\/][^\\/]+[\\/][^\\/]+$/, "");
  const backupsDir = `${base}/${BACKUPS_DIR_NAME}`;
  const restoreCommand = `tar -xzf ${backupsDir}/<date>.tar.gz -C ${base}`;

  const setLevel = async (kind: LazosGateKind, level: LazosGateLevel) => {
    setBusy(kind);
    const outcome = await control.run({ action: "setGate", kind, level }, [gatesPath]);
    setBusy(null);
    if (!outcome.ok)
      toastManager.add({
        type: "error",
        title: gt`Couldn't change that gate.`,
        description: outcome.error,
      });
  };

  const backUp = async () => {
    setBusy("backup");
    const outcome = await control.run({ action: "backUpNow" }, []);
    setBusy(null);
    if (outcome.ok)
      toastManager.add({
        type: "success",
        title: gt`Backed up LazOS`,
        ...(outcome.value.backupPath === undefined
          ? {}
          : { description: outcome.value.backupPath }),
      });
    else
      toastManager.add({
        type: "error",
        title: gt`The backup failed.`,
        description: outcome.error,
      });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1 rounded-md border bg-background px-3 py-2 text-xs">
        <span className="font-medium">
          <T>Autonomy: acts inside LazOS, asks before anything outside</T>
        </span>
        <span className="text-muted-foreground">
          <T>
            On their own, agents read and research (web, browser, mail, Slack, Jira, code), save
            prep notes, add To-dos, Follow-ups and Board cards, start investigations and update
            Project status lines. Each shows on Home with Undo.
          </T>
        </span>
        <span className="text-muted-foreground">
          <T>
            Waiting for you: email and Slack sends, posts, Jira and PR comments, Jira transitions,
            calendar invites, pushes and edits to outside docs, as set below.
          </T>
        </span>
        <span className="text-muted-foreground">
          <T>
            The chief of staff, Ask and meeting prep can browse. A check refuses any request that
            carries an email address, a long code or a passage copied from what they read.
          </T>
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        <T>
          Run: no prompt. Approve: you approve each one. Draft only: agents may only prepare it.
          LazOS writes these into each agent folder&apos;s Claude rules, so Claude enforces them.
        </T>
      </p>
      {gates?.unreadable === true ? (
        <p className="text-xs text-warning-foreground">
          <T>gates.json can&apos;t be read, so the defaults apply until it is fixed.</T>
        </p>
      ) : null}
      {gates !== null && gates.refused.length > 0 ? (
        <p className="text-xs text-warning-foreground">
          {gt`gates.json asks for a level that isn't allowed for ${{ kinds: gates.refused.map((kind) => gateKindLabel(kind, gt)).join(", ") }}; the locked level applies.`}
        </p>
      ) : null}
      <table className="w-full text-xs">
        <tbody>
          {GATE_KINDS.map((kind) => {
            const lock = gateLock(kind);
            const rule = gates?.rules[kind];
            const allowed = allowedLevels(kind);
            return (
              <tr key={kind} className="border-t">
                <td className="py-1.5 pr-2">
                  <span className="flex items-center gap-1.5">
                    {lock !== null ? (
                      <LockIcon className="size-3 text-muted-foreground" aria-label={gt`Locked`} />
                    ) : null}
                    <span className="font-medium">{gateKindLabel(kind, gt)}</span>
                  </span>
                  {lock === "message" ? (
                    <span className="block text-muted-foreground">
                      <T>Reaches a person: always needs your approval.</T>
                    </span>
                  ) : lock === "forbidden" ? (
                    <span className="block text-muted-foreground">
                      <T>Never allowed. LazOS never archives anything.</T>
                    </span>
                  ) : null}
                </td>
                <td className="py-1.5 text-right">
                  {lock === "forbidden" ? (
                    <span className="text-destructive-foreground">
                      <T>Never</T>
                    </span>
                  ) : (
                    <span className="inline-flex gap-1">
                      {LEVELS.map((level) => (
                        <Button
                          key={level}
                          size="xs"
                          variant={rule === level ? "default" : "outline"}
                          disabled={
                            !allowed.includes(level) ||
                            !control.available ||
                            busy !== null ||
                            rule === undefined
                          }
                          aria-pressed={rule === level}
                          onClick={() => void setLevel(kind, level)}
                        >
                          {gateLevelLabel(level, gt)}
                        </Button>
                      ))}
                    </span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="flex flex-col gap-1.5 border-t pt-3">
        <div className="flex items-center gap-2">
          <span className="flex-1 text-xs font-medium">
            <T>Backups</T>
          </span>
          <Button
            size="xs"
            variant="outline"
            disabled={!control.available || busy !== null}
            onClick={() => void backUp()}
          >
            <T>Back up now</T>
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          {gt`LazOS copies its folder to ${{ folder: backupsDir }} once a day and keeps the newest 14, without the agents' Claude folders. To restore one, quit LazOS, move the lazos folder aside, run ${{ command: restoreCommand }}, then start LazOS again. It rewrites the agents' Claude rules on start.`}
        </p>
      </div>
    </div>
  );
}
