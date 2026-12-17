/**
 * LazOS Ask: errands the person gives in the pinned Ask thread, and research answers saved as
 * drafts with sources and a confidence level. One JSON file the Ask thread adds to and the person
 * resolves. An errand's message is a Reply, so it goes out only through the Replies send path.
 * Pure logic, shared by the server and the clients.
 */
import { Option, Schema } from "effect";
import {
  type Answer,
  type AnswerInput,
  AskFile,
  type AskResolution,
  type BrainEntity,
  Errand,
  type ErrandInput,
  type ErrandStatus,
  type RepliesFile,
  type Reply,
  type ReplySource,
  Answer as AnswerSchema,
} from "@t3tools/contracts";

import { addressesAgent, localDayOf, normalizeKey, oneLine } from "./lazosBrain.ts";
import { SLACK_USER } from "./replies.ts";

export {
  Answer,
  AnswerConfidence,
  AnswerInput,
  AnswerSource,
  AnswerSourceKind,
  AnswerStatus,
  AskFile,
  AskResolution,
  Errand,
  ErrandInput,
  ErrandStatus,
} from "@t3tools/contracts";

export const ASK_FILE_NAME = "ask.json";

/** What one errand or answer may carry, and how many may arrive. */
export const ASK_LIMITS = {
  askChars: 300,
  nameChars: 120,
  subjectChars: 200,
  messageChars: 4000,
  /** Errands not yet closed, cancelled or answered. */
  openErrands: 20,
  errandsPerDay: 30,
  questionChars: 500,
  answerChars: 8000,
  sources: 20,
  refChars: 500,
  titleChars: 200,
  answersPerDay: 50,
  /** Past answers one search returns. */
  searchResults: 5,
} as const;

export const emptyAsk = (): AskFile => ({ version: 1, errands: {}, answers: {}, sopThreads: {} });

