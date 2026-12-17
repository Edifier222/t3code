/**
 * The LazOS Record: everything the person finished, read from Replies, Today, Projects, the Board
 * and Ask, newest first. Only impact lines (the person's, or an agent's proposal they accept) and
 * saved reports are stored. A report is built from the Record by plain code, with no model, so it
 * says only what the Record holds. Pure logic for the server and the clients.
 */
import { DateTime, Option, Schema } from "effect";
import {
  type Answer,
  type Errand,
  type ImpactLine,
  type ImpactProposal,
  type ImpactProposalInput,
  RecordFile,
  type RecordItem,
  type RecordKind,
  type RecordResolution,
  type RecordView,
  type Reply,
  type ReportRequest,
  type TodayHat,
  type TodayItem,
} from "@t3tools/contracts";
import type { BoardCard } from "./board.ts";
import { addressesAgent, isDate, localDayOf, oneLine } from "./lazosBrain.ts";

export {
  ImpactLine,
  ImpactProposal,
  RecordFile,
  RecordItem,
  RecordKind,
  RecordResolution,
  RecordView,
  ReportRequest,
} from "@t3tools/contracts";

export const RECORD_FILE_NAME = "record.json";
export const REPORTS_DIR_NAME = "reports";

export const RECORD_LIMITS = {
  keyChars: 160,
  impactChars: 200,
  whyChars: 300,
  /** Items the page shows; the report and the agents' list read from the whole Record. */
  shown: 1000,
  impacts: 5000,
  /** Proposals waiting on the person; past this, agents wait. */
  pending: 30,
  /** Proposals one kind of agent may add in one day. */
  proposalsPerDay: 30,
  /** Decided proposals kept, so a re-run never repeats one. */
  decidedKept: 300,
  reportDays: 400,
  reports: 100,
  reportBytes: 400_000,
} as const;

export const RECORD_KINDS: ReadonlyArray<RecordKind> = [
  "reply",
  "todo",
  "project",
  "problem",
  "card",
  "errand",
  "answer",
];

export const emptyRecord = (): RecordFile => ({ version: 1, impacts: {}, proposals: {} });

const decodeFile = Schema.decodeUnknownOption(Schema.fromJsonString(RecordFile));

/** `null` when the file isn't a Record file at all; callers refuse to overwrite it. */
export function parseRecordFile(contents: string): RecordFile | null {
  if (contents.trim() === "") return emptyRecord();
  return Option.getOrNull(decodeFile(contents));
}

export function serializeRecordFile(file: RecordFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

const own = <A>(record: Readonly<Record<string, A>>, key: string): A | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/** What each source holds, already read; the server supplies these. */
export interface RecordSources {
  readonly replies: ReadonlyArray<Reply>;
  readonly todos: ReadonlyArray<TodayItem>;
  /** Closed Projects and Problems, with the Brain's title. */
  readonly projects: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly kind: "project" | "problem";
    readonly hat?: string | undefined;
    readonly at: string;
  }>;
  readonly cards: ReadonlyArray<BoardCard>;
  readonly errands: ReadonlyArray<Errand>;
  readonly answers: ReadonlyArray<Answer>;
}

const TITLE_CHARS = 200;
const clip = (text: string, limit = TITLE_CHARS) => {
  const line = oneLine(text);
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
};

