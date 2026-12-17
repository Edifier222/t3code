/**
 * LazOS's link between Board cards and Today's To-dos, and the goal judge's bookkeeping. A card
 * carries the To-do's id; reaching Done closes the To-do and drafts a "done" message to whoever
 * asked, which goes out only once the person approves it in Replies. Pure logic, shared by the
 * server and the clients.
 */
import type { BrainEntity, ErrandInput, ReplySource, TodayItem } from "@t3tools/contracts";

import {
  type BoardCard,
  type CardJudge,
  JUDGE_MAX_FAILURES,
  JUDGE_MAX_OUTAGES,
  JUDGE_MAX_STALLS,
  JUDGE_TURN_BUDGET,
  type JudgeVerdict,
} from "./board.ts";
import { addressesAgent, oneLine } from "./lazosBrain.ts";
import { SLACK_USER } from "./replies.ts";

const EMAIL = /^[^\s@,;<>"'()]+@[^\s@,;<>"'()]+$/;
export const JUDGE_REASON_CHARS = 300;

export interface DoneRecipient {
  readonly channel: ReplySource;
  readonly to: { readonly name: string; readonly address: string };
}

const channelOf = (address: string): ReplySource | null =>
  EMAIL.test(address) ? "gmail" : SLACK_USER.test(address) ? "slack" : null;

/**
 * Who asked for the To-do: its person, else a person the Brain linked it to. Its source picks the
 * channel when a Brain person has both an email and a Slack id. `null` when no one can be told.
 */
export function doneRecipient(
  item: TodayItem,
  entities: ReadonlyArray<BrainEntity>,
): DoneRecipient | null {
  const person = item.person;
  if (person !== undefined) {
    const address = person.address.trim();
    const channel = channelOf(address);
    if (channel !== null) return { channel, to: { name: oneLine(person.name), address } };
  }
  const prefer: ReplySource = item.source?.source === "slack" ? "slack" : "gmail";
  for (const entity of entities) {
    if (entity.kind !== "person") continue;
    const address = (prefix: string) =>
      entity.keys.find((key) => key.startsWith(prefix))?.slice(prefix.length);
    const email = address("email:");
    const slack = address("slack-user:")?.toUpperCase();
    const pick =
      prefer === "slack" && slack !== undefined && SLACK_USER.test(slack)
        ? { channel: "slack" as const, address: slack }
        : email !== undefined && EMAIL.test(email)
          ? { channel: "gmail" as const, address: email }
          : slack !== undefined && SLACK_USER.test(slack)
            ? { channel: "slack" as const, address: slack }
            : null;
    if (pick !== null)
      return {
        channel: pick.channel,
        to: { name: oneLine(entity.title) || pick.address, address: pick.address },
      };
  }
  return null;
}

const firstName = (name: string) => oneLine(name).split(" ")[0] ?? "";

/** The "done" message as an errand draft; the person edits it in Replies before it goes out. */
export function doneErrandInput(item: TodayItem, recipient: DoneRecipient): ErrandInput {
  const title = oneLine(item.title);
  const greeting = firstName(recipient.to.name);
  return {
    channel: recipient.channel,
    to: recipient.to,
    ...(recipient.channel === "gmail" ? { subject: `Done: ${title}`.slice(0, 200) } : {}),
    message: `${greeting === "" ? "Hi" : `Hi ${greeting}`}, quick update: "${title}" is done.`,
    ask: `Tell ${oneLine(recipient.to.name)} it's done: ${title}`.slice(0, 300),
    notify: false,
  };
}

/** What the judge returns as data, as its run's output schema. */
export const JUDGE_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "reason", "progress"],
  properties: {
    verdict: { type: "string", enum: ["done", "continue", "needs_you", "blocked"] },
    reason: { type: "string", maxLength: JUDGE_REASON_CHARS },
    progress: { type: "boolean" },
  },
} as const;

export interface JudgeOutput {
  readonly verdict: JudgeVerdict;
  readonly reason: string;
  /** This turn moved the work forward. */
  readonly progress: boolean;
}

const VERDICTS: ReadonlyArray<string> = ["done", "continue", "needs_you", "blocked"];

/** The judge's output when it is usable; anything else, or text that orders an agent, is `null`. */
export function readJudgeOutput(value: unknown): JudgeOutput | null {
  if (typeof value !== "object" || value === null) return null;
  const { verdict, reason, progress } = value as Record<string, unknown>;
  if (typeof verdict !== "string" || !VERDICTS.includes(verdict)) return null;
  if (typeof reason !== "string" || typeof progress !== "boolean") return null;
  const line = oneLine(reason);
  if (line === "" || line.length > JUDGE_REASON_CHARS || addressesAgent(line)) return null;
  return { verdict: verdict as JudgeVerdict, reason: line, progress };
}