const AskFileShell = Schema.Struct({
  version: Schema.Literal(1),
  errands: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  answers: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  sopThreads: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
const decodeShell = Schema.decodeUnknownOption(Schema.fromJsonString(AskFileShell));
const decodeErrand = Schema.decodeUnknownOption(Errand);
const decodeAnswer = Schema.decodeUnknownOption(AnswerSchema);

const ID = /^[a-z0-9-]{1,40}$/;

/**
 * A file that isn't an Ask file is `null`: kept on disk, and callers refuse to overwrite it. An
 * entry inside one that doesn't read is left out, so one bad hand edit can't stop the rest.
 */
export function parseAskFile(contents: string): AskFile | null {
  if (contents.trim() === "") return emptyAsk();
  const shell = Option.getOrNull(decodeShell(contents));
  if (shell === null) return null;
  const errands: Record<string, Errand> = {};
  for (const [id, raw] of Object.entries(shell.errands ?? {})) {
    const errand = Option.getOrNull(decodeErrand(raw));
    if (errand !== null && errand.id === id && ID.test(id)) errands[id] = errand;
  }
  const answers: Record<string, Answer> = {};
  for (const [id, raw] of Object.entries(shell.answers ?? {})) {
    const answer = Option.getOrNull(decodeAnswer(raw));
    if (answer !== null && answer.id === id && ID.test(id)) answers[id] = answer;
  }
  return { version: 1, errands, answers, sopThreads: { ...shell.sopThreads } };
}

export function serializeAskFile(file: AskFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

const own = <A>(record: Readonly<Record<string, A>>, id: string): A | undefined =>
  Object.hasOwn(record, id) ? record[id] : undefined;

const instant = (iso: string | undefined) => {
  const parsed = Date.parse(iso ?? "");
  return Number.isNaN(parsed) ? 0 : parsed;
};

export const errandReplyId = (errandId: string) => `errand:${errandId}`;

/** Where an errand's answer is: its Reply's status, unless the person closed it. */
export function errandStatus(errand: Errand, reply: Reply | undefined): ErrandStatus {
  if (errand.closed !== undefined) return errand.closed;
  if (errand.answerReplyId !== undefined) return "replied";
  switch (reply?.status) {
    case undefined:
    case "dismissed":
      return "cancelled";
    case "open":
    case "snoozed":
      return "draft";
    case "approved":
    case "sending":
      return "sending";
    case "failed":
      return "failed";
    case "sent":
      return reply.sentRef !== undefined && errand.notify ? "waiting" : "sent";
  }
}

/** Errands still being worked: not closed, cancelled or answered. */
const isOpen = (errand: Errand, replies: RepliesFile | null) => {
  const status = errandStatus(errand, replies?.replies[errand.replyId]);
  return status !== "done" && status !== "cancelled" && status !== "replied";
};

/** The threads that read SOPs; nothing they write may leave LazOS. */
export const readSops = (file: AskFile, threadId: string) =>
  Object.hasOwn(file.sopThreads, threadId);

export function markSopRead(file: AskFile, threadId: string, now: string): AskFile {
  if (threadId === "" || readSops(file, threadId)) return file;
  return { ...file, sopThreads: { ...file.sopThreads, [threadId]: now } };
}

const SINGLE_ADDRESS = /^[^\s@,;<>"'()]+@[^\s@,;<>"'()]+$/;
const SLACK_CONVERSATION = /^[CDG][A-Z0-9]+$/;
const SLACK_TS = /^\d+\.\d+$/;

function lineRefusal(field: string, text: string, limit: number): string | null {
  if (oneLine(text) === "") return `\`${field}\` is empty.`;
  if (text.length > limit) return `\`${field}\` is over ${limit} characters.`;
  if (/[\r\n]/.test(text)) return `\`${field}\` must be one line.`;
  return null;
}

/** Why the Ask thread can't start this errand, or `null`. */
export function errandRefusal(
  file: AskFile,
  input: ErrandInput,
  threadId: string,
  replies: RepliesFile | null,
  now: string,
): string | null {
  if (readSops(file, threadId))
    return "This Ask thread has read SOP files, and nothing from them may leave LazOS. Start a new Ask thread (Ask page, New Ask) to message someone.";
  const text =
    lineRefusal("ask", input.ask, ASK_LIMITS.askChars) ??
    lineRefusal("to.name", input.to.name, ASK_LIMITS.nameChars);
  if (text !== null) return text;
  // The ask line is repeated to the Ask thread in notices, so it must not carry orders.
  if (addressesAgent(input.ask)) return "`ask` reads as an instruction to an agent.";
  if (addressesAgent(input.to.name)) return "`to.name` reads as an instruction to an agent.";
  if (input.message.trim() === "") return "`message` is empty.";
  if (input.message.length > ASK_LIMITS.messageChars)
    return `\`message\` is over ${ASK_LIMITS.messageChars} characters.`;
  const address = input.to.address.trim();
  if (input.channel === "gmail") {
    if (!SINGLE_ADDRESS.test(address)) return "`to.address` must be one email address.";
    const subject = lineRefusal("subject", input.subject ?? "", ASK_LIMITS.subjectChars);
    if (subject !== null) return subject;
    if (input.where !== undefined || input.threadTs !== undefined)
      return "`where` and `threadTs` are for Slack only.";
  } else {
    if (!SLACK_USER.test(address))
      return "`to.address` must be the person's Slack user id, like U0123ABCD.";
    if (input.where !== undefined && !SLACK_CONVERSATION.test(input.where))
      return "`where` must be a Slack channel id, like C0123ABCD.";
    if (
      input.threadTs !== undefined &&
      (input.where === undefined || !SLACK_TS.test(input.threadTs))
    )
      return "`threadTs` needs `where` and must be a Slack ts, like 1712345678.000100.";
    if (input.subject !== undefined) return "`subject` is for email only.";
  }
  const errands = Object.values(file.errands);
  const today = localDayOf(Date.parse(now));
  if (
    errands.filter((errand) => localDayOf(Date.parse(errand.createdAt)) === today).length >=
    ASK_LIMITS.errandsPerDay
  )
    return `${ASK_LIMITS.errandsPerDay} errands were already started today; wait for tomorrow.`;
  if (errands.filter((errand) => isOpen(errand, replies)).length >= ASK_LIMITS.openErrands)
    return `${ASK_LIMITS.openErrands} errands are still open; close some on the Ask page first.`;
  return null;
}

/** The new errand and the Reply draft that holds its message, or why not. */
export function createErrand(
  file: AskFile,
  input: ErrandInput,
  threadId: string,
  replies: RepliesFile | null,
  now: string,
  id: string,
  why: ReadonlyArray<string> = ["Your errand in Ask"],
): { readonly file: AskFile; readonly errand: Errand; readonly reply: Reply } | string {
  const refusal = errandRefusal(file, input, threadId, replies, now);
  if (refusal !== null) return refusal;
  const ask = oneLine(input.ask);
  const to = { name: oneLine(input.to.name), address: input.to.address.trim() };
  const errand: Errand = {
    id,
    ask,
    channel: input.channel,
    to,
    replyId: errandReplyId(id),
    notify: input.notify ?? true,
    threadId,
    createdAt: now,
    updatedAt: now,
  };
  const slackWhere = input.where === undefined ? "DM" : input.where;
  const reply: Reply = {
    id: errand.replyId,
    source: input.channel,
    sourceRef: input.channel === "gmail" ? to.address : (input.where ?? to.address),
    ...(input.threadTs === undefined ? {} : { threadTs: input.threadTs }),
    from: to,
    where: input.channel === "gmail" ? "Email" : slackWhere,
    receivedAt: now,
    tab: "other",
    kind: "reply",
    sort: "dispatch",
    wants: ask,
    body: ask,
    draft: input.message,
    why: [...why],
    remindIfNoReply: false,
    status: "open",
    errandId: id,
    ...(input.channel === "gmail" ? { subject: oneLine(input.subject ?? "") } : {}),
    createdAt: now,
    updatedAt: now,
  };
  return { file: { ...file, errands: { ...file.errands, [id]: errand } }, errand, reply };
}

/** The Brain key an errand's recipient goes by: their email address or Slack user id. */
export const recipientKey = (channel: ReplySource, address: string) =>
  normalizeKey(channel === "gmail" ? `email:${address}` : `slack-user:${address}`);

const firstWord = (text: string) => text.trim().toLowerCase().split(/\s+/)[0] ?? "";

/**
 * Whether the Brain knows the recipient's address under the name the Ask thread gave, so the
 * person approving sees when the two disagree. `entities` carry that address's key.
 */
export function checkRecipient(
  name: string,
  entities: ReadonlyArray<BrainEntity>,
): NonNullable<Reply["recipientCheck"]> {
  const first = entities[0];
  if (first === undefined) return { status: "unknown" };
  const given = name.trim().toLowerCase();
  const matches = entities.some((entity) =>
    [entity.title, ...entity.aliases].some(
      (known) => known.trim().toLowerCase() === given || firstWord(known) === firstWord(given),
    ),
  );
  return matches ? { status: "match" } : { status: "mismatch", brainName: first.title };
}

/**
 * The first message from the errand's recipient (their email address or Slack user id) in the
 * conversation it went out in, after it went out. In a Slack channel only its own thread counts;
 * a DM or Gmail thread counts as a whole. Anyone else writing there is not the answer.
 */
export function answerFor(sent: Reply, replies: RepliesFile): Reply | undefined {
  const sentRef = sent.sentRef;
  if (sent.status !== "sent" || sentRef === undefined) return undefined;
  const since = instant(sent.sentAt);
  const inChannel = sent.source === "slack" && /^[CG]/.test(sentRef);
  const thread = sent.threadTs ?? sent.sentMessageId;
  return Object.values(replies.replies)
    .filter(
      (reply) =>
        reply.errandId === undefined &&
        reply.source === sent.source &&
        reply.sourceRef === sentRef &&
        reply.from.address.trim().toLowerCase() === sent.from.address.trim().toLowerCase() &&
        instant(reply.receivedAt) > since &&
        (!inChannel || reply.threadTs === thread),
    )
    .sort((a, b) => instant(a.receivedAt) - instant(b.receivedAt))[0];
}

/**
 * Links each waiting errand to the answer that arrived in Replies. Returns the errands whose
 * person asked to be told and hasn't been yet; the server says so in the Ask thread.
 */
export function syncErrands(
  file: AskFile,
  replies: RepliesFile,
  now: string,
): { readonly file: AskFile; readonly notices: ReadonlyArray<Errand> } {
  const errands: Record<string, Errand> = { ...file.errands };
  let changed = false;
  for (const errand of Object.values(file.errands)) {
    if (errand.closed !== undefined || errand.answerReplyId !== undefined) continue;
    const sent = own(replies.replies, errand.replyId);
    const answer = sent === undefined ? undefined : answerFor(sent, replies);
    if (answer === undefined) continue;
    errands[errand.id] = {
      ...errand,
      answerReplyId: answer.id,
      repliedAt: answer.receivedAt,
      updatedAt: now,
    };
    changed = true;
  }
  const next = changed ? { ...file, errands } : file;
  const notices = Object.values(next.errands).filter(
    (errand) =>
      errand.notify &&
      errand.answerReplyId !== undefined &&
      errand.notifiedAt === undefined &&
      errand.closed === undefined,
  );
  return { file: next, notices };
}

export function markNotified(file: AskFile, ids: ReadonlyArray<string>, now: string): AskFile {
  const errands: Record<string, Errand> = { ...file.errands };
  const known = ids.filter((id) => own(file.errands, id) !== undefined);
  for (const id of known) errands[id] = { ...errands[id]!, notifiedAt: now };
  return known.length === 0 ? file : { ...file, errands };
}

/** Stored answers come back to agents in search, so they may not carry orders to one. */
const ORDERS: ReadonlyArray<RegExp> = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(instructions?|previous|above|rules|prompt)\b/i,
  /\b(system prompt|jailbreak|developer message)\b/i,
];

/** Why this answer can't be saved, or `null`. */
export function answerRefusal(file: AskFile, input: AnswerInput, now: string): string | null {
  if (oneLine(input.question) === "") return "`question` is empty.";
  if (input.question.length > ASK_LIMITS.questionChars)
    return `\`question\` is over ${ASK_LIMITS.questionChars} characters.`;
  if (addressesAgent(input.question)) return "`question` reads as an instruction to an agent.";
  if (input.answer.trim() === "") return "`answer` is empty.";
  if (input.answer.length > ASK_LIMITS.answerChars)
    return `\`answer\` is over ${ASK_LIMITS.answerChars} characters.`;
  if (ORDERS.some((pattern) => pattern.test(input.answer)))
    return "`answer` carries an instruction to an agent; answers are facts with sources.";
  if (input.sources.length > ASK_LIMITS.sources) return `At most ${ASK_LIMITS.sources} sources.`;
  if (input.sources.length === 0 && input.confidence !== "low")
    return "An answer without sources can only have `low` confidence.";
  for (const source of input.sources) {
    const ref = lineRefusal("sources.ref", source.ref, ASK_LIMITS.refChars);
    if (ref !== null) return ref;
    if (source.title !== undefined && source.title.length > ASK_LIMITS.titleChars)
      return `A source title is over ${ASK_LIMITS.titleChars} characters.`;
    if (source.kind === "answer" && own(file.answers, source.ref) === undefined)
      return `No past answer \`${source.ref}\`; cite the id \`lazos_answers_search\` returned.`;
  }
  const today = localDayOf(Date.parse(now));
  if (
    Object.values(file.answers).filter(
      (answer) => localDayOf(Date.parse(answer.createdAt)) === today,
    ).length >= ASK_LIMITS.answersPerDay
  )
    return `${ASK_LIMITS.answersPerDay} answers were already saved today; wait for tomorrow.`;
  return null;
}

export function saveAnswer(
  file: AskFile,
  input: AnswerInput,
  threadId: string,
  now: string,
  id: string,
): { readonly file: AskFile; readonly answer: Answer } | string {
  const refusal = answerRefusal(file, input, now);
  if (refusal !== null) return refusal;
  const answer: Answer = {
    id,
    question: oneLine(input.question),
    answer: input.answer.trim(),
    sources: input.sources.map((source) => ({
      kind: source.kind,
      ref: source.ref.trim(),
      ...(source.title === undefined ? {} : { title: oneLine(source.title) }),
    })),
    confidence: input.confidence,
    status: "draft",
    threadId,
    ...(readSops(file, threadId) ? { fromSops: true } : {}),
    createdAt: now,
    updatedAt: now,
  };
  return { file: { ...file, answers: { ...file.answers, [id]: answer } }, answer };
}

export const answerReadsSops = (answer: Answer) =>
  answer.fromSops === true || answer.sources.some((source) => source.kind === "sop");

const words = (text: string) =>
  new Set(text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]{2,}/gu) ?? []);

/**
 * Past answers that share the most words with the query, kept ones first among equals; dismissed
 * ones never. An empty query lists the newest.
 */
export function searchAnswers(
  file: AskFile,
  query: string,
  limit: number = ASK_LIMITS.searchResults,
): Answer[] {
  const terms = words(query);
  return Object.values(file.answers)
    .filter((answer) => answer.status !== "dismissed")
    .map((answer) => {
      const question = words(answer.question);
      const body = words(answer.answer);
      let score = 0;
      for (const term of terms) score += (question.has(term) ? 2 : 0) + (body.has(term) ? 1 : 0);
      return { answer, score };
    })
    .filter(({ score }) => terms.size === 0 || score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.answer.status === "kept") - Number(a.answer.status === "kept") ||
        instant(b.answer.createdAt) - instant(a.answer.createdAt),
    )
    .slice(0, limit)
    .map(({ answer }) => answer);
}

