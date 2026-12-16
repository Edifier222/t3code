import { describe, expect, it } from "vite-plus/test";

import {
  type ApprovalEntry,
  backupFileName,
  backupsToPrune,
  DEFAULT_GATES,
  hasBackupFor,
  parseGatesFile,
  pausedSince,
  promotionSuggestions,
  serializeGatesFile,
  setGateLevel,
} from "./lazosControl.ts";

describe("parseGatesFile", () => {
  it("gives the defaults for a missing file, and flags a broken one", () => {
    expect(parseGatesFile("")).toMatchObject({ rules: DEFAULT_GATES, unreadable: false });
    expect(parseGatesFile("{ nope")).toMatchObject({ rules: DEFAULT_GATES, unreadable: true });
  });

  it("applies allowed levels and refuses locked ones, also from a hand edit", () => {
    const gates = parseGatesFile(
      JSON.stringify({
        rules: {
          "pr-push": "run",
          "jira-status": "draft-only",
          email: "run",
          "pr-comment": "draft-only",
          "mail-delete": "approve",
          "board-move": "sometimes",
          unknown: "run",
        },
      }),
    );
    expect(gates.rules).toMatchObject({
      "pr-push": "run",
      "jira-status": "draft-only",
      email: "approve",
      "pr-comment": "draft-only",
      "mail-delete": "forbidden",
      "board-move": "run",
    });
    expect(gates.refused).toEqual(["email", "mail-delete", "board-move"]);
  });

  it("round-trips through the file, keeping dismissed suggestions", () => {
    const gates = setGateLevel(parseGatesFile(""), "mark-read", "approve");
    if (typeof gates === "string") throw new Error(gates);
    const saved = serializeGatesFile({
      ...gates,
      dismissedPromotions: { "mark-read": "2026-12-01T00:00:00.000Z" },
    });
    expect(parseGatesFile(saved)).toMatchObject({
      rules: { ...DEFAULT_GATES, "mark-read": "approve" },
      dismissedPromotions: { "mark-read": "2026-12-01T00:00:00.000Z" },
    });
    expect(saved).not.toContain("mail-delete");
  });

  it("refuses to lower a message or allow deleting mail", () => {
    const gates = parseGatesFile("");
    expect(setGateLevel(gates, "email", "run")).toBeTypeOf("string");
    expect(setGateLevel(gates, "mail-delete", "approve")).toBeTypeOf("string");
    expect(setGateLevel(gates, "email", "draft-only")).toMatchObject({
      rules: { email: "draft-only" },
    });
  });
});

describe("promotionSuggestions", () => {
  const approvals = (kind: string, outcomes: ReadonlyArray<ApprovalEntry["outcome"]>) =>
    outcomes.map((outcome, index): ApprovalEntry => ({
      kind,
      outcome,
      at: `2026-12-${String(index + 1).padStart(2, "0")}T10:00:00.000Z`,
    }));
  const gates = { rules: { ...DEFAULT_GATES, "mark-read": "approve" as const } };

  it("suggests a kind after five unchanged approvals in a row", () => {
    const entries = approvals("mark-read", ["approved", "approved", "approved", "approved"]);
    expect(promotionSuggestions(entries, { ...gates, dismissedPromotions: {} })).toEqual([]);
    const five = approvals("mark-read", ["declined", ...Array(5).fill("approved")]);
    expect(promotionSuggestions(five, { ...gates, dismissedPromotions: {} })).toEqual([
      { kind: "mark-read", streak: 5, lastAt: "2026-12-06T10:00:00.000Z" },
    ]);
  });

  it("restarts the count after an edit or a decline, and after a dismissal", () => {
    const edited = approvals("mark-read", [
      "approved",
      "approved",
      "approved",
      "edited",
      "approved",
    ]);
    expect(promotionSuggestions(edited, { ...gates, dismissedPromotions: {} })).toEqual([]);
    const five = approvals("mark-read", Array(5).fill("approved"));
    expect(
      promotionSuggestions(five, {
        ...gates,
        dismissedPromotions: { "mark-read": "2026-12-05T10:00:00.000Z" },
      }),
    ).toEqual([]);
  });

  it("never suggests a message to a person", () => {
    const entries = approvals("email", Array(10).fill("approved"));
    expect(
      promotionSuggestions(entries, { rules: DEFAULT_GATES, dismissedPromotions: {} }),
    ).toEqual([]);
  });
});

it("reads the paused file", () => {
  expect(pausedSince(undefined)).toBeNull();
  expect(pausedSince("")).toBeNull();
  expect(pausedSince("2026-12-16T09:00:00.000Z\n")).toBe("2026-12-16T09:00:00.000Z");
});

it("names, finds and prunes backups", () => {
  const now = "2026-12-16T09:05:07.000Z";
  expect(backupFileName(now, false)).toBe("2026-12-16.tar.gz");
  expect(backupFileName(now, true)).toBe("2026-12-16-090507.tar.gz");
  expect(hasBackupFor(["2026-12-16-090507.tar.gz"], now)).toBe(true);
  expect(hasBackupFor(["2026-12-15.tar.gz", "notes.txt"], now)).toBe(false);
  const names = Array.from(
    { length: 16 },
    (_, day) => `2026-12-${String(day + 1).padStart(2, "0")}.tar.gz`,
  );
  expect(backupsToPrune([...names, "notes.txt"])).toEqual([
    "2026-12-02.tar.gz",
    "2026-12-01.tar.gz",
  ]);
});
