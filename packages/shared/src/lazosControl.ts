/**
 * LazOS Gates and control: one level per kind of action (`gates.json`), the Pause-all switch
 * (`paused`), the approvals ledger that promotion suggestions count, the "why did this run" ledger,
 * and backup names. Pure logic, shared by the server and Home.
 */
import { Option, Schema } from "effect";
import { LazosGateKind, LazosGateLevel } from "@t3tools/contracts";

export { LazosGateKind, LazosGateLevel };

export const GATES_FILE_NAME = "gates.json";
/** Present (with the time it was set) while every LazOS agent is paused. */
export const PAUSED_FILE_NAME = "paused";
export const APPROVALS_FILE_NAME = "approvals.jsonl";
export const LAUNCHES_FILE_NAME = "launches.jsonl";
/** Next to the LazOS folder, so a restore never overwrites its own backups. */
export const BACKUPS_DIR_NAME = "lazos-backups";
export const BACKUPS_KEEP = 14;
/** Approvals in a row, unchanged, before Home suggests letting the kind run without asking. */
export const PROMOTION_STREAK = 5;
/** Present while the agents' URL check failed its self-test, so their browsing is blocked. */
export const WEB_CHECK_FILE_NAME = "web-check.json";

const WebCheckProblem = Schema.Struct({ at: Schema.String, reason: Schema.String });
export type WebCheckProblem = typeof WebCheckProblem.Type;
const decodeWebCheck = Schema.decodeUnknownOption(Schema.fromJsonString(WebCheckProblem));
export const parseWebCheckFile = (contents: string): WebCheckProblem | null =>
  Option.getOrNull(decodeWebCheck(contents));
export const serializeWebCheckFile = (problem: WebCheckProblem) => `${JSON.stringify(problem)}\n`;

/** Each ledger keeps this many lines when it is rewritten. */
export const LEDGER_KEEP = 500;

/** A level, or `forbidden` for what no setting allows. */
export type GateRule = LazosGateLevel | "forbidden";
export type GateRules = Readonly<Record<LazosGateKind, GateRule>>;

/** Display order: messages to people first, then the rest. */
export const GATE_KINDS: ReadonlyArray<LazosGateKind> = LazosGateKind.literals;

const MESSAGE_KINDS: ReadonlySet<LazosGateKind> = new Set([
  "email",
  "slack-message",
  "jira-comment",
  "pr-comment",
  "pr-reviewer-request",
  "calendar-invite",
]);

export const DEFAULT_GATES: GateRules = {
  email: "approve",
  "slack-message": "approve",
  "jira-comment": "approve",
  "pr-comment": "approve",
  "pr-reviewer-request": "approve",
  "calendar-invite": "approve",
  "pr-push": "approve",
  // Moving a ticket changes what others see, so it waits for the person like a comment.
  "jira-status": "approve",
  "board-move": "run",
  "mark-read": "run",
  "mail-delete": "forbidden",
};

/** `message`: reaches a person, so never below `approve`. `forbidden`: never allowed at all. */
export function gateLock(kind: LazosGateKind): "message" | "forbidden" | null {
  if (kind === "mail-delete") return "forbidden";
  return MESSAGE_KINDS.has(kind) ? "message" : null;
}

export function allowedLevels(kind: LazosGateKind): ReadonlyArray<LazosGateLevel> {
  switch (gateLock(kind)) {
    case "forbidden":
      return [];
    case "message":
      return ["approve", "draft-only"];
    case null:
      return LazosGateLevel.literals;
  }
}

