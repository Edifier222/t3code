import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { ReplyAgentResolution } from "../mcp/toolkits/lazos/tools.ts";
import { DEFAULT_GATES, parseGatesFile } from "@t3tools/shared/lazosControl";

import {
  askRoots,
  gateKindOfRequest,
  lazosAgentSettings,
  planAboutMeSync,
  trustClaudeProjects,
} from "./agentWorkspaces.ts";

it("lets each mail and Slack agent use only its own tools", () => {
  const inbox = lazosAgentSettings("inbox");
  expect(inbox.permissions.allow).toEqual([
    "mcp__claude_ai_Gmail__search_threads",
    "mcp__claude_ai_Gmail__get_thread",
    "mcp__claude_ai_Gmail__get_message",
    "mcp__t3-code__lazos_replies_list",
    "mcp__t3-code__lazos_reply_upsert",
    "mcp__t3-code__lazos_reply_resolve",
    "mcp__t3-code__lazos_brain_search",
    "mcp__t3-code__lazos_brain_get",
    "mcp__t3-code__lazos_brain_propose",
  ]);
  expect(inbox.permissions.deny).toEqual(
    expect.arrayContaining([
      "Bash",
      "Write",
      "WebFetch",
      "Task",
      "mcp__claude_ai_Gmail__reply",
      "mcp__claude_ai_Gmail__send_message",
      "mcp__claude_ai_Gmail__forward",
      "mcp__claude_ai_Gmail__update_message_labels",
      "mcp__claude_ai_Slack",
      "mcp__t3-code__lazos_reply_send_report",
      "mcp__t3-code__lazos_gmail_setup",
      "mcp__t3-code__t3_thread_launch",
      "mcp__t3-code__request_secret",
    ]),
  );

  const send = lazosAgentSettings("send");
  expect(send.permissions.allow).toEqual([
    "mcp__claude_ai_Gmail__get_thread",
    "mcp__claude_ai_Gmail__get_message",
    "mcp__claude_ai_Gmail__reply",
    "mcp__claude_ai_Gmail__update_message_labels",
    "mcp__t3-code__lazos_reply_send_report",
  ]);
  expect(send.permissions.deny).toContain("mcp__claude_ai_Gmail__send_message");
  // An errand's new email: one send, and no way to read any mail.
  const errandSend = lazosAgentSettings("errand-send");
  expect(errandSend.permissions.allow).toEqual([
    "mcp__claude_ai_Gmail__send_message",
    "mcp__t3-code__lazos_reply_send_report",
  ]);
  expect(errandSend.permissions.deny).toEqual(
    expect.arrayContaining([
      "mcp__claude_ai_Gmail__reply",
      "mcp__claude_ai_Gmail__get_message",
      "mcp__claude_ai_Gmail__search_threads",
      "mcp__claude_ai_Slack",
    ]),
  );
  expect(send.permissions.deny).toEqual(
    expect.arrayContaining([
      "mcp__claude_ai_Gmail__search_threads",
      "mcp__claude_ai_Gmail__trash_thread",
      "mcp__t3-code__lazos_reply_resolve",
      "mcp__t3-code__lazos_reply_upsert",
    ]),
  );
  const slackInbox = lazosAgentSettings("slack-inbox");
  expect(slackInbox.permissions.allow).toEqual([
    "mcp__claude_ai_Slack__slack_search_public_and_private",
    "mcp__claude_ai_Slack__slack_read_channel",
    "mcp__claude_ai_Slack__slack_read_thread",
    "mcp__claude_ai_Slack__slack_read_user_profile",
    "mcp__claude_ai_Slack__slack_search_users",
    "mcp__claude_ai_Slack__slack_search_channels",
    "mcp__claude_ai_Slack__slack_list_user_channels",
    "mcp__t3-code__lazos_replies_list",
    "mcp__t3-code__lazos_reply_upsert",
    "mcp__t3-code__lazos_reply_resolve",
    "mcp__t3-code__lazos_brain_search",
    "mcp__t3-code__lazos_brain_get",
    "mcp__t3-code__lazos_brain_propose",
  ]);
  expect(slackInbox.permissions.deny).toEqual(
    expect.arrayContaining([
      "Bash",
      "mcp__claude_ai_Gmail",
      "mcp__claude_ai_Slack__slack_send_message",
      "mcp__claude_ai_Slack__slack_send_message_draft",
      "mcp__claude_ai_Slack__slack_schedule_message",
      "mcp__claude_ai_Slack__slack_add_reaction",
      "mcp__claude_ai_Slack__slack_create_conversation",
      "mcp__t3-code__lazos_reply_send_report",
      "mcp__t3-code__lazos_slack_setup",
    ]),
  );

  const slackSend = lazosAgentSettings("slack-send");
  expect(slackSend.permissions.allow).toEqual([
    "mcp__claude_ai_Slack__slack_send_message",
    "mcp__t3-code__lazos_reply_send_report",
  ]);
  expect(slackSend.permissions.deny).toEqual(
    expect.arrayContaining([
      "mcp__claude_ai_Gmail",
      "mcp__claude_ai_Slack__slack_read_channel",
      "mcp__claude_ai_Slack__slack_read_thread",
      "mcp__claude_ai_Slack__slack_search_public_and_private",
      "mcp__claude_ai_Slack__slack_read_user_profile",
      "mcp__claude_ai_Slack__slack_add_reaction",
      "mcp__claude_ai_Slack__slack_schedule_message",
      "mcp__t3-code__lazos_reply_upsert",
    ]),
  );
  const slackDraft = lazosAgentSettings("slack-draft");
  expect(slackDraft.permissions.allow).toEqual([
    "mcp__claude_ai_Slack__slack_send_message_draft",
    "mcp__t3-code__lazos_reply_send_report",
  ]);
  expect(slackDraft.permissions.deny).toEqual(
    expect.arrayContaining([
      "mcp__claude_ai_Gmail",
      "mcp__claude_ai_Slack__slack_send_message",
      "mcp__claude_ai_Slack__slack_read_thread",
    ]),
  );

  const polish = lazosAgentSettings("polish");
  expect(polish.permissions.allow).toEqual(["mcp__t3-code__lazos_reply_draft_update"]);
  expect(polish.permissions.deny).toEqual(
    expect.arrayContaining([
      "Bash",
      "WebFetch",
      "mcp__claude_ai_Gmail",
      "mcp__claude_ai_Slack",
      "mcp__t3-code__lazos_reply_resolve",
      "mcp__t3-code__lazos_reply_upsert",
      "mcp__t3-code__lazos_reply_send_report",
    ]),
  );
  // Nothing that sends reads the Brain or proposes to it.
  for (const settings of [send, slackSend, slackDraft, polish])
    expect(settings.permissions.deny).toEqual(
      expect.arrayContaining([
        "mcp__t3-code__lazos_brain_search",
        "mcp__t3-code__lazos_brain_get",
        "mcp__t3-code__lazos_brain_propose",
      ]),
    );
  for (const settings of [inbox, send, slackInbox, slackSend, slackDraft, polish])
    expect(
      settings.permissions.allow.filter((rule) => settings.permissions.deny.includes(rule)),
    ).toEqual([]);

  // The Board's goal judge can only hand back its verdict.
  const judge = lazosAgentSettings("board-judge");
  expect(judge.permissions.allow).toEqual(["mcp__t3-code__t3_submit_output"]);
  expect(judge.permissions.deny).toEqual(
    expect.arrayContaining([
      "Bash",
      "Write",
      "mcp__claude_ai_Gmail",
      "mcp__claude_ai_Slack",
      "mcp__t3-code__t3_board_move",
      "mcp__t3-code__t3_thread_send",
      "mcp__claude_ai_Atlassian_MCP__editJiraIssue",
    ]),
  );
});

