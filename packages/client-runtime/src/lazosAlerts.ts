import type { NeedsYouItem } from "./lazosHome.ts";

/** Phone alerts for Needs you items a day, unless the person picks another number. */
export const DEFAULT_ALERTS_PER_DAY = 10;
export const MAX_ALERTS_PER_DAY = 50;
/** Keys are kept only while they could still show; older ones fall off the end. */
const ALERTED_LIMIT = 300;

/** What this device already alerted, so an item is announced once and a day's count holds. */
export interface AlertLedger {
  /** The person's local day, `YYYY-MM-DD`, that `sent` counts. */
  readonly day: string;
  readonly sent: number;
  /** Needs you keys already alerted or passed over; a key changes when its item does. */
  readonly seen: ReadonlyArray<string>;
}

export interface AlertPlan {
  /** Most urgent first, within the day's budget. */
  readonly alert: ReadonlyArray<NeedsYouItem>;
  readonly ledger: AlertLedger;
}

export function clampAlertsPerDay(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_ALERTS_PER_DAY;
  return Math.max(0, Math.min(MAX_ALERTS_PER_DAY, Math.round(value)));
}

/**
 * Which new Needs you items get a phone alert. Items arrive most urgent first, as Home sorts them.
 * The first run only records what is already waiting, so installing the app sends nothing. Once
 * the day's budget is spent, new items are passed over for good: they wait on Home, and a later
 * day does not bring them back as alerts.
 */
export function planAlerts(input: {
  readonly items: ReadonlyArray<NeedsYouItem>;
  readonly ledger: AlertLedger | null;
  readonly budget: number;
  readonly day: string;
}): AlertPlan {
  const keys = input.items.map((item) => item.key);
  if (input.ledger === null) {
    return { alert: [], ledger: { day: input.day, sent: 0, seen: keys.slice(-ALERTED_LIMIT) } };
  }
  const sentToday = input.ledger.day === input.day ? input.ledger.sent : 0;
  const seen = new Set(input.ledger.seen);
  const fresh = input.items.filter((item) => !seen.has(item.key));
  const room = Math.max(0, clampAlertsPerDay(input.budget) - sentToday);
  const alert = fresh.slice(0, room);
  // Never pruned by what shows now: an item missing from one read must not alert again.
  const nextSeen = [...input.ledger.seen, ...fresh.map((item) => item.key)];
  return {
    alert,
    ledger: {
      day: input.day,
      sent: sentToday + alert.length,
      seen: nextSeen.slice(-ALERTED_LIMIT),
    },
  };
}
