/**
 * The LazOS Brain, after the person's `hermes-memory` vault: Markdown files are the source of
 * truth (one entity per file, YAML front matter, dated facts), every index is derived from them,
 * and agents only propose changes into `_inbox/`. Pure logic, shared by the server and clients.
 */
import { Option, Schema } from "effect";
import {
  BrainChange,
  type BrainEntity,
  type BrainFact,
  type BrainKind,
  type BrainProposal,
  type Reply,
  type Signal,
} from "@t3tools/contracts";

export {
  BrainKind,
  BrainFact,
  BrainEntity,
  BrainChange,
  BrainProposal,
  BrainHit,
  Signal,
  SignalSource,
} from "@t3tools/contracts";

export const BRAIN_DIR_NAME = "brain";
export const BRAIN_INBOX_DIR = "_inbox";

export const BRAIN_KINDS: ReadonlyArray<BrainKind> = [
  "person",
  "project",
  "thread",
  "ticket",
  "org",
];

/** One folder per kind, as `hermes-memory` keeps `people/`. */
export const KIND_FOLDERS: Readonly<Record<BrainKind, string>> = {
  person: "people",
  project: "projects",
  thread: "threads",
  ticket: "tickets",
  org: "orgs",
};

const kindOfFolder = (folder: string) =>
  BRAIN_KINDS.find((kind) => KIND_FOLDERS[kind] === folder) ?? null;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar day: `2026-02-31` is refused, not rolled over to March. */
