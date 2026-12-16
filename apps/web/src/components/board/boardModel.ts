import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { Option, Schema } from "effect";
import { msg } from "gt-react";

export const BOARD_COLUMNS = [
  { id: "backlog", label: msg("Backlog") },
  { id: "todo", label: msg("To do") },
  { id: "in_progress", label: msg("In progress") },
  { id: "review", label: msg("Review") },
  { id: "qa", label: msg("QA") },
  { id: "blocked", label: msg("Blocked") },
  { id: "done", label: msg("Done") },
] as const;

export const BoardColumnId = Schema.Literals([
  "backlog",
  "todo",
  "in_progress",
  "review",
  "qa",
  "blocked",
  "done",
]);
export type BoardColumnId = typeof BoardColumnId.Type;

export const BoardRunRole = Schema.Literals(["build", "qa"]);
export type BoardRunRole = typeof BoardRunRole.Type;

const BoardRun = Schema.Struct({
  role: BoardRunRole,
  environmentId: Schema.String,
  threadId: Schema.String,
  startedAt: Schema.String,
});
export type BoardRun = typeof BoardRun.Type;

const BoardAgent = Schema.Struct({ instanceId: Schema.String, model: Schema.String });
export type BoardAgent = typeof BoardAgent.Type;

export const BoardCard = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  details: Schema.String,
  column: BoardColumnId,
  kind: Schema.Literals(["eng", "pm"]),
  priority: Schema.Literals(["high", "normal", "low"]),
  environmentId: Schema.String,
  projectId: Schema.String,
  ticket: Schema.String,
  agent: Schema.NullOr(BoardAgent),
  effort: Schema.String,
  plan: Schema.Boolean,
  /** Empty runs the agent in the project folder; otherwise a new worktree from this branch. */
  baseBranch: Schema.String,
  runtimeMode: Schema.Literals(["approval-required", "auto-accept-edits", "auto", "full-access"]),
  runs: Schema.Array(BoardRun),
  /** The last thread state that moved this card, so a card the user moved back stays put. */
  autoKey: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  deletedAt: Schema.optionalKey(Schema.String),
});
export type BoardCard = typeof BoardCard.Type;

const BoardFile = Schema.Struct({
  version: Schema.Literal(1),
  cards: Schema.Record(Schema.String, BoardCard),
});
export type BoardFile = typeof BoardFile.Type;

const BoardFileJson = Schema.fromJsonString(BoardFile);
const decodeBoardFile = Schema.decodeUnknownOption(BoardFileJson);

export const BOARD_FILE_DIR = "kanban";
export const BOARD_FILE_PATH = `${BOARD_FILE_DIR}/board.json`;

export const emptyBoard = (): BoardFile => ({ version: 1, cards: {} });

/** A file that does not parse is kept on disk untouched; the caller refuses to overwrite it. */
export function parseBoardFile(contents: string): BoardFile | null {
  if (contents.trim() === "") return emptyBoard();
  return Option.getOrNull(decodeBoardFile(contents));
}

export function serializeBoardFile(board: BoardFile): string {
  return `${JSON.stringify(board, null, 2)}\n`;
}

/** Per card, the later edit wins; deletions are kept as tombstones so they win too. */
export function mergeBoards(base: BoardFile, incoming: BoardFile): BoardFile {
  const cards: Record<string, BoardCard> = { ...base.cards };
  for (const [id, card] of Object.entries(incoming.cards)) {
    const current = cards[id];
    if (!current || card.updatedAt > current.updatedAt) cards[id] = card;
  }
  return { version: 1, cards };
}

export function liveCards(board: BoardFile): BoardCard[] {
  return Object.values(board.cards).filter((card) => card.deletedAt === undefined);
}

const PRIORITY_ORDER = { high: 0, normal: 1, low: 2 } as const;

export function sortCards(cards: ReadonlyArray<BoardCard>): BoardCard[] {
  return cards.toSorted(
    (a, b) =>
      PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] ||
      b.updatedAt.localeCompare(a.updatedAt),
  );
}