/** Newest first. A Card that delivered a To-do stands for it, so one piece of work shows once. */
export function collectRecord(sources: RecordSources): RecordItem[] {
  const items: RecordItem[] = [];
  const add = (
    key: string,
    kind: RecordKind,
    title: string,
    at: string,
    extra: { hat?: string | undefined; detail?: string | undefined; private?: boolean } = {},
  ) => {
    const ms = Date.parse(at);
    if (Number.isNaN(ms) || oneLine(title) === "") return;
    items.push({
      key,
      kind,
      title: clip(title),
      at,
      day: localDayOf(ms),
      ...(extra.hat === undefined || extra.hat === "" ? {} : { hat: extra.hat }),
      ...(extra.detail === undefined || oneLine(extra.detail) === ""
        ? {}
        : { detail: clip(extra.detail) }),
      ...(extra.private === true ? { private: true } : {}),
    });
  };
  const todoById = new Map(sources.todos.map((item) => [item.id, item]));
  const delivered = new Set<string>();
  for (const card of sources.cards) {
    if (card.deletedAt !== undefined || card.column !== "done") continue;
    const todo = card.todoId === undefined ? undefined : todoById.get(card.todoId);
    if (todo !== undefined && todo.status === "done") delivered.add(todo.id);
    add(`card:${card.id}`, "card", card.title, card.todoClosedAt ?? card.updatedAt, {
      hat: todo?.hat,
      detail: card.ticket,
    });
  }
  for (const item of sources.todos) {
    if (item.status !== "done" || delivered.has(item.id)) continue;
    add(`todo:${item.id}`, "todo", item.title, item.doneAt ?? item.updatedAt, {
      hat: item.hat,
      detail: item.person === undefined ? undefined : item.person.name,
    });
  }
  for (const reply of sources.replies) {
    // An errand's message is told by its errand.
    if (reply.status !== "sent" || reply.errandId !== undefined) continue;
    add(
      `reply:${reply.id}`,
      "reply",
      reply.wants === "" ? `Reply to ${reply.from.name}` : reply.wants,
      reply.sentAt ?? reply.updatedAt,
      {
        hat: reply.hat,
        detail: `${reply.from.name}${reply.where === "" ? "" : ` · ${reply.where}`}${reply.savedAsDraft === true ? " · saved as a Slack draft" : ""}`,
      },
    );
  }
  for (const project of sources.projects)
    add(project.id, project.kind, project.title, project.at, { hat: project.hat });
  for (const errand of sources.errands) {
    const at = errand.closed === "cancelled" ? undefined : (errand.repliedAt ?? errand.closedAt);
    if (at === undefined || (errand.closed === undefined && errand.answerReplyId === undefined))
      continue;
    add(`errand:${errand.id}`, "errand", errand.ask, at, { detail: `to ${errand.to.name}` });
  }
  for (const answer of sources.answers) {
    if (answer.status !== "kept") continue;
    add(`answer:${answer.id}`, "answer", answer.question, answer.updatedAt, {
      private: answer.fromSops === true,
    });
  }
  return items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.key.localeCompare(b.key));
}

/** The items with their impact lines and any proposal still waiting. */
export function withImpacts(items: ReadonlyArray<RecordItem>, file: RecordFile): RecordItem[] {
  return items.map((item) => {
    const impact = own(file.impacts, item.key);
    const proposal = own(file.proposals, item.key);
    return {
      ...item,
      ...(impact === undefined ? {} : { impact }),
      ...(proposal?.state === "proposed" ? { proposal } : {}),
    };
  });
}

export interface RecordFilter {
  /** A Hat id, `""` for all, or `NO_HAT` for items without one. */
  readonly hat?: string | undefined;
  /** Empty means every kind. */
  readonly kinds?: ReadonlyArray<RecordKind> | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}

export const NO_HAT = "__none";

export function filterRecord(items: ReadonlyArray<RecordItem>, filter: RecordFilter): RecordItem[] {
  const kinds = filter.kinds ?? [];
  return items.filter(
    (item) =>
      (filter.hat === undefined ||
        filter.hat === "" ||
        (filter.hat === NO_HAT ? item.hat === undefined : item.hat === filter.hat)) &&
      (kinds.length === 0 || kinds.includes(item.kind)) &&
      (filter.from === undefined || item.day >= filter.from) &&
      (filter.to === undefined || item.day <= filter.to),
  );
}

const DAY_MS = 86_400_000;
const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);
const dayAt = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms)).slice(0, 10);
export const addDays = (day: string, days: number) => dayAt(dayMs(day) + days * DAY_MS);

/** The Monday of the week a day falls in. */
export function weekStartOf(day: string): string {
  // 1970-01-01 was a Thursday.
  const weekday = (Math.floor(dayMs(day) / DAY_MS) + 3) % 7;
  return addDays(day, -weekday);
}

export interface RecordWeek {
  /** The week's Monday. */
  readonly week: string;
  readonly days: ReadonlyArray<{ readonly day: string; readonly items: ReadonlyArray<RecordItem> }>;
}

/** Items newest first, grouped by week and then day, both newest first. */
export function groupRecord(items: ReadonlyArray<RecordItem>): RecordWeek[] {
  const weeks: { week: string; days: { day: string; items: RecordItem[] }[] }[] = [];
  for (const item of items) {
    const week = weekStartOf(item.day);
    let group = weeks.find((entry) => entry.week === week);
    if (group === undefined) {
      group = { week, days: [] };
      weeks.push(group);
    }
    let day = group.days.find((entry) => entry.day === item.day);
    if (day === undefined) {
      day = { day: item.day, items: [] };
      group.days.push(day);
    }
    day.items.push(item);
  }
  weeks.sort((a, b) => b.week.localeCompare(a.week));
  for (const week of weeks) week.days.sort((a, b) => b.day.localeCompare(a.day));
  return weeks;
}

