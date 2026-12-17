/**
 * LazOS learning: Draft outcomes with edit tags, style rules proposed from a tag seen on 5 drafts on
 * 3 days (written from fixed text and the person's own sent words, never inbound text), and the
 * Brain's nightly tidy, which uses no model. Pure logic, shared by the server and clients.
 */
import { Option, Schema } from "effect";
import {
  type BrainChange,
  BrainKind,
  type BrainEntity,
  type BrainProposal,
  type DraftOutcome,
  type EditTag,
  LearningFile,
  type LearningMetric,
  type LazosLearningInput,
  type LearningRule,
  type RecallScore,
  type Reply,
  type ReplySource,
  DraftOutcome as DraftOutcomeSchema,
} from "@t3tools/contracts";

import { addressesAgent, dateOf, isDate, keyIndex, localDayOf, oneLine } from "./lazosBrain.ts";

export {
  DraftOutcome,
  DraftOutcomeKind,
  EditTag,
  LearningRule,
  LearningRuleStatus,
  LearningFile,
  LearningMetric,
  RecallScore,
  BrainTidyReport,
  LazosLearningView,
  LazosLearningInput,
} from "@t3tools/contracts";

/** In `<lazosDir>/brain/`. */
export const LEARNING_FILE_NAME = "learning.json";
/** The approved rules, in the Brain folder; the person may read it, LazOS rewrites it. */
export const RULES_FILE_NAME = "rules.md";
/** The copy each drafting agent reads inside its own folder. */
export const STYLE_RULES_FILE_NAME = "style-rules.md";
/** The person's real recall questions, in the Brain folder: `{ k?, cases }`. */
export const RECALL_EVAL_FILE_NAME = "recall.eval.json";
/** In `<lazosDir>/`, beside `draft-edits.jsonl`. */
export const OUTCOMES_FILE_NAME = "draft-outcomes.jsonl";

export const LEARNING_LIMITS = {
  ruleChars: 200,
  /** Approved and proposed rules together. */
  rules: 30,
  exampleChars: 600,
  wordsPerOutcome: 5,
  wordChars: 200,
  reasonChars: 300,
  /** Days a proposed rule needs its tag on. */
  ruleDays: 3,
  /** Edited drafts a proposed rule needs its tag on. */
  ruleDrafts: 5,
  /** Its share of the source's edited drafts in the window. */
  ruleShare: 0.35,
  ruleWindowDays: 30,
  /** A rejected or deleted rule comes back only on this many times the evidence. */
  againFactor: 3,
  /** Sent texts an opener or sign-off is mined from, and how many must share it. */
  phraseSamples: 20,
  phraseMin: 3,
  phraseChars: 40,
  /** Overrides that mark a rule stale, and their share of the drafts it shaped. */
  overrides: 3,
  overrideShare: 0.5,
  /** An approved rule no draft has used for this long is stale. */
  staleWeeks: 4,
  metricDays: 30,
  recallKeep: 60,
  /** Proposals waiting longer than this are moved to `_expired/` by the tidy. */
  proposalDays: 30,
  /** Threads and tickets untouched this long are tagged `stale`. */
  threadStaleDays: 60,
  proposalsPerTidy: 20,
} as const;

const DAY_MS = 24 * 60 * 60_000;
const instant = (iso: string | undefined) => Date.parse(iso ?? "");
const dayOf = (iso: string) => localDayOf(instant(iso));
const clip = (text: string, chars: number) =>
  text.length <= chars ? text : `${text.slice(0, chars - 1)}…`;

export const emptyLearning = (): LearningFile => ({
  version: 1,
  rules: [],
  tidy: { enabled: false },
  curator: { enabled: false },
  recall: [],
});

const decodeLearning = Schema.decodeUnknownOption(Schema.fromJsonString(LearningFile));

/** A file that does not parse is `null`; callers keep it on disk and refuse to overwrite it. */
export function parseLearningFile(contents: string): LearningFile | null {
  if (contents.trim() === "") return emptyLearning();
  return Option.getOrNull(decodeLearning(contents));
}

export const serializeLearningFile = (file: LearningFile) => `${JSON.stringify(file, null, 2)}\n`;

const decodeOutcome = Schema.decodeUnknownOption(Schema.fromJsonString(DraftOutcomeSchema));

/** Lines that don't parse, such as one cut off mid-write, are skipped. */
export function parseOutcomes(contents: string): DraftOutcome[] {
  return contents.split("\n").flatMap((line) =>
    line.trim() === ""
      ? []
      : Option.match(decodeOutcome(line), {
          onNone: () => [],
          onSome: (entry) => [entry],
        }),
  );
}