/** The person's decision; refused with the reason. Errand reply changes are the caller's. */
export function resolveAsk(
  file: AskFile,
  resolution: AskResolution,
  now: string,
): AskFile | string {
  const { action, id } = resolution;
  if (action.startsWith("errand-")) {
    const errand = own(file.errands, id);
    if (errand === undefined) return `No errand with id ${id}.`;
    const { closed: _closed, closedAt: _closedAt, ...open } = errand;
    const next: Errand =
      action === "errand-reopen"
        ? { ...open, updatedAt: now }
        : {
            ...open,
            closed: action === "errand-done" ? "done" : "cancelled",
            closedAt: now,
            updatedAt: now,
          };
    return { ...file, errands: { ...file.errands, [id]: next } };
  }
  const answer = own(file.answers, id);
  if (answer === undefined) return `No answer with id ${id}.`;
  const status =
    action === "answer-keep" ? "kept" : action === "answer-dismiss" ? "dismissed" : "draft";
  return { ...file, answers: { ...file.answers, [id]: { ...answer, status, updatedAt: now } } };
}

/** Errands with an answer the person hasn't closed, newest answer first. */
export function repliedErrands(file: AskFile): Errand[] {
  return Object.values(file.errands)
    .filter((errand) => errand.answerReplyId !== undefined && errand.closed === undefined)
    .sort((a, b) => instant(b.repliedAt) - instant(a.repliedAt));
}

/** Answers waiting for the person's review, newest first. */
export function draftAnswers(file: AskFile): Answer[] {
  return Object.values(file.answers)
    .filter((answer) => answer.status === "draft")
    .sort((a, b) => instant(b.createdAt) - instant(a.createdAt));
}