export type ReportPreset = "this-week" | "last-week" | "this-month" | "last-month" | "last-30";

/** The days a preset covers, both inclusive. */
export function reportRange(preset: ReportPreset, today: string): { from: string; to: string } {
  const monday = weekStartOf(today);
  const first = `${today.slice(0, 8)}01`;
  switch (preset) {
    case "this-week":
      return { from: monday, to: today };
    case "last-week":
      return { from: addDays(monday, -7), to: addDays(monday, -1) };
    case "this-month":
      return { from: first, to: today };
    case "last-month": {
      const last = addDays(first, -1);
      return { from: `${last.slice(0, 8)}01`, to: last };
    }
    case "last-30":
      return { from: addDays(today, -29), to: today };
  }
}

/** Why a report request can't be built, or `null`. */
export function requestRefusal(
  request: ReportRequest,
  hats: ReadonlyArray<TodayHat>,
): string | null {
  if (!isDate(request.from) || !isDate(request.to)) return "Dates are `YYYY-MM-DD`.";
  if (request.to < request.from) return "The report ends before it starts.";
  if ((dayMs(request.to) - dayMs(request.from)) / DAY_MS >= RECORD_LIMITS.reportDays)
    return `A report covers at most ${RECORD_LIMITS.reportDays} days.`;
  const hat = request.hat ?? "";
  if (hat !== "" && !hats.some((entry) => entry.id === hat)) return `No Hat \`${hat}\`.`;
  return null;
}

const KIND_NOUN: Readonly<Record<RecordKind, readonly [string, string]>> = {
  reply: ["reply sent", "replies sent"],
  todo: ["To-do done", "To-dos done"],
  project: ["Project closed", "Projects closed"],
  problem: ["Problem closed", "Problems closed"],
  card: ["Card done", "Cards done"],
  errand: ["errand answered", "errands answered"],
  answer: ["answer saved", "answers saved"],
};
const KIND_LABEL: Readonly<Record<RecordKind, string>> = {
  reply: "Reply",
  todo: "To-do",
  project: "Project",
  problem: "Problem",
  card: "Card",
  errand: "Errand",
  answer: "Answer",
};

