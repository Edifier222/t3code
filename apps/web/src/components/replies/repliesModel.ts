import type { ReplySortFilter, ReplyView } from "@t3tools/shared/replies";
import { msg, type Msg } from "gt-react";

export const VIEW_LABELS: Record<ReplyView, string> = {
  all: msg("All"),
  teams: msg("Teams"),
  team: msg("My team"),
  vendors: msg("Vendors"),
  fyi: msg("FYI"),
};

export const SORT_LABELS: Record<ReplySortFilter, string | Msg> = {
  any: msg({ context: "filter option: replies of every sort" })`Any`,
  dispatch: msg({ context: "reply sort: LazOS can handle it once approved" })`Dispatch`,
  prep: msg({ context: "reply sort: prepared, needs the user's judgment" })`Prep`,
  yours: msg({ context: "reply sort: only the user can do it" })`Yours`,
};

/** The first user's Hats. An id not listed here shows as itself with a neutral dot. */
export const HATS: Record<string, { readonly label: string; readonly dot: string }> = {
  mgr: { label: msg("People manager"), dot: "bg-violet-500" },
  tns: { label: msg("T&S expert"), dot: "bg-rose-500" },
  vendor: { label: msg("Vendor contact"), dot: "bg-amber-500" },
  pmOwn: { label: msg("PM, my team"), dot: "bg-emerald-500" },
  pmOther: { label: msg("PM, other teams"), dot: "bg-cyan-500" },
  eng: { label: msg("Engineer"), dot: "bg-blue-500" },
};

export type SnoozeChoice = "today" | "tomorrow" | "monday";

/** Later today 4pm (only before 4pm), tomorrow 9am, and next Monday 9am, in local time. */
export function snoozeTimes(now: Date): ReadonlyArray<{ choice: SnoozeChoice; at: Date }> {
  const at = (daysAhead: number, hour: number) => {
    const date = new Date(now);
    date.setDate(date.getDate() + daysAhead);
    date.setHours(hour, 0, 0, 0);
    return date;
  };
  const today = at(0, 16);
  const daysToMonday = (8 - now.getDay()) % 7 || 7;
  return [
    ...(today > now ? [{ choice: "today" as const, at: today }] : []),
    { choice: "tomorrow" as const, at: at(1, 9) },
    { choice: "monday" as const, at: at(daysToMonday, 9) },
  ];
}
