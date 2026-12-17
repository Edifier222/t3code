import { expect, it } from "vite-plus/test";

import {
  boardAgentSettings,
  excludeWithSettings,
  isBoardThread,
  mergeBoardAgentSettings,
} from "./boardAgentSettings.ts";
import { URL_CHECK_BLOCKED_COMMAND } from "./urlCheck.ts";

const hookCommand = "ELECTRON_RUN_AS_NODE=1 '/node' '/lazos/upkeep/lazos-url-check.mjs' || exit 2";

it("lets a Board agent code, test and commit, but asks before pushes, PRs and messages", () => {
  const { permissions, hooks } = boardAgentSettings(hookCommand);
  expect(permissions.allow).toEqual(expect.arrayContaining(["Bash", "Edit", "Write", "WebFetch"]));
  expect(permissions.ask).toEqual(
    expect.arrayContaining([
      "Bash(git push:*)",
      "Bash(gh pr:*)",
      "Bash(gh api:*)",
      "mcp__t3-code__pull_request_create",
      "mcp__t3-code__pull_request_merge",
      "mcp__claude_ai_Gmail",
      "mcp__claude_ai_Slack",
      "mcp__claude_ai_Atlassian_MCP",
    ]),
  );
  expect(permissions.ask).not.toContain("Bash(gh issue:*)");
  expect(permissions.deny).toEqual(["Read(**/.env)", "Read(**/.env.*)"]);
  expect(hooks.PreToolUse[0]?.matcher).toContain("WebFetch");
  expect(hooks.PreToolUse[0]?.hooks[0]?.command).toBe(hookCommand);
  expect(isBoardThread("thread:board:1234")).toBe(true);
  expect(isBoardThread("thread:abc")).toBe(false);
});

it("merges into the person's own file without dropping their entries, and replaces its old hook", () => {
  const theirs = JSON.stringify({
    model: "opus",
    permissions: { allow: ["Bash(make:*)"], ask: ["Bash(rm:*)"], defaultMode: "default" },
    hooks: {
      PreToolUse: [
        { matcher: "Bash", hooks: [{ type: "command", command: "my-hook" }] },
        {
          matcher: "WebFetch",
          hooks: [{ type: "command", command: "'/old-node' '/x/lazos-url-check.mjs' || exit 2" }],
        },
      ],
    },
  });
  const merged = JSON.parse(mergeBoardAgentSettings(theirs, boardAgentSettings(hookCommand))!);
  expect(merged.model).toBe("opus");
  expect(merged.permissions.defaultMode).toBe("default");
  expect(merged.permissions.allow[0]).toBe("Bash(make:*)");
  expect(merged.permissions.allow).toContain("Bash");
  expect(merged.permissions.ask.slice(0, 2)).toEqual(["Bash(rm:*)", "Bash(git push:*)"]);
  expect(
    merged.hooks.PreToolUse.map(
      (entry: { hooks: { command: string }[] }) => entry.hooks[0]!.command,
    ),
  ).toEqual(["my-hook", hookCommand]);

  // Merging again changes nothing, and a blocked check replaces the live one.
  const again = mergeBoardAgentSettings(JSON.stringify(merged), boardAgentSettings(hookCommand));
  expect(JSON.parse(again!)).toEqual(merged);
  const blocked = JSON.parse(
    mergeBoardAgentSettings(again, boardAgentSettings(URL_CHECK_BLOCKED_COMMAND))!,
  );
  expect(blocked.hooks.PreToolUse).toHaveLength(2);
  expect(blocked.hooks.PreToolUse[1].hooks[0].command).toBe(URL_CHECK_BLOCKED_COMMAND);

  expect(mergeBoardAgentSettings(null, boardAgentSettings(hookCommand))).toContain('"Bash"');
  expect(mergeBoardAgentSettings("{ not json", boardAgentSettings(hookCommand))).toBeNull();
  expect(mergeBoardAgentSettings("[]", boardAgentSettings(hookCommand))).toBeNull();
});

it("adds the settings file to git's exclude list once", () => {
  expect(excludeWithSettings("")).toBe(".claude/settings.local.json\n");
  expect(excludeWithSettings("*.log")).toBe("*.log\n.claude/settings.local.json\n");
  expect(excludeWithSettings("*.log\n.claude/settings.local.json\n")).toBeNull();
});