it("lets an agent only mark a reply answered, never approve or rewrite it", () => {
  const decode = Schema.decodeUnknownOption(ReplyAgentResolution);
  expect(decode({ id: "gmail:t1", action: "answered" })._tag).toBe("Some");
  for (const action of ["approve", "retry", "edit", "reopen", "snooze", "dismiss"])
    expect(decode({ id: "gmail:t1", action })._tag).toBe("None");
  expect(decode({ id: "gmail:t1", action: "answered", draft: "Sure!" })).toEqual(
    decode({ id: "gmail:t1", action: "answered" }),
  );
});

it("trusts only the LazOS folders in Claude's config and keeps everything else", () => {
  const before = JSON.stringify({
    theme: "dark",
    projects: { "/work": { hasTrustDialogAccepted: true, history: [1] }, "/a": { x: 1 } },
  });
  const after = JSON.parse(trustClaudeProjects(before, ["/a", "/b"]) ?? "null");
  expect(after).toEqual({
    theme: "dark",
    projects: {
      "/work": { hasTrustDialogAccepted: true, history: [1] },
      "/a": { x: 1, hasTrustDialogAccepted: true },
      "/b": { hasTrustDialogAccepted: true },
    },
  });
  expect(trustClaudeProjects(JSON.stringify(after), ["/a", "/b"])).toBeNull();
  expect(trustClaudeProjects("not json", ["/a"])).toBeNull();
  expect(trustClaudeProjects("[]", ["/a"])).toBeNull();
});

