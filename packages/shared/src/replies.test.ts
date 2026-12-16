import { describe, expect, it } from "vite-plus/test";

import {
  effectiveStatus,
  parseRepliesFile,
  type Reply,
  type ReplyInput,
  resolveReply,
  upsertReply,
} from "./replies.ts";

const input = (patch: Partial<ReplyInput> = {}): ReplyInput => ({
  id: "r1",
  source: "gmail",
  sourceRef: "thread-1",
  from: { name: "Jordan Patel", address: "jordan@example.com" },
  where: "Acme",
  receivedAt: "2026-12-16T09:00:00Z",
  tab: "vendors",
  kind: "reply",
  wants: "A call this week",
  body: "Can we talk?",
  draft: "Thursday works.",
  ...patch,
});

describe("upsertReply", () => {
  const now = "2026-12-16T10:00:00Z";
  const dismissed = resolveReply(
    { ...upsertReply(undefined, input(), now), draft: "My own words" },
    { action: "dismiss", dismissReason: "Handled in person" },
    now,
  ) as Reply;

  it("keeps the user's status and draft when an agent sends the same message again", () => {
    const again = upsertReply(dismissed, input({ draft: "Agent's new draft" }), now);
    expect(again.status).toBe("dismissed");
    expect(again.dismissReason).toBe("Handled in person");
    expect(again.draft).toBe("My own words");
  });

  it("opens it again when the sender writes back", () => {
    const newer = upsertReply(
      dismissed,
      input({ receivedAt: "2026-12-16T06:00:00-05:00", draft: "Reply to the follow-up" }),
      now,
    );
    expect(newer.receivedAt).toBe("2026-12-16T06:00:00-05:00");
    expect(newer.status).toBe("open");
    expect(newer.dismissReason).toBeUndefined();
    expect(newer.draft).toBe("Reply to the follow-up");
  });
});

describe("snoozing", () => {
  it("returns to open once the snooze time passes, whatever its offset", () => {
    const reply = resolveReply(
      upsertReply(undefined, input(), "2026-12-16T10:00:00Z"),
      { action: "snooze", snoozedUntil: "2026-12-16T16:00:00-05:00" },
      "2026-12-16T10:00:00Z",
    ) as Reply;
    expect(effectiveStatus(reply, "2026-12-16T20:59:00Z")).toBe("snoozed");
    expect(effectiveStatus(reply, "2026-12-16T21:00:00Z")).toBe("open");
    expect(
      resolveReply(reply, { action: "snooze", snoozedUntil: "tomorrow" }, "2026-12-16T10:00:00Z"),
    ).toBeNull();
  });
});

it("refuses a file that does not parse, so nobody overwrites it", () => {
  expect(parseRepliesFile('{"version":1,"replies":{"r1":{"id":"r1"}}}')).toBeNull();
  expect(parseRepliesFile("")).toEqual({ version: 1, replies: {} });
});