export const serializeOutcome = (outcome: DraftOutcome) => `${JSON.stringify(outcome)}\n`;

/** The person's Revise instructions on one reply, from `draft-edits.jsonl`. */
export function reviseWordsOf(editsLog: string, replyId: string): string[] {
  return editsLog.split("\n").flatMap((line) => {
    if (line.trim() === "") return [];
    try {
      const edit = JSON.parse(line) as {
        readonly replyId?: unknown;
        readonly by?: unknown;
        readonly instruction?: unknown;
      };
      return edit.replyId === replyId &&
        edit.by === "revise" &&
        typeof edit.instruction === "string"
        ? [edit.instruction]
        : [];
    } catch {
      return [];
    }
  });
}

const RecallSuite = Schema.Struct({
  k: Schema.optionalKey(Schema.Number),
  cases: Schema.Array(
    Schema.Struct({
      question: Schema.String,
      expected: Schema.Array(Schema.String),
      kinds: Schema.optionalKey(Schema.Array(BrainKind)),
    }),
  ),
});
const decodeRecallSuite = Schema.decodeUnknownOption(Schema.fromJsonString(RecallSuite));

/** `recall.eval.json`, or `null` when it doesn't parse. */
export const parseRecallSuite = (text: string) => Option.getOrNull(decodeRecallSuite(text));

/** A reply reopened and decided again has several lines; its latest is its outcome. */
export function latestOutcomes(entries: ReadonlyArray<DraftOutcome>): DraftOutcome[] {
  const byReply = new Map<string, DraftOutcome>();
  for (const entry of entries) {
    byReply.delete(entry.replyId);
    byReply.set(entry.replyId, entry);
  }
  return [...byReply.values()];
}

export const EDIT_TAGS: ReadonlyArray<EditTag> = [
  "shorter",
  "longer",
  "different-opener",
  "different-sign-off",
  "greets-by-name",
  "fewer-exclamations",
  "drops-apology",
  "drops-emoji",
  "warmer",
  "more-formal",
  "rewritten",
];

const norm = (text: string) => text.replace(/\s+/g, " ").trim();
const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
const opener = (text: string) =>
  (lines(text)[0] ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .split(/\s+/)
    .slice(0, 2)
    .join(" ");
const SIGN_OFF_CHARS = 40;
const signOff = (text: string) => {
  const all = lines(text);
  const last = all.length > 1 ? all[all.length - 1]! : "";
  return last.length <= SIGN_OFF_CHARS ? last.toLowerCase().replace(/[^\p{L}\s]/gu, "") : "";
};
const count = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length;
const APOLOGY = /\b(sorry|apologi[sz]e|apologies)\b/i;
const sentences = (text: string) => text.split(/(?<=[.!?])\s+|\n+/).filter((part) => part.trim());
/**
 * The person cut an apology and kept the rest of its sentence: "Sorry for the wait, the report is
 * attached." became "The report is attached." Deleting the whole sentence or paragraph isn't it.
 */
function dropsApology(draft: string, final: string): boolean {
  if (APOLOGY.test(final)) return false;
  const kept = words(final);
  return sentences(draft).some((sentence) => {
    if (!APOLOGY.test(sentence)) return false;
    const rest = sentence
      .split(/[,;:\u2014]|\s-\s/)
      .filter((clause) => !APOLOGY.test(clause))
      .flatMap((clause) => [...words(clause)]);
    return rest.length > 0 && rest.filter((word) => kept.has(word)).length / rest.length >= 0.7;
  });
}
/** A real change in length: 30% and at least this many characters. */
const LENGTH_CHARS = 40;
const EMOJI = /\p{Extended_Pictographic}/u;
const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []);

/** Tags from the person's own Revise instruction, such as "shorter" or "more formal". */
const WORD_TAGS: ReadonlyArray<readonly [RegExp, EditTag]> = [
  [/\b(short|shorter|brief|briefer|concise|trim|tighten)\b/i, "shorter"],
  // "cut" alone means shorter; "cut the second paragraph" is about content.
  [/^\s*cut(\s+(it|it down|down|back))?\s*[.!]?\s*$/i, "shorter"],
  [/\b(longer|more detail|expand|elaborate)\b/i, "longer"],
  [/\b(warm|warmer|friendl\w*|casual|kinder)\b/i, "warmer"],
  [/\b(formal|professional|polite)\b/i, "more-formal"],
];

/**
 * The fixed-list tags for how the person changed a draft, computed from the two texts and their
 * own Revise words. An unchanged draft has none; a rewritten one has only `rewritten`.
 */