it("copies the one top-level profile into each inbox role's folder", () => {
  expect(
    planAboutMeSync(
      "me",
      new Map([
        ["inbox", "me"],
        ["slack-inbox", "old me"],
        ["polish", "me"],
      ]),
    ),
  ).toEqual({ contents: "me", writeTo: ["slack-inbox"] });
  expect(planAboutMeSync("me", new Map())).toEqual({
    contents: "me",
    writeTo: ["inbox", "slack-inbox", "polish"],
  });
});

it("moves the first role's profile up when there is no top-level one yet", () => {
  expect(
    planAboutMeSync(
      null,
      new Map([
        ["inbox", null],
        ["slack-inbox", "slack me"],
      ]),
    ),
  ).toEqual({ contents: "slack me", promoteFrom: "slack-inbox", writeTo: ["inbox", "polish"] });
  expect(planAboutMeSync(null, new Map([["inbox", null]]))).toBeNull();
});

it("turns the Gates into each folder's Claude allow, ask and deny lists", () => {
  const send = lazosAgentSettings("send").permissions;
  // The person approved the exact reply in LazOS; marking it read runs by default.
  expect(send.allow).toContain("mcp__claude_ai_Gmail__reply");
  expect(send.allow).toContain("mcp__claude_ai_Gmail__update_message_labels");
  // Other approve-level actions always ask, even where the person's own settings allow them.
  expect(send.ask).toContain("mcp__claude_ai_Atlassian_MCP__addOrEditJiraIssueComment");
  expect(send.ask).not.toContain("mcp__claude_ai_Gmail__reply");
  expect(send.ask).not.toContain("mcp__claude_ai_Gmail__update_message_labels");

  const asked = lazosAgentSettings("send", {
    ...DEFAULT_GATES,
    "mark-read": "approve",
  }).permissions;
  expect(asked.allow).not.toContain("mcp__claude_ai_Gmail__update_message_labels");
  expect(asked.ask).toContain("mcp__claude_ai_Gmail__update_message_labels");

  const draftOnly = lazosAgentSettings("send", {
    ...DEFAULT_GATES,
    email: "draft-only",
  }).permissions;
  expect(draftOnly.allow).not.toContain("mcp__claude_ai_Gmail__reply");
  expect(draftOnly.deny).toContain("mcp__claude_ai_Gmail__reply");

  // Agents that read outside text take no gated action, even one set to run.
  const meetingPrep = lazosAgentSettings("meeting-prep", {
    ...DEFAULT_GATES,
    "jira-status": "run",
  }).permissions;
  expect(meetingPrep.deny).toEqual(
    expect.arrayContaining([
      "mcp__claude_ai_Google_Calendar__create_event",
      "mcp__claude_ai_Atlassian_MCP__transitionJiraIssue",
    ]),
  );
  // Deny rules already covered by a whole server or by Bash aren't repeated.
  expect(meetingPrep.deny).not.toContain("Bash(git push:*)");
  expect(meetingPrep.deny).not.toContain("mcp__claude_ai_Gmail__trash_thread");
});