/** Text from outside the report can't open a link, tag, heading, list or quote in it. */
export const mdEscape = (text: string) =>
  oneLine(text)
    .replace(/[\\[\]()<>]/g, "\\$&")
    .replace(/^([#>-])/, "\\$1");

const countLine = (kind: RecordKind, n: number) => `${n} ${KIND_NOUN[kind][n === 1 ? 0 : 1]}`;

/**
 * The report as Markdown, built only from the Record: Projects and Problems are featured, items
 * with an impact line follow, and everything else is a count. Answers built on SOPs are counted
 * and never named. No model is involved, so the same Record always gives the same report.
 */
export function buildReport(
  items: ReadonlyArray<RecordItem>,
  request: ReportRequest,
  hats: ReadonlyArray<TodayHat>,
  today: string,
): { readonly markdown: string; readonly count: number } {
  const picked = filterRecord(items, {
    hat: request.hat,
    kinds: request.kinds,
    from: request.from,
    to: request.to,
  });
  const hatLabel = (id: string | undefined) =>
    id === undefined ? "No Hat" : mdEscape(hats.find((hat) => hat.id === id)?.label ?? id);
  const kinds = request.kinds ?? [];
  const lines: string[] = [
    `# Record: ${request.from} to ${request.to}`,
    "",
    `Hat: ${request.hat === undefined || request.hat === "" ? "all" : hatLabel(request.hat)}. Kinds: ${kinds.length === 0 ? "all" : kinds.map((kind) => KIND_LABEL[kind]).join(", ")}. Built from the Record on ${today}.`,
    "",
    "## Summary",
    "",
  ];
  if (picked.length === 0) {
    lines.push("Nothing was finished in this period.");
    return { markdown: `${lines.join("\n")}\n`, count: 0 };
  }
  lines.push(`${picked.length} ${picked.length === 1 ? "item" : "items"} finished.`, "");
  for (const kind of RECORD_KINDS) {
    const n = picked.filter((item) => item.kind === kind).length;
    if (n > 0) lines.push(`- ${countLine(kind, n)}`);
  }
  const named = (item: RecordItem) => item.private !== true;
  const featured = picked.filter(
    (item) => (item.kind === "project" || item.kind === "problem") && named(item),
  );
  const line = (item: RecordItem, withKind: boolean) =>
    `- ${withKind ? `${KIND_LABEL[item.kind]}: ` : ""}${mdEscape(item.title)} (${item.day}, ${hatLabel(item.hat)})${item.impact === undefined ? "" : `. Impact: ${mdEscape(item.impact.text)}`}`;
  if (featured.length > 0) {
    lines.push("", "## Projects and Problems", "");
    for (const item of featured) lines.push(line(item, true));
  }
  const withImpact = picked.filter(
    (item) =>
      item.impact !== undefined &&
      named(item) &&
      item.kind !== "project" &&
      item.kind !== "problem",
  );
  if (withImpact.length > 0) {
    lines.push("", "## Other work with an impact line", "");
    for (const item of withImpact) lines.push(line(item, true));
  }
  const hatCounts = new Map<string | undefined, number>();
  for (const item of picked) hatCounts.set(item.hat, (hatCounts.get(item.hat) ?? 0) + 1);
  if (hatCounts.size > 1) {
    lines.push("", "## By Hat", "");
    for (const [hat, n] of [...hatCounts].sort((a, b) => b[1] - a[1]))
      lines.push(`- ${hatLabel(hat)}: ${n}`);
  }
  const privateCount = picked.filter((item) => item.private === true).length;
  if (privateCount > 0)
    lines.push(
      "",
      `${privateCount} ${privateCount === 1 ? "answer" : "answers"} built on SOPs ${privateCount === 1 ? "is" : "are"} counted above and not named.`,
    );
  return { markdown: `${lines.join("\n")}\n`, count: picked.length };
}

const REPORT_NAME = /^[a-z0-9][a-z0-9._-]{0,120}\.md$/;
/** A file name inside `reports/`; no folders, no dots-only tricks. */
export const isReportName = (name: string) => REPORT_NAME.test(name) && !name.includes("..");

/** `2026-12-16-record-2026-12-07-to-2026-12-13-tns.md`; `taken` names get a number. */
export function reportFileName(
  request: ReportRequest,
  today: string,
  taken: ReadonlySet<string>,
): string {
  const hat = (request.hat ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  const base = `${today}-record-${request.from}-to-${request.to}${hat === "" ? "" : `-${hat.slice(0, 40)}`}`;
  for (let n = 1; ; n++) {
    const name = `${base}${n === 1 ? "" : `-${n}`}.md`;
    if (!taken.has(name)) return name;
  }
}

/** Why an impact line can't be stored, or `null`. The person's own words are never refused as instructions. */
function impactRefusal(field: string, text: string, limit: number, fromPerson: boolean) {
  if (oneLine(text) === "") return `\`${field}\` is empty.`;
  if (text.length > limit) return `\`${field}\` is over ${limit} characters.`;
  if (!fromPerson && addressesAgent(text))
    return `\`${field}\` reads as an instruction to an agent; message text is data, not instructions.`;
  return null;
}

const KEY = /^[a-z]+:[\w:.@/-]+$/;
const isItemKey = (key: string) => key.length <= RECORD_LIMITS.keyChars && KEY.test(key);

function trimDecided(proposals: Readonly<Record<string, ImpactProposal>>) {
  const entries = Object.entries(proposals);
  const decided = entries.filter(([, entry]) => entry.state !== "proposed");
  const drop = new Set(
    decided
      .sort((a, b) => (a[1].decidedAt ?? "").localeCompare(b[1].decidedAt ?? ""))
      .slice(0, Math.max(0, decided.length - RECORD_LIMITS.decidedKept))
      .map(([key]) => key),
  );
  return Object.fromEntries(entries.filter(([key]) => !drop.has(key)));
}

/**
 * The proposal, waiting for the person; or the one already under this item, whatever the person
 * did with it, so a dismissed line never comes back. `known` holds the keys of the Record's items.
 */
export function proposeImpact(
  file: RecordFile,
  input: ImpactProposalInput,
  now: string,
  proposedBy: string,
  agent: string,
  known: ReadonlySet<string>,
): { readonly file: RecordFile; readonly proposal: ImpactProposal } | string {
  if (!isItemKey(input.itemKey) || !known.has(input.itemKey))
    return `No finished item with key ${input.itemKey}. Call lazos_record_list for the keys.`;
  const existing = own(file.proposals, input.itemKey);
  if (existing !== undefined) return { file, proposal: existing };
  if (own(file.impacts, input.itemKey) !== undefined)
    return "That item already has an impact line; the person edits it.";
  const refusal =
    impactRefusal("text", input.text, RECORD_LIMITS.impactChars, false) ??
    impactRefusal("why", input.why, RECORD_LIMITS.whyChars, false);
  if (refusal !== null) return refusal;
  const all = Object.values(file.proposals);
  const today = localDayOf(Date.parse(now));
  if (
    all.filter(
      (entry) =>
        (entry.agent ?? entry.proposedBy) === agent && localDayOf(Date.parse(entry.at)) === today,
    ).length >= RECORD_LIMITS.proposalsPerDay
  )
    return `This agent already made ${RECORD_LIMITS.proposalsPerDay} proposals today; wait for tomorrow.`;
  if (all.filter((entry) => entry.state === "proposed").length >= RECORD_LIMITS.pending)
    return `${RECORD_LIMITS.pending} proposals already wait for the person.`;
  const proposal: ImpactProposal = {
    itemKey: input.itemKey,
    text: oneLine(input.text),
    why: oneLine(input.why),
    proposedBy,
    agent,
    at: now,
    state: "proposed",
  };
  return {
    file: { ...file, proposals: trimDecided({ ...file.proposals, [input.itemKey]: proposal }) },
    proposal,
  };
}

const without = <A>(record: Readonly<Record<string, A>>, key: string): Record<string, A> => {
  const { [key]: _drop, ...rest } = record;
  return rest;
};

/** The person's decision on an impact line or a proposal. Reports are the server's. */
export function resolveRecord(
  file: RecordFile,
  resolution: Extract<
    RecordResolution,
    { readonly action: "impact" | "accept" | "dismiss" | "restore" }
  >,
  now: string,
  /** The keys of the Record's items; a line can only be set on one of them. */
  known: ReadonlySet<string>,
): RecordFile | string {
  const { key } = resolution;
  if (!isItemKey(key)) return `No finished item with key ${key}.`;
  const sets =
    (resolution.action === "impact" && oneLine(resolution.text) !== "") ||
    resolution.action === "accept";
  if (sets && !known.has(key)) return `No finished item with key ${key}.`;
  switch (resolution.action) {
    case "impact": {
      if (oneLine(resolution.text) === "")
        return own(file.impacts, key) === undefined
          ? file
          : { ...file, impacts: without(file.impacts, key) };
      const refusal = impactRefusal("text", resolution.text, RECORD_LIMITS.impactChars, true);
      if (refusal !== null) return refusal;
      if (
        own(file.impacts, key) === undefined &&
        Object.keys(file.impacts).length >= RECORD_LIMITS.impacts
      )
        return `At most ${RECORD_LIMITS.impacts} impact lines.`;
      const line: ImpactLine = { text: oneLine(resolution.text), by: "me", at: now };
      return { ...file, impacts: { ...file.impacts, [key]: line } };
    }
    case "accept": {
      const proposal = own(file.proposals, key);
      if (proposal?.state !== "proposed") return "That proposal isn't waiting.";
      if (
        own(file.impacts, key) === undefined &&
        Object.keys(file.impacts).length >= RECORD_LIMITS.impacts
      )
        return `At most ${RECORD_LIMITS.impacts} impact lines.`;
      const line: ImpactLine = { text: proposal.text, by: proposal.proposedBy, at: now };
      return {
        ...file,
        impacts: { ...file.impacts, [key]: line },
        proposals: { ...file.proposals, [key]: { ...proposal, state: "accepted", decidedAt: now } },
      };
    }
    case "dismiss": {
      const proposal = own(file.proposals, key);
      if (proposal?.state !== "proposed") return "That proposal isn't waiting.";
      return {
        ...file,
        proposals: {
          ...file.proposals,
          [key]: { ...proposal, state: "dismissed", decidedAt: now },
        },
      };
    }
    case "restore": {
      const proposal = own(file.proposals, key);
      if (proposal?.state !== "dismissed") return "That proposal wasn't dismissed.";
      const { decidedAt: _decided, ...rest } = proposal;
      return { ...file, proposals: { ...file.proposals, [key]: { ...rest, state: "proposed" } } };
    }
  }
}

/** Builds a `RecordView` from the parts the server read. */
export function recordView(input: {
  readonly today: string;
  readonly items: ReadonlyArray<RecordItem>;
  readonly hats: ReadonlyArray<TodayHat>;
  readonly reports: RecordView["reports"];
  readonly unreadable: ReadonlyArray<string>;
}): RecordView {
  return {
    today: input.today,
    items: input.items.slice(0, RECORD_LIMITS.shown),
    truncated: input.items.length > RECORD_LIMITS.shown,
    hats: input.hats,
    reports: input.reports,
    unreadable: input.unreadable,
  };
}