const fresh = (): CardJudge => ({ key: "", turns: 0, stalls: 0, failures: 0 });

const withJudge = (card: BoardCard, judge: CardJudge, now: string): BoardCard => ({
  ...card,
  judge,
  updatedAt: now,
});

const trip = (card: BoardCard, judge: CardJudge, reason: string, now: string): BoardCard => ({
  ...withJudge(card, { ...judge, tripped: reason }, now),
  column: "blocked",
  blockedReason: reason,
});

/** A judge thread takes `key`; a spent budget trips the breaker instead. */
export function claimJudge(
  card: BoardCard,
  key: string,
  judgeThreadId: string,
  now: string,
): BoardCard {
  const current = card.judge ?? fresh();
  const { verdict: _v, reason: _r, judgeThreadId: _t, startedAt: _s, ...rest } = current;
  const judge = { ...rest, key };
  if (current.turns >= JUDGE_TURN_BUDGET)
    return trip(card, judge, `Turn budget spent (${JUDGE_TURN_BUDGET} turns)`, now);
  return withJudge(card, { ...judge, judgeThreadId, startedAt: now }, now);
}

/** Whether `card` still waits on this judge thread's verdict. */
const awaiting = (card: BoardCard, key: string, judgeThreadId: string) =>
  card.judge?.key === key &&
  card.judge.judgeThreadId === judgeThreadId &&
  card.judge.tripped === undefined;

/**
 * The verdict on the card, or `null` when the card moved on meanwhile. `blocked` and a tripped
 * breaker move the card to Blocked; `continue` asks the caller to send the step thread on.
 */
export function recordVerdict(
  card: BoardCard,
  key: string,
  judgeThreadId: string,
  output: JudgeOutput,
  now: string,
): { readonly card: BoardCard; readonly continueThread: boolean } | null {
  if (!awaiting(card, key, judgeThreadId) || card.judge === undefined) return null;
  const { judgeThreadId: _t, startedAt: _s, ...rest } = card.judge;
  const stalls = output.verdict === "continue" && !output.progress ? rest.stalls + 1 : 0;
  const judge: CardJudge = {
    ...rest,
    verdict: output.verdict,
    reason: output.reason,
    turns: rest.turns + 1,
    stalls,
    failures: 0,
    outages: 0,
  };
  if (stalls >= JUDGE_MAX_STALLS)
    return {
      card: trip(card, judge, `${JUDGE_MAX_STALLS} turns in a row without progress`, now),
      continueThread: false,
    };
  if (output.verdict === "blocked")
    return {
      card: { ...withJudge(card, judge, now), column: "blocked", blockedReason: output.reason },
      continueThread: false,
    };
  return { card: withJudge(card, judge, now), continueThread: output.verdict === "continue" };
}

/** A judge that failed or never answered; the next pass tries again until the breaker trips. */
export function recordJudgeFailure(
  card: BoardCard,
  key: string,
  judgeThreadId: string,
  now: string,
): BoardCard | null {
  if (!awaiting(card, key, judgeThreadId) || card.judge === undefined) return null;
  const { judgeThreadId: _t, startedAt: _s, ...rest } = card.judge;
  const judge = { ...rest, failures: rest.failures + 1 };
  return judge.failures >= JUDGE_MAX_FAILURES
    ? trip(card, judge, `The goal judge failed ${JUDGE_MAX_FAILURES} times in a row`, now)
    : withJudge(card, judge, now);
}

/**
 * The judge couldn't run (a login, a missing model, a launch error). That is never the step's
 * fault, so it never trips the breaker; after a few in a row the turn passes without a verdict,
 * as the Board worked before the judge, and `passed` says so.
 */
export function recordJudgeOutage(
  card: BoardCard,
  key: string,
  judgeThreadId: string,
  reason: string,
  now: string,
): { readonly card: BoardCard; readonly passed: boolean } | null {
  if (!awaiting(card, key, judgeThreadId) || card.judge === undefined) return null;
  const { judgeThreadId: _t, startedAt: _s, ...rest } = card.judge;
  const outages = (rest.outages ?? 0) + 1;
  if (outages < JUDGE_MAX_OUTAGES)
    return { card: withJudge(card, { ...rest, outages }, now), passed: false };
  return {
    card: withJudge(card, { ...rest, outages: 0, verdict: "done", reason }, now),
    passed: true,
  };
}