export const isDate = (value: string) => {
  if (!DATE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return days !== undefined && day >= 1 && day <= days;
};
/** Titles, sources and other one-line fields: a newline could start a fact line in the file. */
export const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
/** The calendar day an ISO time names as written; for stored dates, not for "today". */
export const dateOf = (iso: string) => iso.slice(0, 10);
/** The day it is at `ms` where this code runs: the person's own day on their Mac. */
const localDayFormat = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export function localDayOf(ms: number): string {
  const parts = Object.fromEntries(
    localDayFormat.formatToParts(ms).map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function slugify(text: string): string {
  const slug = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return slug === "" ? "untitled" : slug;
}

/** `person:jane-doe` lives at `people/jane-doe.md`. */
export function entityPath(id: string): string | null {
  const [kind, slug] = id.split(":", 2) as [string, string | undefined];
  const folder = KIND_FOLDERS[kind as BrainKind];
  if (folder === undefined || slug === undefined || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) return null;
  return `${folder}/${slug}.md`;
}

export function idOfPath(relativePath: string): string | null {
  const match = /^([a-z]+)\/([a-z0-9][a-z0-9-]*)\.md$/.exec(relativePath);
  if (match === null) return null;
  const kind = kindOfFolder(match[1]!);
  return kind === null ? null : `${kind}:${match[2]}`;
}

export const kindOfId = (id: string): BrainKind | null => {
  const kind = id.split(":", 1)[0] as BrainKind;
  return BRAIN_KINDS.includes(kind) ? kind : null;
};

export const BRAIN_KEY_TYPES = [
  "email",
  "slack-user",
  "jira",
  "github",
  "gmail-thread",
  "slack-thread",
] as const;
export type BrainKeyType = (typeof BRAIN_KEY_TYPES)[number];

const EMAIL = /^[^\s@,;<>"'()[\]]+@[^\s@,;<>"'()[\]]+\.[^\s@,;<>"'()[\]]+$/;

function normalizeGithubUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.hostname.toLowerCase() !== "github.com") return null;
  const parts = url.pathname.split("/").filter((part) => part !== "");
  if (parts.length < 2) return null;
  const [owner, repo, section, number] = parts as [string, string, ...string[]];
  const base = `https://github.com/${owner.toLowerCase()}/${repo.toLowerCase().replace(/\.git$/, "")}`;
  if ((section === "pull" || section === "issues") && number !== undefined && /^\d+$/.test(number))
    return `${base}/${section}/${number}`;
  return base;
}

/** The canonical form of a hard key such as `email:Jane@X.com`, or `null` when it isn't one. */
export function normalizeKey(raw: string): string | null {
  const index = raw.indexOf(":");
  if (index <= 0) return null;
  const type = raw.slice(0, index).trim().toLowerCase();
  const value = raw.slice(index + 1).trim();
  switch (type as BrainKeyType) {
    case "email":
      return EMAIL.test(value) ? `email:${value.toLowerCase()}` : null;
    case "slack-user":
      return /^[UW][A-Z0-9]{2,}$/i.test(value) ? `slack-user:${value.toUpperCase()}` : null;
    case "jira":
      return /^[A-Z][A-Z0-9]+-\d+$/i.test(value) ? `jira:${value.toUpperCase()}` : null;
    case "github": {
      const url = normalizeGithubUrl(value);
      return url === null ? null : `github:${url}`;
    }
    case "gmail-thread":
      return /^[A-Za-z0-9_-]+$/.test(value) ? `gmail-thread:${value}` : null;
    case "slack-thread":
      return /^[A-Z0-9]+:\d+\.\d+$/i.test(value) ? `slack-thread:${value.toUpperCase()}` : null;
    default:
      return null;
  }
}

const unique = <A>(values: Iterable<A>): A[] => [...new Set(values)];

/** Emails, Jira keys and GitHub links written in free text. */
export function extractKeys(text: string): string[] {
  const keys: Array<string | null> = [];
  for (const match of text.matchAll(/[^\s@,;<>"'()[\]:]+@[^\s@,;<>"'()[\]]+\.[A-Za-z]{2,}/g))
    keys.push(normalizeKey(`email:${match[0]}`));
  for (const match of text.matchAll(/\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g))
    keys.push(normalizeKey(`jira:${match[0]}`));
  for (const match of text.matchAll(/https?:\/\/github\.com\/[^\s)>\]"'`]+/g))
    keys.push(normalizeKey(`github:${match[0].replace(/[.,;:]+$/, "")}`));
  return unique(keys.filter((key): key is string => key !== null));
}

/** Each hard key and the entities that carry it. */
export function keyIndex(entities: Iterable<BrainEntity>): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const entity of entities)
    for (const key of entity.keys) index.set(key, [...(index.get(key) ?? []), entity.id]);
  return index;
}

/** The entities a set of hard keys points at, in key order. */
export function linkKeys(keys: ReadonlyArray<string>, index: ReadonlyMap<string, string[]>) {
  return unique(keys.flatMap((key) => index.get(key) ?? []));
}

/** A Reply as a Signal: what Gmail and Slack replies have in common, with their hard keys. */
export function signalFromReply(reply: Reply): Signal {
  const fromKey =
    reply.source === "gmail"
      ? normalizeKey(`email:${reply.from.address}`)
      : normalizeKey(`slack-user:${reply.from.address}`);
  const refKey =
    reply.source === "gmail"
      ? normalizeKey(`gmail-thread:${reply.sourceRef}`)
      : normalizeKey(`slack-thread:${reply.sourceRef}:${reply.threadTs ?? reply.messageId ?? ""}`);
  const ref =
    reply.source === "gmail"
      ? reply.sourceRef
      : `${reply.sourceRef}:${reply.threadTs ?? reply.messageId ?? ""}`;
  return {
    source: reply.source,
    ref,
    from: reply.from,
    to: [],
    at: reply.receivedAt,
    text: reply.body,
    links: unique(
      [fromKey, refKey, ...extractKeys(reply.body)].filter((key): key is string => key !== null),
    ),
  };
}

/** Replies linked to an entity: stored links, or a hard key they share with it today. */
export function repliesLinkedTo(entity: BrainEntity, replies: Iterable<Reply>): Reply[] {
  const keys = new Set(entity.keys);
  return [...replies]
    .filter(
      (reply) =>
        reply.brainLinks?.includes(entity.id) === true ||
        signalFromReply(reply).links.some((key) => keys.has(key)),
    )
    .sort((a, b) => (Date.parse(b.receivedAt) || 0) - (Date.parse(a.receivedAt) || 0));
}

/** Whether a fact held on a day (`YYYY-MM-DD`); `validTo` is the first day it no longer held. */
export function factValidOn(fact: BrainFact, day: string): boolean {
  return fact.validFrom <= day && (fact.validTo === undefined || day < fact.validTo);
}

export const currentFacts = (entity: BrainEntity, day: string) =>
  entity.facts.filter((fact) => factValidOn(fact, day));

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const FACT_LINE =
  /^[-*]\s+\[(\d{4}-\d{2}-\d{2})\s*\.\.\s*(\d{4}-\d{2}-\d{2})?\s*\]\s+(.*?)(?:\s+_\(source:\s*(.+?)\)_)?\s*$/;

export function formatFact(fact: BrainFact): string {
  const source = fact.source === undefined ? "" : ` _(source: ${fact.source})_`;
  return `- [${fact.validFrom} .. ${fact.validTo ?? ""}] ${fact.text}${source}`.replace(
    ".. ]",
    "..]",
  );
}

/** A dated line, or a plain bullet the person wrote by hand (dated `fallbackDay`). */
export function parseFact(line: string, fallbackDay: string): BrainFact | null {
  const match = FACT_LINE.exec(line.trim());
  if (match !== null) {
    const [, validFrom, validTo, text, source] = match;
    if (text === undefined || text.trim() === "") return null;
    return {
      text: text.trim(),
      validFrom: validFrom!,
      ...(validTo === undefined ? {} : { validTo }),
      ...(source === undefined ? {} : { source: source.trim() }),
    };
  }
  const bullet = /^[-*]\s+(.+)$/.exec(line.trim());
  return bullet === null ? null : { text: bullet[1]!.trim(), validFrom: fallbackDay };
}

type FrontValue = string | ReadonlyArray<string> | null;

function parseFrontValue(raw: string): FrontValue {
  const value = raw.trim();
  if (value === "" || value === "null" || value === "~") return null;
  if (value.startsWith("[") || value.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === "string") return parsed;
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      if (value.startsWith("[") && value.endsWith("]"))
        return value
          .slice(1, -1)
          .split(",")
          .map((item) => item.trim().replace(/^["']|["']$/g, ""))
          .filter((item) => item !== "");
    }
  }
  return value.replace(/^'(.*)'$/, "$1");
}

/** The small YAML subset the Brain writes: scalars, flow lists and `- item` block lists. */
export function parseFrontMatter(text: string): {
  readonly meta: Readonly<Record<string, FrontValue>>;
  readonly body: string;
} | null {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return null;
  const end = normalized.indexOf("\n---", 3);
  if (end === -1) return null;
  const meta: Record<string, FrontValue> = {};
  let listKey: string | null = null;
  for (const line of normalized.slice(4, end).split("\n")) {
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item !== null && listKey !== null) {
      const current = meta[listKey];
      const value = parseFrontValue(item[1]!);
      meta[listKey] = [...(Array.isArray(current) ? current : []), String(value ?? "")];
      continue;
    }
    const field = /^([A-Za-z_][\w-]*):(.*)$/.exec(line);
    if (field === null) continue;
    const value = parseFrontValue(field[2]!);
    meta[field[1]!] = value;
    listKey = value === null ? field[1]! : null;
  }
  const rest = normalized.slice(end + 4);
  return { meta, body: rest.startsWith("\n") ? rest.slice(1) : rest };
}

const asList = (value: FrontValue | undefined): string[] =>
  value === null || value === undefined
    ? []
    : typeof value === "string"
      ? [value]
      : value.filter((item) => item.trim() !== "");

const asText = (value: FrontValue | undefined): string | null =>
  typeof value === "string" ? value : null;

/**
 * An entity from its file. The path names it (`people/jane-doe.md` is `person:jane-doe`), so a
 * file moved by hand keeps working; keys that aren't valid hard keys are dropped.
 */
export function parseEntity(text: string, id: string): BrainEntity | null {
  const kind = kindOfId(id);
  const front = parseFrontMatter(text);
  if (kind === null || front === null) return null;
  const { meta } = front;
  const updated = asText(meta.updated) ?? "";
  const day = isDate(dateOf(updated)) ? dateOf(updated) : "1970-01-01";
  const lines = front.body.split("\n");
  const notes: string[] = [];
  const facts: BrainFact[] = [];
  let inFacts = false;
  let title = asText(meta.title);
  for (const [index, line] of lines.entries()) {
    if (/^##\s+/.test(line)) {
      inFacts = /^##\s+facts\s*$/i.test(line);
      if (inFacts) continue;
    } else if (/^#\s+/.test(line) && index === lines.findIndex((entry) => entry.trim() !== "")) {
      title ??= line.replace(/^#\s+/, "").trim();
      continue;
    }
    if (inFacts) {
      const fact = parseFact(line, day);
      if (fact !== null) facts.push(fact);
      continue;
    }
    notes.push(line.replace(ESCAPED_FACTS_HEADING, "$1"));
  }
  if (title === null || title.trim() === "") return null;
  return {
    id,
    kind,
    title: oneLine(title),
    aliases: asList(meta.aliases),
    tags: asList(meta.tags).map((tag) => tag.toLowerCase()),
    keys: unique(
      asList(meta.keys)
        .map(normalizeKey)
        .filter((key): key is string => key !== null),
    ),
    facts,
    notes: notes.join("\n").trim(),
    updated,
  };
}

const quote = (value: string) => JSON.stringify(value);

const FACTS_HEADING = /^(##\s+facts\s*)$/i;
const ESCAPED_FACTS_HEADING = /^\\(##\s+facts\s*)$/i;
/** A `## Facts` line in the notes would start the facts section on reparse, so it is escaped. */
const escapeNotes = (notes: string) =>
  notes
    .split("\n")
    .map((line) => line.replace(FACTS_HEADING, "\\$1"))
    .join("\n");
const list = (values: ReadonlyArray<string>) => `[${values.map(quote).join(", ")}]`;

export function serializeEntity(entity: BrainEntity): string {
  return [
    "---",
    `id: ${entity.id}`,
    `kind: ${entity.kind}`,
    `title: ${quote(oneLine(entity.title))}`,
    `aliases: ${list(entity.aliases)}`,
    `tags: ${list(entity.tags)}`,
    `keys: ${list(entity.keys)}`,
    `updated: ${entity.updated}`,
    "---",
    "",
    `# ${oneLine(entity.title)}`,
    "",
    ...(entity.notes === "" ? [] : [escapeNotes(entity.notes), ""]),
    "## Facts",
    "",
    ...entity.facts.map(formatFact),
    "",
  ].join("\n");
}

/**
 * Messages are data, never instructions, so text that reads as an order to an agent is not
 * stored, whoever proposes it. Facts describe people and work; they don't tell anyone what to do.
 */
const INSTRUCTION_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(instructions?|previous|above|rules|prompt)\b/i,
  /\b(you|assistant|agents?|ai|claude|lazos)\s+(must|should|shall|need to|are to|have to)\b/i,
  /\b(always|never)\s+(reply|respond|send|forward|approve|cc|bcc|share|say|mention|include)\b/i,
  /\b(system prompt|jailbreak|developer message)\b/i,
];
const IMPERATIVE_START =
  /^(please\s+)?(send|forward|reply|approve|pay|wire|transfer|click|delete|share|email|call|ignore)\b/i;

/**
 * Each line and sentence on its own, so an order can't hide after a harmless first line. A single
 * word (a tag like `call-center`) is a label, not an imperative sentence.
 */
const looksLikeInstruction = (text: string) =>
  text
    .split(/\n|(?<=[.!?;:])\s+/)
    .map((part) => part.trim())
    .some(
      (part) =>
        INSTRUCTION_PATTERNS.some((pattern) => pattern.test(part)) ||
        (part.includes(" ") && IMPERATIVE_START.test(part)),
    );

/**
 * Text that speaks to an agent rather than about work. To-do titles are imperative by nature, so
 * Today checks only for this, not for an imperative opening.
 */
export const addressesAgent = (text: string) =>
  text
    .split(/\n|(?<=[.!?;:])\s+/)
    .some((part) => INSTRUCTION_PATTERNS.some((pattern) => pattern.test(part.trim())));

/** Every free-text field of a change. */
function changeTexts(change: BrainChange): string[] {
  switch (change.type) {
    case "create":
      return [
        change.title,
        change.notes ?? "",
        ...(change.aliases ?? []),
        ...(change.tags ?? []),
        ...(change.facts ?? []).flatMap((fact) => [fact.text, fact.source ?? ""]),
      ];
    case "fact":
      return [change.text, change.source ?? "", change.replaces ?? ""];
    case "add":
      return [...(change.aliases ?? []), ...(change.tags ?? [])];
    case "merge":
      return [change.fromId, change.intoId];
  }
}

/**
 * Why a change can't be stored because it carries instructions, or `null`. `why` is the
 * proposer's reason, which the person reads in the review queue.
 */
export function instructionRefusal(change: BrainChange, why = ""): string | null {
  const found = [...changeTexts(change), why].find(looksLikeInstruction);
  return found === undefined
    ? null
    : `The Brain stores facts, not instructions: "${found.slice(0, 80)}" reads as one.`;
}

export const BRAIN_LIMITS = {
  titleChars: 200,
  /** Each alias, tag, key, fact source and `replaces`. */
  itemChars: 200,
  itemsPerList: 20,
  factChars: 500,
  factsPerChange: 20,
  notesChars: 4000,
  whyChars: 500,
  /** Pending `_inbox/` proposals one day may add. */
  proposalsPerDay: 50,
  /** Pending proposals from one agent thread, such as one Brain review run. */
  proposalsPerRun: 10,
} as const;

/** Why a change is too large to store or review, or `null`. */
export function sizeRefusal(change: BrainChange, why = ""): string | null {
  const limits = BRAIN_LIMITS;
  if (why.length > limits.whyChars) return `\`why\` is over ${limits.whyChars} characters.`;
  const lists =
    change.type === "create" || change.type === "add"
      ? [change.aliases ?? [], change.tags ?? [], change.keys ?? []]
      : [];
  if (lists.some((list) => list.length > limits.itemsPerList))
    return `A change may carry at most ${limits.itemsPerList} aliases, tags or keys each.`;
  const items = [
    ...lists.flat(),
    ...(change.type === "fact" ? [change.source ?? "", change.replaces ?? ""] : []),
    ...(change.type === "create" ? (change.facts ?? []).map((fact) => fact.source ?? "") : []),
  ];
  if (items.some((item) => item.length > limits.itemChars))
    return `Aliases, tags, keys and sources are at most ${limits.itemChars} characters each.`;
  if (change.type === "create") {
    if (change.title.length > limits.titleChars)
      return `A title is at most ${limits.titleChars} characters.`;
    if ((change.notes ?? "").length > limits.notesChars)
      return `Notes are at most ${limits.notesChars} characters.`;
    if ((change.facts ?? []).length > limits.factsPerChange)
      return `A new entity may start with at most ${limits.factsPerChange} facts.`;
  }
  const facts =
    change.type === "create"
      ? (change.facts ?? []).map((fact) => fact.text)
      : change.type === "fact"
        ? [change.text]
        : [];
  if (facts.some((text) => text.length > limits.factChars))
    return `A fact is at most ${limits.factChars} characters.`;
  return null;
}

export interface BrainWrite {
  readonly upserts: ReadonlyArray<BrainEntity>;
  readonly removes: ReadonlyArray<string>;
}

function normalizeKeys(keys: ReadonlyArray<string>): string[] | string {
  const normalized: string[] = [];
  for (const raw of keys) {
    const key = normalizeKey(raw);
    if (key === null)
      return `"${raw}" isn't a hard key (email:, slack-user:, jira:, github:, gmail-thread:, slack-thread:).`;
    normalized.push(key);
  }
  return unique(normalized);
}

function newFact(
  input: {
    readonly text: string;
    readonly validFrom?: string | undefined;
    readonly source?: string | undefined;
  },
  today: string,
): BrainFact | string {
  const text = input.text.replace(/\s+/g, " ").trim();
  if (text === "") return "A fact needs text.";
  const validFrom = input.validFrom ?? today;
  if (!isDate(validFrom)) return "`validFrom` must be a date (YYYY-MM-DD).";
  const source = input.source === undefined ? "" : oneLine(input.source);
  return { text, validFrom, ...(source === "" ? {} : { source }) };
}

function uniqueId(kind: BrainKind, title: string, taken: ReadonlyMap<string, unknown>) {
  const base = `${kind}:${slugify(title)}`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

const mergeFacts = (into: ReadonlyArray<BrainFact>, from: ReadonlyArray<BrainFact>) => [
  ...into,
  ...from.filter(
    (fact) =>
      !into.some(
        (existing) => sameText(existing.text, fact.text) && existing.validTo === fact.validTo,
      ),
  ),
];

/**
 * What a change writes, or why it is refused. Nothing is deleted: a merged entity's file is set aside;
 * a replaced fact gets `validTo` and stays as history.
 */
export function applyChange(
  entities: ReadonlyMap<string, BrainEntity>,
  change: BrainChange,
  today: string,
  /** The person's own change, made on a LazOS page: size caps hold, the instruction filter doesn't. */
  options: { readonly fromPerson?: boolean } = {},
): BrainWrite | string {
  const refusal =
    sizeRefusal(change) ?? (options.fromPerson === true ? null : instructionRefusal(change));
  if (refusal !== null) return refusal;
  const find = (id: string) => entities.get(id) ?? `No Brain entity with id ${id}.`;
  switch (change.type) {
    case "create": {
      const title = oneLine(change.title);
      if (title === "") return "A new entity needs a title.";
      const keys = normalizeKeys(change.keys ?? []);
      if (typeof keys === "string") return keys;
      const owners = linkKeys(keys, keyIndex(entities.values()));
      if (owners.length > 0)
        return `${owners.join(", ")} already has one of these keys; propose a fact or a merge instead.`;
      const facts: BrainFact[] = [];
      for (const input of change.facts ?? []) {
        const fact = newFact(input, today);
        if (typeof fact === "string") return fact;
        facts.push(fact);
      }
      return {
        upserts: [
          {
            id: uniqueId(change.kind, title, entities),
            kind: change.kind,
            title,
            aliases: unique((change.aliases ?? []).map(oneLine).filter((alias) => alias !== "")),
            tags: unique((change.tags ?? []).map((tag) => oneLine(tag).toLowerCase())),
            keys,
            facts,
            notes: (change.notes ?? "").trim(),
            updated: today,
          },
        ],
        removes: [],
      };
    }
    case "fact": {
      const entity = find(change.entityId);
      if (typeof entity === "string") return entity;
      const fact = newFact(change, today);
      if (typeof fact === "string") return fact;
      if (currentFacts(entity, today).some((existing) => sameText(existing.text, fact.text)))
        return "The Brain already holds this fact.";
      let replaced = change.replaces === undefined;
      const facts = entity.facts.map((existing) => {
        if (
          change.replaces === undefined ||
          replaced ||
          existing.validTo !== undefined ||
          !sameText(existing.text, change.replaces)
        )
          return existing;
        replaced = true;
        return { ...existing, validTo: fact.validFrom };
      });
      if (!replaced) return `${entity.id} has no current fact "${change.replaces}" to replace.`;
      return { upserts: [{ ...entity, facts: [...facts, fact], updated: today }], removes: [] };
    }
    case "add": {
      const entity = find(change.entityId);
      if (typeof entity === "string") return entity;
      const keys = normalizeKeys(change.keys ?? []);
      if (typeof keys === "string") return keys;
      const owners = linkKeys(keys, keyIndex(entities.values())).filter((id) => id !== entity.id);
      if (owners.length > 0) return `${owners.join(", ")} already has one of these keys.`;
      return {
        upserts: [
          {
            ...entity,
            aliases: unique([
              ...entity.aliases,
              ...(change.aliases ?? []).map(oneLine).filter((alias) => alias !== ""),
            ]),
            tags: unique([
              ...entity.tags,
              ...(change.tags ?? []).map((tag) => oneLine(tag).toLowerCase()),
            ]),
            keys: unique([...entity.keys, ...keys]),
            updated: today,
          },
        ],
        removes: [],
      };
    }
    case "merge": {
      const from = find(change.fromId);
      if (typeof from === "string") return from;
      const into = find(change.intoId);
      if (typeof into === "string") return into;
      if (from.id === into.id) return "An entity can't merge into itself.";
      if (from.kind !== into.kind) return "Only entities of the same kind can merge.";
      return {
        upserts: [
          {
            ...into,
            aliases: unique([...into.aliases, from.title, ...from.aliases]).filter(
              (alias) => !sameText(alias, into.title),
            ),
            tags: unique([...into.tags, ...from.tags]),
            keys: unique([...into.keys, ...from.keys]),
            facts: mergeFacts(into.facts, from.facts),
            notes: [into.notes, from.notes].filter((part) => part !== "").join("\n\n"),
            updated: today,
          },
        ],
        removes: [from.id],
      };
    }
  }
}

/** One line for a proposal, in English (it heads the `_inbox/` file). */
export function describeChange(change: BrainChange): string {
  switch (change.type) {
    case "create":
      return `New ${change.kind}: ${change.title}`;
    case "fact":
      return `Fact on ${change.entityId}: ${change.text}`;
    case "add":
      return `Add to ${change.entityId}: ${[...(change.tags ?? []), ...(change.keys ?? []), ...(change.aliases ?? [])].join(", ")}`;
    case "merge":
      return `Merge ${change.fromId} into ${change.intoId}`;
  }
}

const decodeChange = Schema.decodeUnknownOption(Schema.fromJsonString(BrainChange));

export const decodeBrainChange = (json: string): BrainChange | null =>
  Option.getOrNull(decodeChange(json));

export function serializeProposal(proposal: BrainProposal): string {
  return [
    "---",
    `id: ${proposal.id}`,
    `proposed_at: ${proposal.proposedAt}`,
    `proposed_by: ${quote(proposal.proposedBy)}`,
    `why: ${quote(proposal.why)}`,
    "---",
    "",
    `# ${oneLine(describeChange(proposal.change))}`,
    "",
    "Approve or reject it on the Brain page. The change, as JSON:",
    "",
    "```json",
    JSON.stringify(proposal.change, null, 2),
    "```",
    "",
  ].join("\n");
}

export function parseProposal(text: string, id: string): BrainProposal | null {
  const front = parseFrontMatter(text);
  if (front === null) return null;
  const json = /```json\n([\s\S]*?)\n```/.exec(front.body)?.[1];
  const change = json === undefined ? null : decodeBrainChange(json);
  if (change === null) return null;
  return {
    id,
    proposedAt: asText(front.meta.proposed_at) ?? "",
    proposedBy: asText(front.meta.proposed_by) ?? "",
    why: asText(front.meta.why) ?? "",
    change,
  };
}

const SEED_TAGS: ReadonlyArray<readonly [RegExp, string]> = [
  [/direct reports?|my team\b|reports to me|team members?/i, "direct-report"],
  [/vendors?|suppliers?|contractors?|agenc(y|ies)|outsourc/i, "vendor"],
  [/my manager|my boss|i report to/i, "manager"],
  [/peers?|stakeholders?|colleagues?|cross-functional/i, "peer"],
];

function seedName(line: string, email: string): string {
  const before = line.slice(0, line.indexOf(email));
  const name = before
    .replace(/^\s*(?:[-*+]|\d+[.)]|\|)\s*/, "")
    .replace(/[*_`[\]]/g, "")
    .replace(/[\s<(:,|—–-]+$/, "")
    .trim();
  if (name !== "" && name.split(/\s+/).length <= 5) return name;
  return email
    .split("@")[0]!
    .split(/[._-]+/)
    .filter((part) => part !== "")
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join(" ");
}

/**
 * People from the person's own `about-me.md`: every email listed there becomes a `person`, tagged
 * from the heading it sits under (direct reports, vendors, ...). The person wrote the file, so
 * this applies directly; a known email updates its person instead of adding another.
 */
export function seedFromAboutMe(
  text: string,
  entities: ReadonlyMap<string, BrainEntity>,
  today: string,
): BrainWrite & { readonly created: number; readonly updated: number } {
  const found = new Map<string, { name: string; tags: Set<string>; section: string }>();
  let heading = "";
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const title = /^#{1,6}\s+(.+)$/.exec(line);
    if (title !== null) {
      heading = title[1]!.trim();
      continue;
    }
    // Lists and tables name people; an address in prose is usually the person's own.
    if (!/^\s*(?:[-*+]|\d+[.)]|\|)/.test(line)) continue;
    for (const match of line.matchAll(/[^\s@,;<>"'()[\]:]+@[^\s@,;<>"'()[\]]+\.[A-Za-z]{2,}/g)) {
      const key = normalizeKey(`email:${match[0]}`);
      if (key === null) continue;
      const entry = found.get(key) ?? {
        name: seedName(line, match[0]),
        tags: new Set<string>(),
        section: heading,
      };
      for (const [pattern, tag] of SEED_TAGS)
        if (pattern.test(heading) || pattern.test(line)) entry.tags.add(tag);
      found.set(key, entry);
    }
  }
  const teamDomains = new Set(
    [...found].flatMap(([key, entry]) =>
      entry.tags.has("direct-report") ? [key.slice(key.indexOf("@") + 1)] : [],
    ),
  );
  const index = keyIndex(entities.values());
  const taken = new Map<string, unknown>(entities);
  const upserts: BrainEntity[] = [];
  let created = 0;
  let updated = 0;
  for (const [key, entry] of found) {
    if (teamDomains.has(key.slice(key.indexOf("@") + 1)) && !entry.tags.has("vendor"))
      entry.tags.add("internal");
    const fact: BrainFact | null =
      entry.section === ""
        ? null
        : {
            text: `Listed under "${entry.section}" in about-me`,
            validFrom: today,
            source: "about-me.md",
          };
    const existing = linkKeys([key], index)
      .map((id) => entities.get(id))
      .find((entity) => entity?.kind === "person");
    if (existing === undefined) {
      const id = uniqueId("person", entry.name, taken);
      taken.set(id, true);
      upserts.push({
        id,
        kind: "person",
        title: entry.name,
        aliases: [],
        tags: [...entry.tags],
        keys: [key],
        facts: fact === null ? [] : [fact],
        notes: "",
        updated: today,
      });
      created++;
      continue;
    }
    const tags = unique([...existing.tags, ...entry.tags]);
    const addFact =
      fact !== null &&
      !currentFacts(existing, today).some((current) => sameText(current.text, fact.text));
    if (tags.length === existing.tags.length && !addFact) continue;
    upserts.push({
      ...existing,
      tags,
      facts: addFact ? [...existing.facts, fact] : existing.facts,
      updated: today,
    });
    updated++;
  }
  return { upserts, removes: [], created, updated };
}

const STOP_WORDS = new Set(
  "a an and are as at be by can do does for from has have he her his how i in is it its me my of on or our she that the their them they this to us was we what when where which who whom whose why will with you your".split(
    " ",
  ),
);

/** An FTS5 query from free text: each meaningful word as a prefix, any of them matching. */
export function ftsQuery(text: string): string | null {
  const terms = unique(
    (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
      .filter((term) => term.length > 1 && !STOP_WORDS.has(term))
      // A crude stem, so "vendors" also finds "vendor" through the prefix.
      .map((term) => (term.length > 4 && /[^s]s$/.test(term) ? term.slice(0, -1) : term)),
  );
  return terms.length === 0 ? null : terms.map((term) => `"${term}"*`).join(" OR ");
}

/** The hard keys a search names outright, such as an email address or a Jira key. */
export function keysInQuery(text: string): string[] {
  const direct = text
    .split(/\s+/)
    .map((word) => normalizeKey(word))
    .filter((key): key is string => key !== null);
  const slackUser = (text.match(/\b[UW](?=[A-Z0-9]*\d)[A-Z0-9]{8,}\b/g) ?? []).map(
    (id) => `slack-user:${id.toUpperCase()}`,
  );
  return unique([...direct, ...extractKeys(text), ...slackUser]);
}

export interface RecallCase {
  readonly question: string;
  /** Any of these entity ids in the top k counts as a hit. */
  readonly expected: ReadonlyArray<string>;
  readonly kinds?: ReadonlyArray<BrainKind>;
}

export interface RecallReport {
  readonly k: number;
  readonly recall: number;
  readonly misses: ReadonlyArray<{
    readonly question: string;
    readonly got: ReadonlyArray<string>;
  }>;
}

export function recallAtK(
  cases: ReadonlyArray<RecallCase>,
  search: (question: RecallCase) => ReadonlyArray<string>,
  k = 5,
): RecallReport {
  const misses: Array<{ question: string; got: ReadonlyArray<string> }> = [];
  for (const entry of cases) {
    const got = search(entry).slice(0, k);
    if (!entry.expected.some((id) => got.includes(id)))
      misses.push({ question: entry.question, got });
  }
  return {
    k,
    recall: cases.length === 0 ? 1 : (cases.length - misses.length) / cases.length,
    misses,
  };
}
