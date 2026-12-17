import { describe, expect, it } from "vite-plus/test";

import { planAlerts } from "./lazosAlerts.ts";
import type { NeedsYouItem } from "./lazosHome.ts";

const item = (key: string) =>
  ({
    kind: "judge-unavailable",
    key,
    at: "2026-12-16T10:00:00.000Z",
    reason: "",
  }) satisfies NeedsYouItem;

describe("planAlerts", () => {
  it("records what already waits on the first run without alerting", () => {
    const plan = planAlerts({ items: [item("a")], ledger: null, budget: 10, day: "2026-12-16" });
    expect(plan.alert).toEqual([]);
    expect(plan.ledger).toEqual({ day: "2026-12-16", sent: 0, seen: ["a"] });
  });

  it("alerts new items once, within the day's budget, and passes over the rest for good", () => {
    const ledger = { day: "2026-12-16", sent: 1, seen: ["a"] };
    const items = [item("a"), item("b"), item("c"), item("d")];
    const plan = planAlerts({ items, ledger, budget: 2, day: "2026-12-16" });
    expect(plan.alert.map((entry) => entry.key)).toEqual(["b"]);
    expect(plan.ledger).toEqual({ day: "2026-12-16", sent: 2, seen: ["a", "b", "c", "d"] });

    const nextDay = planAlerts({
      items: [...items, item("e")],
      ledger: plan.ledger,
      budget: 2,
      day: "2026-12-17",
    });
    expect(nextDay.alert.map((entry) => entry.key)).toEqual(["e"]);
    expect(nextDay.ledger.sent).toBe(1);
  });

  it("sends nothing when the budget is zero", () => {
    const ledger = { day: "2026-12-16", sent: 0, seen: [] };
    expect(planAlerts({ items: [item("a")], ledger, budget: 0, day: "2026-12-16" }).alert).toEqual(
      [],
    );
  });
});
