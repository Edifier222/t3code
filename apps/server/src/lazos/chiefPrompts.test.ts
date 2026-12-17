import { DEFAULT_GATES } from "@t3tools/shared/lazosControl";
import { expect, it } from "vite-plus/test";

import { askRoots, lazosAgentSettings } from "./agentWorkspaces.ts";
import { CHIEF_EVENTS_CORE } from "./chiefPrompts.ts";

type Local = { weekday: number; hour: number; minute: number; day: string };
const chiefEventLines = new Function(`${CHIEF_EVENTS_CORE}\nreturn chiefEventLines;`)() as (
  inputs: Record<string, unknown>,
  nowMs: number,
  local: Local,
) => string[];

const NOW = Date.parse("2026-12-16T15:10:00.000Z");
const inputs = {
  replies: {
    replies: {
      r1: { id: "r1", source: "gmail", status: "open" },
      r2: { id: "r2", source: "slack", status: "sent" },
    },
  },
  today: {
    meetings: {
      list: [
        { id: "m1", startsAt: "2026-12-16T15:20:00.000Z" },
        { id: "m2", startsAt: "2026-12-16T16:00:00.000Z" },
      ],
    },
  },
  github: "https://github.com/o/r/pull/1 FAILURE ready Fix it\n",
  projects: {
    watches: {
      w1: {
        id: "w1",
        report: { flags: [{ issue: "ABC-1", flag: "blocked", status: "In Progress" }] },
      },
    },
  },
  board: {
    cards: { c1: { id: "c1", column: "review" }, c2: { id: "c2", column: "backlog" } },
  },
};

it("wakes the chief on events and on a half-hourly heartbeat during work hours only", () => {
  const working = chiefEventLines(inputs, NOW, {
    weekday: 3,
    hour: 10,
    minute: 10,
    day: "2026-12-16",
  });
  expect(working).toEqual([
    "card c1 review",
    "heartbeat 2026-12-16T10:00",
    "jira w1 ABC-1 blocked In Progress",
    "meeting-soon m1 2026-12-16T15:20:00.000Z",
    "pr https://github.com/o/r/pull/1 FAILURE ready Fix it",
    "reply gmail r1",
  ]);
  const evening = chiefEventLines(inputs, NOW, { weekday: 3, hour: 19, minute: 0, day: "x" });
  expect(evening.some((line) => line.startsWith("heartbeat"))).toBe(false);
  const saturday = chiefEventLines({}, NOW, { weekday: 6, hour: 10, minute: 0, day: "x" });
  expect(saturday).toEqual([]);
});

it("lets the chief read and act inside LazOS, but never send, post, comment or transition", () => {
  const { allow, deny } = lazosAgentSettings(
    "chief",
    DEFAULT_GATES,
    askRoots("/home/me"),
    "check",
  ).permissions;
  expect(allow).toEqual(
    expect.arrayContaining([
      "mcp__claude_ai_Gmail__get_thread",
      "mcp__claude_ai_Slack__slack_read_thread",
      "mcp__claude_ai_Google_Calendar__list_events",
      "mcp__claude_ai_Atlassian_MCP__getJiraIssue",
      "mcp__t3-code__lazos_chief_act",
      "mcp__t3-code__lazos_errand_create",
      "Read(//home/me/work/**)",
    ]),
  );
  expect(deny).toEqual(
    expect.arrayContaining([
      "Bash",
      "Write",
      "mcp__claude_ai_Gmail__reply",
      "mcp__claude_ai_Gmail__send_message",
      "mcp__claude_ai_Slack__slack_send_message",
      "mcp__claude_ai_Atlassian_MCP__addOrEditJiraIssueComment",
      "mcp__claude_ai_Atlassian_MCP__transitionJiraIssue",
      "mcp__claude_ai_Google_Calendar__create_event",
      "mcp__t3-code__t3_board_move",
      "mcp__t3-code__pull_request_create",
      "mcp__t3-code__pull_request_respond",
      "mcp__claude_ai_Google_Docs",
      "Read(//home/me/work/personal/**)",
    ]),
  );
});