it("gives the Today roles read-only Calendar and Granola and no way to change the Brain", () => {
  const lookAround = lazosAgentSettings("look-around").permissions;
  expect(lookAround.allow).toEqual([
    "mcp__claude_ai_Google_Calendar__list_events",
    "mcp__claude_ai_Google_Calendar__get_event",
    "mcp__claude_ai_Google_Calendar__search_events",
    "mcp__claude_ai_Granola__search_meetings",
    "mcp__claude_ai_Granola__get_meetings",
    "mcp__claude_ai_Granola__search_transcripts",
    "mcp__t3-code__lazos_today_list",
    "mcp__t3-code__lazos_today_propose",
    "mcp__t3-code__lazos_today_meetings",
    "mcp__t3-code__lazos_brain_search",
    "mcp__t3-code__lazos_brain_get",
  ]);
  expect(lookAround.deny).toEqual(
    expect.arrayContaining([
      "mcp__claude_ai_Gmail",
      "mcp__claude_ai_Slack",
      "mcp__claude_ai_Google_Calendar__create_event",
      "mcp__claude_ai_Google_Calendar__respond_to_event",
      "mcp__claude_ai_Granola__update_summary",
      "mcp__claude_ai_Granola__create_folder",
      "mcp__t3-code__lazos_brain_propose",
      "mcp__t3-code__lazos_reply_upsert",
      "mcp__t3-code__schedule_task",
    ]),
  );
  const templates = lazosAgentSettings("templates").permissions;
  expect(templates.allow).not.toContain("mcp__t3-code__lazos_today_meetings");
  expect(templates.deny).toContain("mcp__t3-code__lazos_today_meetings");
});

it("lets the Ask thread read widely but send, post or write nothing, and read SOPs only via LazOS", () => {
  const ask = lazosAgentSettings("ask", DEFAULT_GATES, askRoots("/home/me")).permissions;
  expect(ask.allow).toEqual(
    expect.arrayContaining([
      "Read(//home/me/work/**)",
      "mcp__claude_ai_Slack__slack_search_users",
      "mcp__claude_ai_Outdoorsy_Internal_MCP__redshift_query",
      "mcp__claude_ai_Outdoorsy_Internal_MCP__wiki_search",
      "mcp__claude_ai_Atlassian_MCP__getJiraIssue",
      "mcp__t3-code__lazos_errand_create",
      "mcp__t3-code__lazos_sop_read",
    ]),
  );
  expect(ask.deny).toEqual(
    expect.arrayContaining([
      "Bash",
      "Write",
      "WebFetch",
      "Read(//home/me/work/outdoorsy/trust-safety/**)",
      "Read(//home/me/work/personal/**)",
      "Read(**/.env)",
      "Read(//home/me/work/**/.env)",
      "Read(//home/me/work/**/.env.*)",
      "mcp__claude_ai_Gmail",
      "mcp__claude_ai_Notion",
      "mcp__claude_ai_Google_Docs",
      "mcp__claude_ai_Microsoft_365",
      "mcp__claude_ai_Outdoorsy_Internal_MCP__get_user",
      "mcp__claude_ai_Atlassian_MCP__executeRead",
      "mcp__claude_ai_Slack__slack_send_message",
      "mcp__claude_ai_Slack__slack_send_message_draft",
      "mcp__claude_ai_Outdoorsy_Internal_MCP__slack_send_message",
      "mcp__claude_ai_Outdoorsy_Internal_MCP__cortex_store_context",
      "mcp__claude_ai_Atlassian_MCP__addOrEditJiraIssueComment",
      "mcp__claude_ai_Atlassian_MCP__transitionJiraIssue",
      "mcp__claude_ai_Atlassian_MCP__createJiraIssue",
      "mcp__claude_ai_Google_Calendar__create_event",
      "mcp__claude-artifacts",
      "mcp__t3-code__lazos_replies_list",
      "mcp__t3-code__lazos_reply_upsert",
      "mcp__t3-code__t3_thread_send",
      "mcp__t3-code__pull_request_create",
    ]),
  );
  expect(ask.ask).toEqual([]);
  // Every other role reads outside text, so none may touch SOPs or start errands.
  for (const role of ["inbox", "slack-inbox", "look-around", "templates"] as const)
    expect(lazosAgentSettings(role).permissions.deny).toEqual(
      expect.arrayContaining(["mcp__t3-code__lazos_errand_create", "mcp__t3-code__lazos_sop_read"]),
    );
});

