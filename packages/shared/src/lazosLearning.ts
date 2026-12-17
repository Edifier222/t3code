/**
 * LazOS learning: Draft outcomes with edit tags, style rules proposed from a tag seen on 3 drafts on
 * 3 days (written from fixed text and the person's words, never message text), and the Brain's
 * nightly tidy, which uses no model. Pure logic, shared by the server and clients.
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
  /** An approved rule no draft has used for this long is stale. */
  staleWeeks: 4,
  metricDays: 30,
  recallKeep: 60,
  /** Proposals waiting longer than this are set aside by the tidy. */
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
const EMOJI = /\p{Extended_Pictographic}/u;
const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []);

/** Tags from the person's own Revise instruction, such as "shorter" or "more formal". */
const WORD_TAGS: ReadonlyArray<readonly [RegExp, EditTag]> = [
  [/\b(short|shorter|brief|briefer|concise|trim|tighten|cut)\b/i, "shorter"],
  [/\b(longer|more detail|expand|elaborate)\b/i, "longer"],
  [/\b(warm|warmer|friendl\w*|casual|kinder)\b/i, "warmer"],
  [/\b(formal|professional|polite)\b/i, "more-formal"],
];

/**
 * The fixed-list tags for how the person changed a draft, computed from the two texts and their
 * own Revise words. An unchanged draft has none.
 */
