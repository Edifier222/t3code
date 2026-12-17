import { URL_CHECK_BLOCKED_COMMAND, URL_CHECK_FILE_NAME, URL_CHECK_TOOLS } from "./urlCheck.ts";

/** Claude Code's per-folder settings that are never committed; LazOS also git-excludes it. */
export const BOARD_SETTINGS_FILE = ".claude/settings.local.json";

/** Board agent threads, whoever filed the card. */
export const isBoardThread = (threadId: string) => threadId.startsWith("thread:board:");

const t3 = (tool: string) => `mcp__t3-code__${tool}`;

/**
 * What a Board card's agent may do in its worktree, per the user's explicit ruling: everything
 * except putting work in front of others. Pushes and PRs ask; messages to people (Gmail, Slack,
 * Atlassian) ask under their standing approval rule. Ask beats allow, but Bash prefix rules are
 * best effort: a command can reach `git push` in ways a prefix doesn't see.
 */
export function boardAgentSettings(urlCheckCommand: string) {
  return {
    permissions: {
      allow: ["Read", "Edit", "Write", "Glob", "Grep", "WebSearch", "WebFetch", "Bash"],
      ask: [
        "Bash(git push:*)",
        "Bash(gh pr:*)",
        "Bash(gh api:*)",
        ...["create", "update", "merge", "respond", "review"].map((verb) =>
          t3(`pull_request_${verb}`),
        ),
        "mcp__claude_ai_Gmail",
        "mcp__claude_ai_Slack",
        "mcp__claude_ai_Atlassian_MCP",
      ],
      deny: ["Read(**/.env)", "Read(**/.env.*)"],
    },
    hooks: {
      PreToolUse: [
        {
          matcher: URL_CHECK_TOOLS.join("|"),
          hooks: [{ type: "command" as const, command: urlCheckCommand }],
        },
      ],
    },
  };
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];

/** A hook entry LazOS wrote before, possibly with an older Node path: replaced, not kept twice. */
const isOurHook = (entry: unknown) =>
  isObject(entry) &&
  Array.isArray(entry.hooks) &&
  entry.hooks.some(
    (hook) =>
      isObject(hook) &&
      typeof hook.command === "string" &&
      (hook.command.includes(URL_CHECK_FILE_NAME) || hook.command === URL_CHECK_BLOCKED_COMMAND),
  );

/**
 * Adds LazOS's rules to the settings already in the file and keeps every entry of the person's
 * own. Returns `null` when the file isn't a JSON object (never overwrite what we can't read).
 */
export function mergeBoardAgentSettings(
  existing: string | null,
  ours: ReturnType<typeof boardAgentSettings>,
): string | null {
  let current: unknown = {};
  if (existing !== null && existing.trim() !== "") {
    try {
      current = JSON.parse(existing);
    } catch {
      return null;
    }
  }
  if (!isObject(current)) return null;
  const permissions = isObject(current.permissions) ? current.permissions : {};
  const union = (key: "allow" | "ask" | "deny") => {
    const theirs = strings(permissions[key]);
    return [...theirs, ...ours.permissions[key].filter((rule) => !theirs.includes(rule))];
  };
  const hooks = isObject(current.hooks) ? current.hooks : {};
  const preToolUse = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : [];
  const merged = {
    ...current,
    permissions: { ...permissions, allow: union("allow"), ask: union("ask"), deny: union("deny") },
    hooks: {
      ...hooks,
      PreToolUse: [...preToolUse.filter((entry) => !isOurHook(entry)), ...ours.hooks.PreToolUse],
    },
  };
  return `${JSON.stringify(merged, null, 2)}\n`;
}

/** Appends the settings file to a repository's exclude list; `null` when it is already there. */
export function excludeWithSettings(contents: string): string | null {
  const lines = contents.split(/\r?\n/).map((line) => line.trim());
  if (lines.includes(BOARD_SETTINGS_FILE) || lines.includes(`/${BOARD_SETTINGS_FILE}`)) return null;
  const separator = contents === "" || contents.endsWith("\n") ? "" : "\n";
  return `${contents}${separator}${BOARD_SETTINGS_FILE}\n`;
}