export function latestRun(card: BoardCard): BoardRun | null {
  return card.runs.at(-1) ?? null;
}

export type CardActivity =
  | { readonly kind: "none" }
  | { readonly kind: "missing" }
  | { readonly kind: "working"; readonly role: BoardRunRole }
  | { readonly kind: "needs-you"; readonly role: BoardRunRole }
  | { readonly kind: "finished"; readonly role: BoardRunRole }
  | { readonly kind: "failed"; readonly role: BoardRunRole; readonly status: string };

const ACTIVE = new Set(["preparing", "queued", "starting", "running"]);
const FAILED = new Set(["failed", "interrupted", "cancelled", "rolled_back"]);

export function cardActivity(
  card: BoardCard,
  thread: EnvironmentThreadShell | undefined,
): CardActivity {
  const run = latestRun(card);
  if (run === null) return { kind: "none" };
  if (thread === undefined) return { kind: "missing" };
  const status = thread.runtime?.status ?? thread.latestRun?.status ?? "idle";
  if (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.hasActionableProposedPlan ||
    status === "waiting"
  )
    return { kind: "needs-you", role: run.role };
  if (ACTIVE.has(status)) return { kind: "working", role: run.role };
  if (FAILED.has(status)) return { kind: "failed", role: run.role, status };
  if (status === "completed") return { kind: "finished", role: run.role };
  return { kind: "none" };
}

/**
 * Where the thread's state moves the card, applied once per thread state. Review, QA and Done
 * are the person's calls: a build run only ever moves a card up to Review, and never out of a
 * column further along.
 */
export function autoMove(
  card: BoardCard,
  thread: EnvironmentThreadShell | undefined,
): { readonly column: BoardColumnId; readonly autoKey: string } | null {
  const run = latestRun(card);
  const activity = cardActivity(card, thread);
  if (run === null || thread === undefined) return null;
  const key = `${run.threadId}:${thread.latestRun?.runId ?? ""}:${activity.kind}`;
  if (key === card.autoKey) return null;
  const early = card.column === "backlog" || card.column === "todo";
  let column: BoardColumnId = card.column;
  if (run.role === "build") {
    if (activity.kind === "working" && early) column = "in_progress";
    if (activity.kind === "finished" && (early || card.column === "in_progress")) column = "review";
    if (activity.kind === "failed" && (early || card.column === "in_progress")) column = "blocked";
  }
  if (run.role === "qa" && activity.kind === "failed" && card.column === "qa") column = "blocked";
  return { column, autoKey: key };
}

export function newCardId(now: Date): string {
  const stamp = now.toISOString().slice(0, 10).replaceAll("-", "");
  return `c-${stamp}-${Math.random().toString(36).slice(2, 8)}`;
}

export function buildAgentBrief(card: BoardCard, role: BoardRunRole, buildThreadTitle?: string) {
  const lines = [
    `Task from the kanban board: ${card.title}  (card ${card.id})`,
    `Kind: ${card.kind === "pm" ? "PM" : "Engineering"}   Ticket: ${card.ticket || "none"}   Priority: ${card.priority}`,
    "",
  ];
  if (role === "qa") {
    lines.push(
      `QA this task. The build agent's thread is "${buildThreadTitle ?? "the previous thread"}". Read it, check the change against the brief (run the tests, use the app if needed), and end with PASS or FAIL and the reasons.`,
      "",
    );
  }
  lines.push(card.details.trim() || card.title, "", "How to finish:");
  lines.push("- Follow the workspace's CLAUDE.md / AGENTS.md rules for this kind of work.");
  lines.push(
    card.kind === "pm"
      ? "- Produce the document, ticket text or analysis the brief asks for; no code changes unless asked."
      : "- Work on a branch, run the tests, and open a PR only if the brief asks for one.",
  );
  lines.push(
    "- End with a short summary: what you did, links (PR, doc, ticket), and what the person should check. Do not edit the kanban board yourself.",
  );
  return lines.join("\n");
}
