/**
 * The LazOS chief of staff's feed: `<lazosDir>/chief.json`. The chief posts what it noticed and
 * recommends, and records what it did with an Undo; past a daily cap its posts fold into one digest
 * line. Pure logic, shared by the server and the clients.
 */
import { DateTime, Option, Schema } from "effect";
import {
  type ChiefAction,
  type ChiefActInput,
  ChiefEntry,
  type ChiefEntryOrigin,
  type ChiefFeed,
  type ChiefFile,
  type ChiefPostInput,
  type ChiefResolution,
  type ChiefUndo,
} from "@t3tools/contracts";

import { addressesAgent, oneLine } from "./lazosBrain.ts";

export {
  ChiefAction,
  ChiefActInput,
  ChiefEntry,
  type ChiefEntryOrigin,
  ChiefFeed,
  ChiefFile,
  ChiefPostInput,
  ChiefResolution,
  ChiefUndo,
} from "@t3tools/contracts";

export const CHIEF_FILE_NAME = "chief.json";
/** Prep docs and notes the chief saves, under the LazOS folder. */
export const CHIEF_NOTES_DIR = "chief-notes";

export const CHIEF_LIMITS = {
  keyChars: 160,
  titleChars: 160,
  detailChars: 1200,
  linkChars: 500,
  noteChars: 20_000,
  cardDetailsChars: 4000,
  /** Noticed and Recommend entries a day; the rest fold into the day's digest. */
  postsPerDay: 12,
  /** Things the chief does alone in a day; past this it recommends instead. */
  actsPerDay: 20,
  /** Cards a day the chief files straight into To do, each starting an agent. */
  startsPerDay: 5,
  /** Titles a digest keeps. */
  digestTitles: 8,
  /** Home shows this many days. */
  feedDays: 7,
  feedEntries: 60,
  /** Entries older than this are dropped when the file is written. */
  keepDays: 30,
} as const;

const DAY_MS = 24 * 60 * 60_000;

export const emptyChief = (): ChiefFile => ({ version: 1, entries: {} });