it("lets the Watch and Projects agents read Jira and Slack and only report or propose", () => {
  const watch = lazosAgentSettings("sprint-watch").permissions;
  expect(watch.allow).toEqual([
    "mcp__claude_ai_Atlassian_MCP__getAccessibleAtlassianResources",
    "mcp__claude_ai_Atlassian_MCP__atlassianUserInfo",
    "mcp__claude_ai_Atlassian_MCP__searchJiraIssuesUsingJql",
    "mcp__claude_ai_Atlassian_MCP__getJiraIssue",
    "mcp__t3-code__lazos_projects_list",
    "mcp__t3-code__lazos_watch_report",
    "mcp__t3-code__lazos_brain_search",
    "mcp__t3-code__lazos_brain_get",
  ]);
  const review = lazosAgentSettings("projects").permissions;
  expect(review.allow).toEqual(
    expect.arrayContaining([
      "mcp__claude_ai_Slack__slack_read_thread",
      "mcp__claude_ai_Atlassian_MCP__listJiraIssueComments",
      "mcp__t3-code__lazos_project_propose",
    ]),
  );
  for (const { deny, ask } of [watch, review]) {
    expect(deny).toEqual(
      expect.arrayContaining([
        "mcp__claude_ai_Atlassian_MCP__addOrEditJiraIssueComment",
        "mcp__claude_ai_Atlassian_MCP__transitionJiraIssue",
        "mcp__claude_ai_Atlassian_MCP__editJiraIssue",
        "mcp__claude_ai_Atlassian_MCP__executeWrite",
        "mcp__claude_ai_Gmail",
        "mcp__claude_ai_Outdoorsy_Internal_MCP__slack_send_message",
        "mcp__claude_ai_Google_Drive",
        "mcp__t3-code__lazos_brain_propose",
        "mcp__t3-code__lazos_errand_create",
        "Bash",
      ]),
    );
    expect(ask).toEqual([]);
  }
  expect(watch.deny).toEqual(
    expect.arrayContaining(["mcp__claude_ai_Slack", "mcp__t3-code__lazos_project_propose"]),
  );
  expect(review.deny).toEqual(
    expect.arrayContaining([
      "mcp__claude_ai_Slack__slack_send_message",
      "mcp__claude_ai_Slack__slack_add_reaction",
      "mcp__t3-code__lazos_watch_report",
    ]),
  );
});

it("never lets a hand-edited gates.json loosen a message or allow deleting mail", () => {
  const gates = parseGatesFile(
    JSON.stringify({ rules: { email: "run", "slack-message": "run", "mail-delete": "run" } }),
  );
  expect(gates.rules.email).toBe("approve");
  expect(gates.rules["mail-delete"]).toBe("forbidden");
  const slackSend = lazosAgentSettings("slack-send", gates.rules).permissions;
  expect(slackSend.allow).toContain("mcp__claude_ai_Slack__slack_send_message");
  const send = lazosAgentSettings("send", gates.rules).permissions;
  expect(send.deny).toEqual(
    expect.arrayContaining([
      "mcp__claude_ai_Gmail__trash_message",
      "mcp__claude_ai_Gmail__trash_thread",
    ]),
  );
});

it("finds the Gate kind an approval prompt names", () => {
  expect(gateKindOfRequest("Claude wants to use mcp__claude_ai_Gmail__update_message_labels")).toBe(
    "mark-read",
  );
  expect(gateKindOfRequest("git push origin feature")).toBe("pr-push");
  expect(gateKindOfRequest("Read about-me.md")).toBeNull();
});