export function editTags(
  draft: string,
  final: string,
  input: { readonly fromName?: string; readonly words?: ReadonlyArray<string> } = {},
): EditTag[] {
  if (norm(draft) === norm(final)) return [];
  const tags = new Set<EditTag>();
  const before = norm(draft).length;
  const after = norm(final).length;
  if (after <= before * 0.8) tags.add("shorter");
  if (after >= before * 1.25) tags.add("longer");
  if (opener(draft) !== opener(final)) tags.add("different-opener");
  const signOffBefore = signOff(draft);
  const signOffAfter = signOff(final);
  if (signOffBefore !== signOffAfter && (signOffBefore !== "" || signOffAfter !== ""))
    tags.add("different-sign-off");
  const first = (input.fromName ?? "").trim().split(/\s+/)[0] ?? "";
  if (first.length >= 2) {
    const name = new RegExp(`\\b${first.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    if (name.test(lines(final)[0] ?? "") && !name.test(lines(draft)[0] ?? ""))
      tags.add("greets-by-name");
  }
  if (count(final, /!/g) < count(draft, /!/g)) tags.add("fewer-exclamations");
  if (APOLOGY.test(draft) && !APOLOGY.test(final)) tags.add("drops-apology");
  if (EMOJI.test(draft) && !EMOJI.test(final)) tags.add("drops-emoji");
  for (const word of input.words ?? [])
    for (const [pattern, tag] of WORD_TAGS) if (pattern.test(word)) tags.add(tag);
  const a = words(draft);
  const b = words(final);
  const shared = [...a].filter((word) => b.has(word)).length;
  // Overlap against the smaller text, so trimming a draft down isn't mistaken for a rewrite.
  const smaller = Math.min(a.size, b.size);
  if (smaller > 0 && shared / smaller < 0.3) tags.add("rewritten");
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

/** The log line for what became of a reply's draft; FYI replies have no draft to learn from. */
export function draftOutcome(
  reply: Reply,
  event: OutcomeEvent,
  at: string,
  input: { readonly words?: ReadonlyArray<string>; readonly rules: ReadonlyArray<string> },
): DraftOutcome | null {
  if (reply.kind !== "reply") return null;
  const draft = reply.agentDraft ?? reply.previousDraft ?? reply.draft;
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
  };
}

/**
 * Rule text per tag, for the drafting agents. Fixed text, so nothing from a message can reach a
 * rule unless the person writes it themselves.
 */
const RULE_TEXT: Readonly<Record<Exclude<EditTag, "rewritten">, string>> = {
  shorter: "Keep drafts shorter: cut anything the reader doesn't need.",
  longer: "Give a bit more detail than a bare answer.",
  "different-opener": "Open the way the person usually opens, not with the default greeting.",
  "different-sign-off": "Sign off the way the person usually signs off.",
  "greets-by-name": "Greet the sender by first name.",
  "fewer-exclamations": "Use fewer exclamation marks.",
  "drops-apology": "Don't apologize unless something actually went wrong.",
  "drops-emoji": "Don't use emoji.",
  warmer: "Write a little warmer and more casual.",
  "more-formal": "Write a little more formal.",
};

export const ruleId = (source: ReplySource, tag: EditTag) => `${source}:${tag}`;

/**
 * New proposed rules: a tag the person's edits show on drafts of one source on 3 different local
 * days. Only sent-edited drafts carry tags, so "not sent" never counts against a draft. A rejected
 * rule comes back only from drafts after the rejection.
 */
export function proposeRules(
  file: LearningFile,
  outcomes: ReadonlyArray<DraftOutcome>,
  now: string,
): LearningFile {
  const byPattern = new Map<string, DraftOutcome[]>();
  for (const outcome of outcomes) {
    if (outcome.outcome !== "sent-edited" || outcome.final === undefined) continue;
    for (const tag of outcome.tags) {
      if (tag === "rewritten") continue;
      const id = ruleId(outcome.source, tag);
      byPattern.set(id, [...(byPattern.get(id) ?? []), outcome]);
    }
  }
  let rules = [...file.rules];
  let changed = false;
  for (const [id, seen] of byPattern) {
    const existing = rules.find((rule) => rule.id === id);
    if (existing !== undefined && existing.status !== "rejected") continue;
    const fresh = seen
      .filter(
        (outcome) => existing === undefined || instant(outcome.at) > instant(existing.decidedAt),
      )
      .sort((a, b) => instant(b.at) - instant(a.at));
    const latestPerDay = new Map<string, DraftOutcome>();
    for (const outcome of fresh)
      if (!latestPerDay.has(dayOf(outcome.at))) latestPerDay.set(dayOf(outcome.at), outcome);
    if (latestPerDay.size < LEARNING_LIMITS.ruleDays) continue;
    const live = rules.filter((rule) => rule.status !== "rejected").length;
    if (live >= LEARNING_LIMITS.rules) break;
    const examples = [...latestPerDay.entries()]
      .slice(0, LEARNING_LIMITS.ruleDays)
      .map(([day, outcome]) => ({
        replyId: outcome.replyId,
        day,
        before: clip(outcome.draft, LEARNING_LIMITS.exampleChars),
        after: clip(outcome.final ?? "", LEARNING_LIMITS.exampleChars),
      }));
    const first = fresh[0]!;
    const tag = id.slice(id.indexOf(":") + 1) as Exclude<EditTag, "rewritten">;
    const rule: LearningRule = {
      id,
      source: first.source,
      tag,
      text: RULE_TEXT[tag],
      status: "proposed",
      proposedAt: now,
      examples,
      words: [...new Set(fresh.flatMap((outcome) => outcome.words ?? []))].slice(0, 5),
    };
    rules = existing === undefined ? [...rules, rule] : rules.map((r) => (r.id === id ? rule : r));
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
    case "revive":
      return rule.status === "stale"
        ? put({ ...rule, status: "approved", decidedAt: now })
        : "Only a stale rule can be revived.";
    case "delete":
      return rule.status === "approved" || rule.status === "stale"
        ? put({ ...rule, status: "rejected", decidedAt: now })
        : "Only an approved or stale rule can be deleted.";
  }
}

const SOURCE_HEADINGS: Readonly<Record<ReplySource, string>> = { gmail: "Email", slack: "Slack" };

/** `rules.md`: the approved rules, the only part of learning the drafting agents read. */
export function renderRules(file: LearningFile): string {
  const approved = file.rules.filter((rule) => rule.status === "approved");
  const sections = (["gmail", "slack"] as const).flatMap((source) => {
    const own = approved.filter((rule) => rule.source === source);
    return own.length === 0
      ? []
      : ["", `## ${SOURCE_HEADINGS[source]}`, "", ...own.map((rule) => `- ${oneLine(rule.text)}`)];
  });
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

/**
 * The weekly curator: an approved rule no draft has had in effect for `weeks` is marked stale, so
 * it stops shaping drafts until the person revives it.
 */
export function curateRules(
  file: LearningFile,
  outcomes: ReadonlyArray<DraftOutcome>,
  now: string,
  weeks: number = LEARNING_LIMITS.staleWeeks,
): { readonly file: LearningFile; readonly staled: number } {
  const cutoff = instant(now) - weeks * 7 * DAY_MS;
  const lastUsed = new Map<string, number>();
  for (const outcome of outcomes)
    for (const id of outcome.rules)
      lastUsed.set(id, Math.max(lastUsed.get(id) ?? 0, instant(outcome.at)));
  let staled = 0;
  const rules = file.rules.map((rule) => {
    if (rule.status !== "approved") return rule;
    const used = Math.max(lastUsed.get(rule.id) ?? 0, instant(rule.decidedAt) || 0);
    if (used >= cutoff) return rule;
    staled++;
    return { ...rule, status: "stale" as const, decidedAt: now };
  });
  return { file: staled === 0 ? file : { ...file, rules }, staled };
}

/** Outcomes of the last `days`; "not sent" is counted but stays out of the share. */
export function learningMetric(
  outcomes: ReadonlyArray<DraftOutcome>,
  now: string,
  days: number = LEARNING_LIMITS.metricDays,
): LearningMetric {
  const since = instant(now) - days * DAY_MS;
  const recent = outcomes.filter((outcome) => instant(outcome.at) >= since);
  const of = (kind: DraftOutcome["outcome"]) =>
    recent.filter((outcome) => outcome.outcome === kind).length;
  const sent = of("sent");
  const sentEdited = of("sent-edited");
  const dismissed = of("dismissed");
  const judged = sent + sentEdited + dismissed;
  return {
    sent,
    sentEdited,
    dismissed,
    notSent: of("not-sent"),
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

export interface TidyPlan {
  /** Same kind and an exact shared hard key: merged without review. */
  readonly merges: ReadonlyArray<Extract<BrainChange, { type: "merge" }>>;
  /** Same kind and the same title: proposed into `_inbox/` for the person. */
  readonly proposals: ReadonlyArray<Extract<BrainChange, { type: "merge" }>>;
  /** Proposal ids set aside to `_rejected/`: exact duplicates and long-waiting ones. */
  readonly setAside: ReadonlyArray<string>;
  /** Threads and tickets newly tagged `stale`. */
  readonly stale: ReadonlyArray<BrainEntity>;
}

const titleKey = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const mergeKey = (a: string, b: string) => [a, b].sort().join("|");

/**
 * The nightly tidy, without a model: what it merges, proposes, sets aside and marks stale.
 * `rejected` are changes the person already turned down, which it never proposes again.
 */
export function tidyPlan(
  entities: ReadonlyMap<string, BrainEntity>,
  inbox: ReadonlyArray<BrainProposal>,
  rejected: ReadonlyArray<BrainChange>,
  today: string,
): TidyPlan {
  const setAside: string[] = [];
  const seen = new Set<string>();
  const oldest = instant(`${today}T00:00:00Z`) - LEARNING_LIMITS.proposalDays * DAY_MS;
  for (const proposal of [...inbox].sort((a, b) => instant(a.proposedAt) - instant(b.proposedAt))) {
    const key = JSON.stringify(proposal.change);
    if (seen.has(key) || instant(proposal.proposedAt) < oldest) setAside.push(proposal.id);
    seen.add(key);
  }

  const used = new Set<string>();
  const merges: Array<Extract<BrainChange, { type: "merge" }>> = [];
  // More facts wins, so the fuller file stays; then the id, so the choice is stable.
  const rank = (a: BrainEntity, b: BrainEntity) =>
    b.facts.length - a.facts.length || a.id.localeCompare(b.id);
  for (const ids of keyIndex(entities.values()).values()) {
    const group = ids
      .map((id) => entities.get(id)!)
      .filter((entity) => !used.has(entity.id))
      .sort(rank);
    const into = group[0];
    if (into === undefined) continue;
    for (const from of group.slice(1)) {
      if (from.kind !== into.kind || used.has(into.id)) continue;
      merges.push({ type: "merge", fromId: from.id, intoId: into.id });
      used.add(from.id);
      used.add(into.id);
    }
  }

  const declined = new Set([
    ...inbox.flatMap((proposal) =>
      proposal.change.type === "merge"
        ? [mergeKey(proposal.change.fromId, proposal.change.intoId)]
        : [],
    ),
    ...rejected.flatMap((change) =>
      change.type === "merge" ? [mergeKey(change.fromId, change.intoId)] : [],
    ),
  ]);
  const byTitle = new Map<string, BrainEntity[]>();
  for (const entity of entities.values()) {
    if (used.has(entity.id)) continue;
    const key = `${entity.kind}:${titleKey(entity.title)}`;
    byTitle.set(key, [...(byTitle.get(key) ?? []), entity]);
  }
  const proposals: Array<Extract<BrainChange, { type: "merge" }>> = [];
  for (const group of byTitle.values()) {
    const [into, ...rest] = group.sort(rank);
    for (const from of rest) {
      if (into === undefined || declined.has(mergeKey(from.id, into.id))) continue;
      if (proposals.length >= LEARNING_LIMITS.proposalsPerTidy) break;
      proposals.push({ type: "merge", fromId: from.id, intoId: into.id });
    }
  }

  const staleBefore = instant(`${today}T00:00:00Z`) - LEARNING_LIMITS.threadStaleDays * DAY_MS;
  const stale = [...entities.values()]
    .filter(
      (entity) =>
        (entity.kind === "thread" || entity.kind === "ticket") &&
        !used.has(entity.id) &&
        !entity.tags.includes("stale") &&
        isDate(dateOf(entity.updated)) &&
        instant(`${dateOf(entity.updated)}T00:00:00Z`) < staleBefore,
    )
    .map((entity) => ({ ...entity, tags: [...entity.tags, "stale"] }));

  return { merges, proposals, setAside, stale };
}