const GatesFileSchema = Schema.Struct({
  version: Schema.optionalKey(Schema.Number),
  rules: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  /** Per kind, the newest approval a dismissed suggestion counted; older streaks stay hidden. */
  dismissedPromotions: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
const decodeGatesFile = Schema.decodeUnknownOption(Schema.fromJsonString(GatesFileSchema));
const isKind = Schema.is(LazosGateKind);
const isLevel = Schema.is(LazosGateLevel);

export interface Gates {
  readonly rules: GateRules;
  /** Kinds whose level in the file was refused because it is locked; the locked level applies. */
  readonly refused: ReadonlyArray<LazosGateKind>;
  readonly dismissedPromotions: Readonly<Partial<Record<LazosGateKind, string>>>;
  /** The file exists but isn't valid JSON: the defaults apply until it is fixed. */
  readonly unreadable: boolean;
}

/**
 * The rules in force: the defaults, overridden by the file wherever it is allowed to. A missing
 * or broken file gives the defaults; a hand-edited level below a lock is refused, not obeyed.
 */
export function parseGatesFile(contents: string): Gates {
  const empty = contents.trim() === "";
  const file = empty ? Option.none() : decodeGatesFile(contents);
  const parsed = Option.getOrUndefined(file);
  const rules: Record<LazosGateKind, GateRule> = { ...DEFAULT_GATES };
  const refused: LazosGateKind[] = [];
  for (const [kind, level] of Object.entries(parsed?.rules ?? {})) {
    if (!isKind(kind)) continue;
    if (!isLevel(level) || !allowedLevels(kind).includes(level)) {
      refused.push(kind);
      continue;
    }
    rules[kind] = level;
  }
  const dismissedPromotions: Partial<Record<LazosGateKind, string>> = {};
  for (const [kind, at] of Object.entries(parsed?.dismissedPromotions ?? {}))
    if (isKind(kind)) dismissedPromotions[kind] = at;
  return { rules, refused, dismissedPromotions, unreadable: !empty && parsed === undefined };
}

export function serializeGatesFile(gates: Pick<Gates, "rules" | "dismissedPromotions">): string {
  const rules = Object.fromEntries(
    GATE_KINDS.flatMap((kind) => {
      const rule = gates.rules[kind];
      return rule === "forbidden" ? [] : [[kind, rule]];
    }),
  );
  return `${JSON.stringify(
    {
      version: 1,
      rules,
      ...(Object.keys(gates.dismissedPromotions).length === 0
        ? {}
        : { dismissedPromotions: gates.dismissedPromotions }),
    },
    null,
    2,
  )}\n`;
}

/** The new gates, or why the level can't be set. */
export function setGateLevel(
  gates: Gates,
  kind: LazosGateKind,
  level: LazosGateLevel,
): Gates | string {
  if (!allowedLevels(kind).includes(level))
    return gateLock(kind) === "forbidden"
      ? `${kind} is never allowed.`
      : `${kind} reaches a person, so it always needs your approval.`;
  return { ...gates, rules: { ...gates.rules, [kind]: level }, refused: [] };
}

export const ApprovalEntry = Schema.Struct({
  /** A `LazosGateKind`, kept open so a ledger written by a newer server still reads. */
  kind: Schema.String,
  at: Schema.String,
  /** `edited`: approved after the person changed what the agent prepared. */
  outcome: Schema.Literals(["approved", "edited", "declined"]),
  threadId: Schema.optionalKey(Schema.String),
});
export type ApprovalEntry = typeof ApprovalEntry.Type;

export const LaunchEntry = Schema.Struct({
  threadId: Schema.String,
  at: Schema.String,
  /** What started the thread. */
  cause: Schema.Literals([
    "reply-send",
    "slack-draft",
    "polish",
    "scheduled",
    "catch-up",
    "retry",
    "board-judge",
  ]),
  /** The gate the action passed, and its level then. */
  gate: Schema.optionalKey(Schema.String),
  level: Schema.optionalKey(Schema.String),
  /** Set when the person's click started it. */
  approvedBy: Schema.optionalKey(Schema.Literal("you")),
  approvedAt: Schema.optionalKey(Schema.String),
  taskId: Schema.optionalKey(Schema.String),
  /** Who or what it is about: a reply's sender, a task's title. */
  subject: Schema.optionalKey(Schema.String),
});
export type LaunchEntry = typeof LaunchEntry.Type;

function parseJsonLines<A>(schema: Schema.Codec<A, unknown>, contents: string): A[] {
  const decode = Schema.decodeUnknownOption(Schema.fromJsonString(schema));
  return contents.split("\n").flatMap((line) => {
    if (line.trim() === "") return [];
    return Option.match(decode(line), { onNone: () => [], onSome: (entry) => [entry] });
  });
}

/** Lines that don't parse, such as one cut off mid-write, are skipped. */
export const parseApprovalsFile = (contents: string) => parseJsonLines(ApprovalEntry, contents);
export const parseLaunchesFile = (contents: string) => parseJsonLines(LaunchEntry, contents);
export const serializeLedgerEntry = (entry: ApprovalEntry | LaunchEntry) =>
  `${JSON.stringify(entry)}\n`;

const instant = (iso: string | undefined) => {
  const parsed = Date.parse(iso ?? "");
  return Number.isNaN(parsed) ? 0 : parsed;
};

/** The newest launch per thread. */
export function launchesByThread(entries: ReadonlyArray<LaunchEntry>): Map<string, LaunchEntry> {
  const byThread = new Map<string, LaunchEntry>();
  for (const entry of entries) {
    const previous = byThread.get(entry.threadId);
    if (previous === undefined || instant(entry.at) >= instant(previous.at))
      byThread.set(entry.threadId, entry);
  }
  return byThread;
}

export interface PromotionSuggestion {
  readonly kind: LazosGateKind;
  readonly streak: number;
  /** The newest approval in the streak; dismissing records it. */
  readonly lastAt: string;
}

/**
 * Kinds at `approve` that the person approved `PROMOTION_STREAK` times in a row without changing
 * anything, counting only approvals after a dismissed suggestion. Never a message to a person.
 */
export function promotionSuggestions(
  approvals: ReadonlyArray<ApprovalEntry>,
  gates: Pick<Gates, "rules" | "dismissedPromotions">,
): PromotionSuggestion[] {
  const sorted = [...approvals].sort((a, b) => instant(a.at) - instant(b.at));
  return GATE_KINDS.flatMap((kind) => {
    if (gateLock(kind) !== null || gates.rules[kind] !== "approve") return [];
    const dismissedAt = instant(gates.dismissedPromotions[kind]);
    let streak = 0;
    let lastAt = "";
    for (const entry of sorted) {
      if (entry.kind !== kind || instant(entry.at) <= dismissedAt) continue;
      streak = entry.outcome === "approved" ? streak + 1 : 0;
      lastAt = entry.at;
    }
    return streak >= PROMOTION_STREAK ? [{ kind, streak, lastAt }] : [];
  });
}

/** While paused, the file holds the time it was set; an empty or missing file means not paused. */
export function pausedSince(contents: string | null | undefined): string | null {
  const trimmed = contents?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

const BACKUP_NAME = /^(\d{4}-\d{2}-\d{2})(?:-\d{6})?\.tar\.gz$/;

/** The day's automatic backup is `<date>.tar.gz`; "Back up now" adds the time. UTC throughout. */
export function backupFileName(nowIso: string, manual: boolean): string {
  const day = nowIso.slice(0, 10);
  return manual ? `${day}-${nowIso.slice(11, 19).replaceAll(":", "")}.tar.gz` : `${day}.tar.gz`;
}

export const hasBackupFor = (names: ReadonlyArray<string>, nowIso: string) =>
  names.some((name) => BACKUP_NAME.exec(name)?.[1] === nowIso.slice(0, 10));

/** Backups beyond the newest `keep`, oldest last; files that aren't backups are left alone. */
export function backupsToPrune(names: ReadonlyArray<string>, keep = BACKUPS_KEEP): string[] {
  return names
    .filter((name) => BACKUP_NAME.test(name))
    .sort()
    .reverse()
    .slice(keep);
}