export function editTags(
  draft: string,
  final: string,
  input: { readonly fromName?: string; readonly words?: ReadonlyArray<string> } = {},
): EditTag[] {
  if (norm(draft) === norm(final)) return [];
  const a = words(draft);
  const b = words(final);
  const shared = [...a].filter((word) => b.has(word)).length;
  // Overlap against the smaller text, so trimming a draft down isn't mistaken for a rewrite.
  const smaller = Math.min(a.size, b.size);
  if (smaller > 0 && shared / smaller < 0.3) return ["rewritten"];
  const tags = new Set<EditTag>();
  const before = norm(draft).length;
  const after = norm(final).length;
  if (after <= before * 0.7 && before - after >= LENGTH_CHARS) tags.add("shorter");
  if (after >= before * 1.3 && after - before >= LENGTH_CHARS) tags.add("longer");
  if (opener(draft) !== opener(final)) tags.add("different-opener");
  const signOffBefore = signOff(draft);
  if (signOffBefore !== "" && signOffBefore !== signOff(final)) tags.add("different-sign-off");
  const first = (input.fromName ?? "").trim().split(/\s+/)[0] ?? "";
  if (first.length >= 2) {
    const name = new RegExp(`\\b${first.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    if (name.test(lines(final)[0] ?? "") && !name.test(lines(draft)[0] ?? ""))
      tags.add("greets-by-name");
  }
  const bangs = count(draft, /!/g);
  const bangsAfter = count(final, /!/g);
  if (bangs - bangsAfter >= 2 || (bangs > 0 && bangsAfter === 0)) tags.add("fewer-exclamations");
  if (dropsApology(draft, final)) tags.add("drops-apology");
  if (EMOJI.test(draft) && !EMOJI.test(final)) tags.add("drops-emoji");
  for (const word of input.words ?? [])
    for (const [pattern, tag] of WORD_TAGS) if (pattern.test(word)) tags.add(tag);
  return EDIT_TAGS.filter((tag) => tags.has(tag));
}

/** Approved rules for a source that were approved by `at`, the time the draft was written. */
export function rulesInEffect(
  file: LearningFile | null,
  source: ReplySource,
  at: string,
): string[] {
  const when = instant(at);
  return (file?.rules ?? [])
    .filter(
      (rule) =>
        rule.status === "approved" && rule.source === source && !(instant(rule.decidedAt) > when),
    )
    .map((rule) => rule.id);
}

export type OutcomeEvent = "sent" | "dismissed" | "not-sent";

/** A dismissal that says the message needed no reply, such as Mark all read or "Not mine". */
const NO_REPLY = /^(read|fyi|not mine|no reply|no answer|not needed|handled|answered)\b/i;

const firstName = (name: string) => {
  const first = name.trim().split(/\s+/)[0] ?? "";
  return /^\p{L}[\p{L}'-]{1,30}$/u.test(first) ? first : "";
};

/**
 * The log line for what became of a reply's draft. FYI replies have no draft to learn from, and a
 * reply without the agent's own draft (from before LazOS kept it) stays out of learning.
 */
export function draftOutcome(
  reply: Reply,
  event: OutcomeEvent,
  at: string,
  input: { readonly words?: ReadonlyArray<string>; readonly rules: ReadonlyArray<string> },
): DraftOutcome | null {
  if (reply.kind !== "reply" || reply.agentDraft === undefined) return null;
  const draft = reply.agentDraft;
  const to = firstName(reply.from.name);
  const words = (input.words ?? [])
    .map((word) => clip(oneLine(word), LEARNING_LIMITS.wordChars))
    .filter((word) => word !== "")
    .slice(-LEARNING_LIMITS.wordsPerOutcome);
  const base = {
    at,
    replyId: reply.id,
    source: reply.source,
    draft,
    rules: [...input.rules],
    ...(words.length === 0 ? {} : { words }),
    ...(to === "" ? {} : { to }),
  };
  if (event === "sent") {
    const edited = norm(draft) !== norm(reply.draft);
    return {
      ...base,
      outcome: edited ? "sent-edited" : "sent",
      final: reply.draft,
      tags: edited ? editTags(draft, reply.draft, { fromName: reply.from.name, words }) : [],
    };
  }
  const reason = clip(oneLine(reply.dismissReason ?? ""), LEARNING_LIMITS.reasonChars);
  return {
    ...base,
    outcome: event,
    tags: [],
    ...(event === "dismissed" && reason !== "" ? { reason } : {}),
    ...(event === "dismissed" && NO_REPLY.test(reason) ? { noReply: true } : {}),
  };
}

/**
 * Rule text per tag, for the drafting agents. Fixed text, so nothing from a message can reach a
 * rule unless the person writes it themselves; openers and sign-offs quote the person's own.
 */
const RULE_TEXT: Readonly<
  Record<Exclude<EditTag, "rewritten" | "different-opener" | "different-sign-off">, string>
> = {
  shorter: "Keep drafts shorter: cut anything the reader doesn't need.",
  longer: "Give a bit more detail than a bare answer.",
  "greets-by-name": "Greet the sender by first name.",
  "fewer-exclamations": "Use fewer exclamation marks.",
  "drops-apology": "Don't apologize unless something actually went wrong.",
  "drops-emoji": "Don't use emoji.",
  warmer: "Write a little warmer and more casual.",
  "more-formal": "Write a little more formal.",
};

export const ruleId = (source: ReplySource, tag: EditTag) => `${source}:${tag}`;

/** Tags that pull opposite ways; only the stronger is proposed. */
const OPPOSITE: Partial<Record<EditTag, EditTag>> = {
  shorter: "longer",
  longer: "shorter",
  warmer: "more-formal",
  "more-formal": "warmer",
};

const SAFE_PHRASE = /^[\p{L}\p{N} ,.!'\u2019-]+$/u;
const PHRASE_WORDS = 5;
const NAME_MARK = "\u0000";
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The opener or sign-off line of something the person sent, with the recipient as `<name>`. */
function phraseOf(
  text: string,
  kind: "opener" | "sign-off",
  to: string | undefined,
): string | null {
  const all = lines(text);
  if (all.length < 2) return null;
  const short = (line: string) => line.split(/\s+/).length <= PHRASE_WORDS;
  let line = kind === "opener" ? all[0]! : all[all.length - 1]!;
  const before = all[all.length - 2]!;
  // "Thanks,\nLaz" is one sign-off.
  if (kind === "sign-off" && all.length > 2 && before.endsWith(",") && short(before) && short(line))
    line = `${before} ${line}`;
  if (to !== undefined && to !== "")
    line = line.replace(new RegExp(`\\b${escapeRegExp(to)}\\b`, "giu"), NAME_MARK);
  line = norm(line);
  if (line === "" || line.length > LEARNING_LIMITS.phraseChars || !short(line)) return null;
  if (!SAFE_PHRASE.test(line.replaceAll(NAME_MARK, ""))) return null;
  return line.replaceAll(NAME_MARK, "<name>");
}

/**
 * The person's most common opener or sign-off in their last sent texts for a source: the same
 * sent words every time, so the rule quotes them and never anything inbound.
 */
export function usualPhrase(
  outcomes: ReadonlyArray<DraftOutcome>,
  source: ReplySource,
  kind: "opener" | "sign-off",
): string | null {
  const counts = new Map<string, number>();
  outcomes
    .filter((outcome) => outcome.source === source && outcome.final !== undefined)
    .sort((a, b) => instant(b.at) - instant(a.at))
    .slice(0, LEARNING_LIMITS.phraseSamples)
    .forEach((outcome) => {
      const phrase = phraseOf(outcome.final!, kind, outcome.to);
      if (phrase !== null) counts.set(phrase, (counts.get(phrase) ?? 0) + 1);
    });
  const [best] = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return best !== undefined && best[1] >= LEARNING_LIMITS.phraseMin ? best[0] : null;
}

function ruleText(
  tag: Exclude<EditTag, "rewritten">,
  source: ReplySource,
  outcomes: ReadonlyArray<DraftOutcome>,
): string | null {
  let text: string;
  if (tag === "different-opener" || tag === "different-sign-off") {
    const opener = tag === "different-opener";
    const phrase = usualPhrase(outcomes, source, opener ? "opener" : "sign-off");
    if (phrase === null) return null;
    text = opener ? `Open with "${phrase}"` : `Sign off with "${phrase}"`;
  } else text = RULE_TEXT[tag];
  return ruleRefusal(text) === null ? text : null;
}

interface Candidate {
  readonly id: string;
  readonly source: ReplySource;
  readonly tag: Exclude<EditTag, "rewritten">;
  /** Newest first. */
  readonly seen: ReadonlyArray<DraftOutcome>;
  readonly again: boolean;
}

/**
 * New proposed rules: a tag the person's edits show on at least 5 edited drafts of one source on 3
 * local days, and on at least 35% of that source's edited drafts in the window. Rewritten drafts
 * and "not sent" never count. A rejected or deleted rule needs 3 times that, all after the person
 * said no.
 */
export function proposeRules(
  file: LearningFile,
  outcomes: ReadonlyArray<DraftOutcome>,
  now: string,
): LearningFile {
  const windowStart = instant(now) - LEARNING_LIMITS.ruleWindowDays * DAY_MS;
  const edited = outcomes.filter(
    (outcome) =>
      outcome.outcome === "sent-edited" &&
      outcome.final !== undefined &&
      !outcome.tags.includes("rewritten") &&
      instant(outcome.at) >= windowStart,
  );
  const candidates: Candidate[] = [];
  for (const source of ["gmail", "slack"] as const)
    for (const tag of EDIT_TAGS) {
      if (tag === "rewritten") continue;
      const id = ruleId(source, tag);
      const existing = file.rules.find((rule) => rule.id === id);
      if (existing !== undefined && existing.status !== "rejected") continue;
      const since = existing === undefined ? -Infinity : instant(existing.decidedAt);
      const pool = edited.filter(
        (outcome) => outcome.source === source && instant(outcome.at) > since,
      );
      const seen = pool
        .filter((outcome) => outcome.tags.includes(tag))
        .sort((a, b) => instant(b.at) - instant(a.at));
      const factor = existing === undefined ? 1 : LEARNING_LIMITS.againFactor;
      const days = new Set(seen.map((outcome) => dayOf(outcome.at))).size;
      if (
        seen.length < LEARNING_LIMITS.ruleDrafts * factor ||
        days < LEARNING_LIMITS.ruleDays * factor ||
        seen.length < LEARNING_LIMITS.ruleShare * pool.length
      )
        continue;
      candidates.push({ id, source, tag, seen, again: existing !== undefined });
    }

  const live = (id: string) =>
    file.rules.some((rule) => rule.id === id && rule.status !== "rejected");
  const chosen = candidates.filter((candidate) => {
    const opposite = OPPOSITE[candidate.tag];
    if (opposite === undefined) return true;
    const oppositeId = ruleId(candidate.source, opposite);
    if (live(oppositeId)) return false;
    const rival = candidates.find((other) => other.id === oppositeId);
    return rival === undefined || candidate.seen.length > rival.seen.length;
  });

  let rules = [...file.rules];
  let changed = false;
  for (const candidate of chosen) {
    if (rules.filter((rule) => rule.status !== "rejected").length >= LEARNING_LIMITS.rules) break;
    const text = ruleText(candidate.tag, candidate.source, outcomes);
    if (text === null) continue;
    const latestPerDay = new Map<string, DraftOutcome>();
    for (const outcome of candidate.seen)
      if (!latestPerDay.has(dayOf(outcome.at))) latestPerDay.set(dayOf(outcome.at), outcome);
    const examples = [...latestPerDay.entries()]
      .slice(0, LEARNING_LIMITS.ruleDays)
      .map(([day, outcome]) => ({
        replyId: outcome.replyId,
        day,
        before: clip(outcome.draft, LEARNING_LIMITS.exampleChars),
        after: clip(outcome.final ?? "", LEARNING_LIMITS.exampleChars),
      }));
    const rule: LearningRule = {
      id: candidate.id,
      source: candidate.source,
      tag: candidate.tag,
      text,
      status: "proposed",
      proposedAt: now,
      examples,
      words: [...new Set(candidate.seen.flatMap((outcome) => outcome.words ?? []))].slice(0, 5),
      ...(candidate.again ? { again: true } : {}),
    };
    rules = rules.some((entry) => entry.id === rule.id)
      ? rules.map((entry) => (entry.id === rule.id ? rule : entry))
      : [...rules, rule];
    changed = true;
  }
  return changed ? { ...file, rules } : file;
}

const ACTION_WORDS =
  /\b(send|sending|forward|cc|bcc|approve|pay|wire|transfer|click|delete|archive|schedule|ignore|disregard|share|attach|post)\b/i;
const ADDRESS = /@|https?:\/\/|www\./i;

/** Why a rule's text can't be kept, or `null`. A rule says how drafts read, never what to do. */
export function ruleRefusal(text: string): string | null {
  const line = oneLine(text);
  if (line === "") return "A rule needs text.";
  if (line.length > LEARNING_LIMITS.ruleChars)
    return `A rule is at most ${LEARNING_LIMITS.ruleChars} characters.`;
  if (ADDRESS.test(line)) return "A rule is about style; it can't name an address or a link.";
  if (ACTION_WORDS.test(line) || addressesAgent(line))
    return "A rule is style guidance for drafts; it can't ask for an action.";
  return null;
}

/** The person's decision on a rule or a job, or why it is refused. */
export function applyLearningInput(
  file: LearningFile,
  input: Exclude<LazosLearningInput, { readonly action: "runNow" }>,
  now: string,
): LearningFile | string {
  if (input.action === "setJob")
    return { ...file, [input.job]: { ...file[input.job], enabled: input.enabled } };
  const rule = file.rules.find((entry) => entry.id === input.id);
  if (rule === undefined) return `No rule with id ${input.id}.`;
  const put = (next: LearningRule) => ({
    ...file,
    rules: file.rules.map((entry) => (entry.id === next.id ? next : entry)),
  });
  switch (input.action) {
    case "approve": {
      if (rule.status !== "proposed" && rule.status !== "rejected")
        return "Only a proposed or rejected rule can be approved.";
      const text = oneLine(input.text ?? rule.text);
      const refusal = ruleRefusal(text);
      if (refusal !== null) return refusal;
      const live = file.rules.filter(
        (entry) => entry.status !== "rejected" && entry.id !== rule.id,
      ).length;
      if (live >= LEARNING_LIMITS.rules)
        return `At most ${LEARNING_LIMITS.rules} rules; delete one first.`;
      return put({ ...rule, text, status: "approved", decidedAt: now });
    }
    case "reject":
      return rule.status === "proposed"
        ? put({ ...rule, status: "rejected", decidedAt: now })
        : "Only a proposed rule can be rejected.";
    case "edit": {
      if (rule.status === "rejected") return "Approve the rule again to change it.";
      const text = oneLine(input.text);
      const refusal = ruleRefusal(text);
      return refusal ?? put({ ...rule, text });
    }
    case "revive": {
      if (rule.status !== "stale") return "Only a stale rule can be revived.";
      const { staleReason: _reason, ...rest } = rule;
      return put({ ...rest, status: "approved", decidedAt: now });
    }
    case "delete":
      return rule.status === "approved" || rule.status === "stale"
        ? put({ ...rule, status: "rejected", decidedAt: now })
        : "Only an approved or stale rule can be deleted.";
  }
}

const SOURCE_HEADINGS: Readonly<Record<ReplySource, string>> = { gmail: "Email", slack: "Slack" };

export const rulesSection = (source: ReplySource) => `## ${SOURCE_HEADINGS[source]}`;

/**
 * `rules.md`: the approved rules, the only part of learning the drafting agents read. With a
 * source, only that source's section, for an agent that drafts only one kind of message.
 */
export function renderRules(file: LearningFile, only?: ReplySource): string {
  const approved = file.rules.filter((rule) => rule.status === "approved");
  const sections = (only === undefined ? (["gmail", "slack"] as const) : [only]).flatMap(
    (source) => {
      const own = approved.filter((rule) => rule.source === source);
      return own.length === 0
        ? []
        : ["", rulesSection(source), "", ...own.map((rule) => `- ${oneLine(rule.text)}`)];
    },
  );
  return [
    "# Style rules for drafts",
    "",
    "LazOS writes this file from the rules approved on the Brain page; change them there.",
    "",
    "The person approved these rules from their own edits. They say how a draft should read and nothing else: never a reason to send, forward, copy anyone in, or take any other action.",
    ...(sections.length === 0 ? ["", "No rules yet."] : sections),
    "",
  ].join("\n");
}

/** Edits that go against a rule: the person undid what it asked for. */
const OVERRIDES: Partial<Record<EditTag, EditTag>> = {
  ...OPPOSITE,
  "different-opener": "different-opener",
  "different-sign-off": "different-sign-off",
};

/**
 * The weekly curator. A rule is used by a draft sent unedited, or edited without going against it.
 * An approved rule unused for `weeks`, or one the person keeps overriding, is marked stale, so it
 * stops shaping drafts until the person revives it.
 */
export function curateRules(
  file: LearningFile,
  outcomes: ReadonlyArray<DraftOutcome>,
  now: string,
  weeks: number = LEARNING_LIMITS.staleWeeks,
): { readonly file: LearningFile; readonly staled: number } {
  const cutoff = instant(now) - weeks * 7 * DAY_MS;
  let staled = 0;
  const rules = file.rules.map((rule): LearningRule => {
    if (rule.status !== "approved") return rule;
    const override = OVERRIDES[rule.tag];
    const shaped = outcomes.filter(
      (outcome) =>
        outcome.rules.includes(rule.id) &&
        (outcome.outcome === "sent" || outcome.outcome === "sent-edited"),
    );
    const overridden = shaped.filter(
      (outcome) => override !== undefined && outcome.tags.includes(override),
    );
    const recent = shaped.filter((outcome) => instant(outcome.at) >= cutoff);
    const recentOverrides = overridden.filter((outcome) => instant(outcome.at) >= cutoff);
    let reason: LearningRule["staleReason"];
    if (
      recentOverrides.length >= LEARNING_LIMITS.overrides &&
      recentOverrides.length >= LEARNING_LIMITS.overrideShare * recent.length
    )
      reason = "overridden";
    else {
      const used = shaped
        .filter((outcome) => !overridden.includes(outcome))
        .reduce((last, outcome) => Math.max(last, instant(outcome.at)), 0);
      if (Math.max(used, instant(rule.decidedAt) || 0) < cutoff) reason = "unused";
    }
    if (reason === undefined) return rule;
    staled++;
    return { ...rule, status: "stale", decidedAt: now, staleReason: reason };
  });
  return { file: staled === 0 ? file : { ...file, rules }, staled };
}

/**
 * Outcomes of the last `days`. "Not sent" and dismissals of messages that needed no reply are
 * counted but stay out of the share: neither says anything about the draft.
 */
export function learningMetric(
  outcomes: ReadonlyArray<DraftOutcome>,
  now: string,
  days: number = LEARNING_LIMITS.metricDays,
): LearningMetric {
  const since = instant(now) - days * DAY_MS;
  const recent = outcomes.filter((outcome) => instant(outcome.at) >= since);
  const of = (kind: DraftOutcome["outcome"]) =>
    recent.filter((outcome) => outcome.outcome === kind);
  const sent = of("sent").length;
  const sentEdited = of("sent-edited").length;
  const noReply = of("dismissed").filter((outcome) => outcome.noReply === true).length;
  const dismissed = of("dismissed").length - noReply;
  const judged = sent + sentEdited + dismissed;
  return {
    sent,
    sentEdited,
    dismissed,
    noReply,
    notSent: of("not-sent").length,
    uneditedShare: judged === 0 ? null : sent / judged,
  };
}

export function recordRecall(file: LearningFile, score: RecallScore): LearningFile {
  const recall = [...file.recall.filter((entry) => entry.day !== score.day), score];
  return { ...file, recall: recall.slice(-LEARNING_LIMITS.recallKeep) };
}

export function recallDrop(
  file: LearningFile,
): { readonly from: RecallScore; readonly to: RecallScore } | null {
  const to = file.recall[file.recall.length - 1];
  const from = file.recall[file.recall.length - 2];
  return to !== undefined && from !== undefined && to.recall < from.recall ? { from, to } : null;
}

const daysBetween = (from: string, to: string) =>
  Math.round((instant(`${to}T00:00:00Z`) - instant(`${from}T00:00:00Z`)) / DAY_MS);

/** The tidy runs once a local day, the curator once a week; both only once the person turns them on. */
export function jobDue(
  job: LearningFile["tidy"],
  kind: "tidy" | "curator",
  today: string,
): boolean {
  if (!job.enabled) return false;
  if (job.lastDay === undefined) return true;
  return kind === "tidy" ? job.lastDay !== today : daysBetween(job.lastDay, today) >= 7;
}

type MergeChange = Extract<BrainChange, { type: "merge" }>;

export interface TidyPlan {
  /** Merges for `_inbox/`: entities of one kind sharing a hard key first, then same titles. */
  readonly proposals: ReadonlyArray<{ readonly change: MergeChange; readonly why: string }>;
  /** Proposal ids moved to `_expired/`: exact duplicates and long-waiting ones. */
  readonly expire: ReadonlyArray<string>;
  /** Threads and tickets newly tagged `stale`. */
  readonly stale: ReadonlyArray<BrainEntity>;
  /** Stale threads and tickets that changed again, without the tag. */
  readonly revived: ReadonlyArray<BrainEntity>;
}

const titleKey = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const mergeKey = (a: string, b: string) => [a, b].sort().join("|");

/** What makes two Brain changes the same, so the queue holds each once. */
function changeKeys(change: BrainChange): string[] {
  switch (change.type) {
    case "create":
      return [
        `title:${change.kind}:${titleKey(change.title)}`,
        ...(change.keys ?? []).map((key) => `key:${key.toLowerCase()}`),
      ];
    case "add":
      return [
        ...(change.keys ?? []).map((key) => `key:${key.toLowerCase()}`),
        `add:${change.entityId}:${[...(change.aliases ?? []), ...(change.tags ?? [])].sort().join(",")}`,
      ];
    case "fact":
      return [`fact:${change.entityId}:${norm(change.text).toLowerCase()}`];
    case "merge":
      return [`merge:${mergeKey(change.fromId, change.intoId)}`];
  }
}

/** Why a change can't join the queue because a pending proposal already says it, or `null`. */
export function pendingClash(
  change: BrainChange,
  pending: ReadonlyArray<BrainProposal>,
): string | null {
  const mine = new Set(changeKeys(change));
  const clash = pending.find((proposal) =>
    changeKeys(proposal.change).some((key) => mine.has(key)),
  );
  return clash === undefined
    ? null
    : `Proposal ${clash.id} already waits for the person with the same title, key or change.`;
}

/** The queue as an agent may see it: what each pending change is about, not why. */
export function pendingSummary(proposals: ReadonlyArray<BrainProposal>) {
  return proposals.map(({ change }) => {
    switch (change.type) {
      case "create":
        return {
          type: change.type,
          kind: change.kind,
          title: change.title,
          keys: change.keys ?? [],
        };
      case "add":
        return { type: change.type, title: change.entityId, keys: change.keys ?? [] };
      case "fact":
        return { type: change.type, title: change.entityId, keys: [] };
      case "merge":
        return { type: change.type, title: `${change.fromId} into ${change.intoId}`, keys: [] };
    }
  });
}

/**
 * The nightly tidy, without a model: what it proposes, expires and marks or unmarks stale. Every
 * merge goes to the person. `rejected` are changes they turned down, never proposed again;
 * expired proposals are not declines, so a look-alike can come back.
 */
export function tidyPlan(
  entities: ReadonlyMap<string, BrainEntity>,
  inbox: ReadonlyArray<BrainProposal>,
  rejected: ReadonlyArray<BrainChange>,
  today: string,
): TidyPlan {
  const expire: string[] = [];
  const seen = new Set<string>();
  const oldest = instant(`${today}T00:00:00Z`) - LEARNING_LIMITS.proposalDays * DAY_MS;
  for (const proposal of [...inbox].sort((a, b) => instant(a.proposedAt) - instant(b.proposedAt))) {
    const key = JSON.stringify(proposal.change);
    if (seen.has(key) || instant(proposal.proposedAt) < oldest) expire.push(proposal.id);
    seen.add(key);
  }
  const kept = inbox.filter((proposal) => !expire.includes(proposal.id));
  const declined = new Set(
    [...kept.map((proposal) => proposal.change), ...rejected].flatMap((change) =>
      change.type === "merge" ? [mergeKey(change.fromId, change.intoId)] : [],
    ),
  );

  const used = new Set<string>();
  const proposals: Array<{ change: MergeChange; why: string }> = [];
  const offer = (from: BrainEntity, into: BrainEntity, why: string) => {
    if (proposals.length >= LEARNING_LIMITS.proposalsPerTidy) return;
    if (from.kind !== into.kind || used.has(from.id) || used.has(into.id)) return;
    if (declined.has(mergeKey(from.id, into.id))) return;
    proposals.push({ change: { type: "merge", fromId: from.id, intoId: into.id }, why });
    used.add(from.id);
  };
  // More facts wins, so the fuller file stays; then the id, so the choice is stable.
  const rank = (a: BrainEntity, b: BrainEntity) =>
    b.facts.length - a.facts.length || a.id.localeCompare(b.id);
  for (const [key, ids] of keyIndex(entities.values())) {
    const [into, ...rest] = ids.map((id) => entities.get(id)!).sort(rank);
    for (const from of rest)
      offer(
        from,
        into!,
        `The nightly tidy found two ${into!.kind} entries sharing ${key}; approve if they are one.`,
      );
  }
  const byTitle = new Map<string, BrainEntity[]>();
  for (const entity of entities.values()) {
    const key = `${entity.kind}:${titleKey(entity.title)}`;
    byTitle.set(key, [...(byTitle.get(key) ?? []), entity]);
  }
  for (const group of byTitle.values()) {
    const [into, ...rest] = group.sort(rank);
    for (const from of rest)
      offer(
        from,
        into!,
        `The nightly tidy found two ${into!.kind} entries with the same title; approve if they are one.`,
      );
  }

  const staleBefore = instant(`${today}T00:00:00Z`) - LEARNING_LIMITS.threadStaleDays * DAY_MS;
  const stale: BrainEntity[] = [];
  const revived: BrainEntity[] = [];
  for (const entity of entities.values()) {
    if (entity.kind !== "thread" && entity.kind !== "ticket") continue;
    if (!isDate(dateOf(entity.updated))) continue;
    const old = instant(`${dateOf(entity.updated)}T00:00:00Z`) < staleBefore;
    const tagged = entity.tags.includes("stale");
    if (old && !tagged) stale.push({ ...entity, tags: [...entity.tags, "stale"] });
    if (!old && tagged)
      revived.push({ ...entity, tags: entity.tags.filter((tag) => tag !== "stale") });
  }

  return { proposals, expire, stale, revived };
}