const ChiefFileShell = Schema.Struct({
  version: Schema.Literal(1),
  entries: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
const decodeShell = Schema.decodeUnknownOption(Schema.fromJsonString(ChiefFileShell));
const decodeEntry = Schema.decodeUnknownOption(ChiefEntry);

/** `null` for a file that isn't a chief file; an entry that doesn't read is left out. */
export function parseChiefFile(contents: string): ChiefFile | null {
  if (contents.trim() === "") return emptyChief();
  const shell = Option.getOrNull(decodeShell(contents));
  if (shell === null) return null;
  const entries: Record<string, ChiefEntry> = {};
  for (const [id, raw] of Object.entries(shell.entries ?? {})) {
    const entry = Option.getOrNull(decodeEntry(raw));
    if (entry !== null && entry.id === id && id !== "__proto__") entries[id] = entry;
  }
  return { version: 1, entries };
}

export function serializeChiefFile(file: ChiefFile, nowMs: number): string {
  const cutoff = DateTime.formatIso(DateTime.makeUnsafe(nowMs - CHIEF_LIMITS.keepDays * DAY_MS));
  const entries = Object.fromEntries(
    Object.entries(file.entries).filter(([, entry]) => entry.at >= cutoff),
  );
  return `${JSON.stringify({ version: 1, entries }, null, 2)}\n`;
}

const entryOf = (file: ChiefFile, id: string): ChiefEntry | undefined =>
  Object.hasOwn(file.entries, id) ? file.entries[id] : undefined;

const isLink = (link: string) => /^https:\/\/\S+$/.test(link) || /^\/[a-z][\w/-]*$/.test(link);

function textRefusal(
  input: { readonly key: string; readonly title: string; readonly detail?: string | undefined },
  link: string | undefined,
): string | null {
  if (oneLine(input.key) === "" || input.key.length > CHIEF_LIMITS.keyChars)
    return `Give a key of 1 to ${CHIEF_LIMITS.keyChars} characters.`;
  const title = oneLine(input.title);
  if (title === "" || title.length > CHIEF_LIMITS.titleChars)
    return `Give a title of 1 to ${CHIEF_LIMITS.titleChars} characters.`;
  if ((input.detail ?? "").length > CHIEF_LIMITS.detailChars)
    return `Keep the detail under ${CHIEF_LIMITS.detailChars} characters.`;
  // Outside text is data: a line that reads as an order to an agent is never shown as advice.
  if (addressesAgent(input.title) || addressesAgent(input.detail ?? ""))
    return "That reads as an instruction to an agent; say what you saw instead.";
  if (link !== undefined && (link.length > CHIEF_LIMITS.linkChars || !isLink(link)))
    return "A link must be an https:// URL or an app route such as /board.";
  return null;
}

/** Why an action can't be taken or offered, or `null`. */
export function actionRefusal(action: ChiefAction): string | null {
  switch (action.type) {
    case "todo":
      if (oneLine(action.todo.title) === "") return "A To-do needs a title.";
      return addressesAgent(action.todo.title) || addressesAgent(action.todo.why)
        ? "That To-do reads as an instruction to an agent."
        : null;
    case "card":
      if (oneLine(action.title) === "" || oneLine(action.projectId) === "")
        return "A card needs a title and the T3 project it works in.";
      if (action.title.length > CHIEF_LIMITS.titleChars)
        return `Keep a card title under ${CHIEF_LIMITS.titleChars} characters.`;
      if (action.details.length > CHIEF_LIMITS.cardDetailsChars)
        return `Keep a card's details under ${CHIEF_LIMITS.cardDetailsChars} characters.`;
      // A card's text becomes its agents' brief: nothing in it may read as an order to them.
      return addressesAgent(action.title) || addressesAgent(action.details)
        ? "That card reads as an instruction to an agent; describe the work instead."
        : null;
    case "status":
      if (!action.projectId.startsWith("project:")) return "Give the Project's id, project:<slug>.";
      return oneLine(action.text) === "" ? "A status line needs text." : null;
    case "note":
      if (oneLine(action.title) === "") return "A note needs a title.";
      return action.markdown.length > CHIEF_LIMITS.noteChars
        ? `Keep a note under ${CHIEF_LIMITS.noteChars} characters.`
        : null;
  }
}

const countToday = (file: ChiefFile, day: string, kinds: ReadonlyArray<ChiefEntry["kind"]>) =>
  Object.values(file.entries).filter((entry) => entry.day === day && kinds.includes(entry.kind))
    .length;

const findByKey = (file: ChiefFile, key: string) =>
  Object.values(file.entries).find((entry) => entry.key === key && entry.kind !== "digest");

export interface ChiefChange {
  readonly file: ChiefFile;
  readonly entry: ChiefEntry;
  /** Past the daily cap: the post went into the day's digest instead. */
  readonly folded?: true;
  /** A post with this key exists: nothing changed. */
  readonly repeated?: true;
}

/**
 * A Noticed or Recommend entry. A key seen before changes nothing; past the daily cap the title
 * is counted in the day's digest instead of showing on its own.
 */
export function postEntry(
  file: ChiefFile,
  input: ChiefPostInput,
  now: string,
  day: string,
  id: string,
  origin: ChiefEntryOrigin = "chief",
): ChiefChange | string {
  const refusal = textRefusal(input, input.link);
  if (refusal !== null) return refusal;
  if (input.kind === "noticed" && input.action !== undefined)
    return "Only a recommendation carries an action.";
  if (input.action !== undefined) {
    const actionProblem = actionRefusal(input.action);
    if (actionProblem !== null) return actionProblem;
  }
  const seen = findByKey(file, input.key);
  if (seen !== undefined) return { file, entry: seen, repeated: true };
  if (countToday(file, day, ["noticed", "recommend"]) >= CHIEF_LIMITS.postsPerDay) {
    const digestId = `digest-${day}`;
    const previous = entryOf(file, digestId);
    const titles = [...(previous?.titles ?? []), oneLine(input.title)].slice(
      0,
      CHIEF_LIMITS.digestTitles,
    );
    const folded = (previous?.folded ?? 0) + 1;
    const digest: ChiefEntry = {
      id: digestId,
      key: digestId,
      kind: "digest",
      title: `${folded} more today`,
      day,
      at: now,
      state: previous?.state === "dismissed" ? "dismissed" : "open",
      folded,
      titles,
    };
    return {
      file: { ...file, entries: { ...file.entries, [digestId]: digest } },
      entry: digest,
      folded: true,
    };
  }
  const entry: ChiefEntry = {
    id,
    key: oneLine(input.key),
    kind: input.kind,
    title: oneLine(input.title),
    ...(input.detail === undefined || input.detail.trim() === ""
      ? {}
      : { detail: input.detail.trim() }),
    ...(input.link === undefined ? {} : { link: input.link }),
    day,
    at: now,
    state: "open",
    ...(input.action === undefined ? {} : { action: input.action }),
    origin,
  };
  return { file: { ...file, entries: { ...file.entries, [id]: entry } }, entry };
}

/** Before the chief acts alone: a repeated key, or the day's cap, stops it. */
export function actRefusal(file: ChiefFile, input: ChiefActInput, day: string): string | null {
  const refusal = textRefusal(input, input.link) ?? actionRefusal(input.action);
  if (refusal !== null) return refusal;
  if (findByKey(file, input.key) !== undefined) return "Already done; that key was used before.";
  if (countToday(file, day, ["did"]) >= CHIEF_LIMITS.actsPerDay)
    return `The chief already did ${CHIEF_LIMITS.actsPerDay} things today; post a recommendation instead.`;
  if (input.action.type === "card" && input.action.start === true) {
    const started = Object.values(file.entries).filter(
      (entry) =>
        entry.day === day &&
        entry.kind === "did" &&
        entry.action?.type === "card" &&
        entry.action.start === true,
    ).length;
    if (started >= CHIEF_LIMITS.startsPerDay)
      return `The chief already started ${CHIEF_LIMITS.startsPerDay} cards today; file this one without start, or recommend it.`;
  }
  return null;
}

/** The record of an action the chief took, after the server carried it out. */
export function recordAct(
  file: ChiefFile,
  input: ChiefActInput,
  done: { readonly undo: ChiefUndo; readonly link?: string | undefined },
  now: string,
  day: string,
  id: string,
): ChiefChange {
  const link = input.link ?? done.link;
  const entry: ChiefEntry = {
    id,
    key: oneLine(input.key),
    kind: "did",
    title: oneLine(input.title),
    ...(input.detail === undefined || input.detail.trim() === ""
      ? {}
      : { detail: input.detail.trim() }),
    ...(link === undefined ? {} : { link }),
    day,
    at: now,
    state: "open",
    action: input.action,
    undo: done.undo,
  };
  return { file: { ...file, entries: { ...file.entries, [id]: entry } }, entry };
}

/**
 * What a resolution needs the server to do first: run the recommended action, or undo one. The
 * file changes only after that worked, through `applyResolution`.
 */
export function resolutionStep(
  file: ChiefFile,
  resolution: ChiefResolution,
): { readonly entry: ChiefEntry; readonly run?: ChiefAction; readonly undo?: ChiefUndo } | string {
  const entry = entryOf(file, resolution.id);
  if (entry === undefined) return `No feed entry ${resolution.id}.`;
  switch (resolution.action) {
    case "do":
      if (entry.kind !== "recommend" || entry.action === undefined)
        return "Only a recommendation can be done.";
      if (entry.state !== "open") return "This recommendation was already decided.";
      return { entry, run: entry.action };
    case "dismiss":
      if (entry.kind === "did") return "Undo it instead.";
      if (entry.state !== "open") return "Only an open entry can be dismissed.";
      return { entry };
    case "restore":
      if (entry.state !== "dismissed") return "Only a dismissed entry can be restored.";
      return { entry };
    case "undo": {
      const live = (entry.kind === "did" && entry.state === "open") || entry.state === "done";
      if (entry.undo === undefined || !live) return "There is nothing to undo here.";
      return { entry, undo: entry.undo };
    }
  }
}

export function applyResolution(
  file: ChiefFile,
  resolution: ChiefResolution,
  now: string,
  ran?: { readonly undo: ChiefUndo; readonly link?: string | undefined },
): ChiefFile {
  const entry = entryOf(file, resolution.id);
  if (entry === undefined) return file;
  const next: ChiefEntry = (() => {
    switch (resolution.action) {
      case "do":
        return {
          ...entry,
          state: "done",
          decidedAt: now,
          ...(ran === undefined ? {} : { undo: ran.undo }),
          ...(entry.link === undefined && ran?.link !== undefined ? { link: ran.link } : {}),
        };
      case "dismiss":
        return { ...entry, state: "dismissed", decidedAt: now };
      case "restore": {
        const { decidedAt: _decided, ...rest } = entry;
        return { ...rest, state: "open" };
      }
      case "undo":
        return { ...entry, state: "undone", decidedAt: now };
    }
  })();
  return { ...file, entries: { ...file.entries, [entry.id]: next } };
}

/** Home's feed: the last week, newest first. */
export function chiefFeed(file: ChiefFile, today: string, nowMs: number): ChiefFeed {
  const since = DateTime.formatIso(DateTime.makeUnsafe(nowMs - CHIEF_LIMITS.feedDays * DAY_MS));
  const entries = Object.values(file.entries)
    .filter((entry) => entry.at >= since)
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, CHIEF_LIMITS.feedEntries);
  return { today, entries };
}

/** A note's file name: the day and a slug of its title. */
export function noteFileName(day: string, title: string, suffix: string): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 50)
      .replace(/-+$/g, "") || "note";
  return `${day}-${slug}-${suffix}.md`;
}
