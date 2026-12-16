/**
 * The folders LazOS's mail agents run in. Both read untrusted email, so each folder's Claude
 * project settings allow only the tools its role needs and deny the dangerous rest; anything else
 * asks the person, since both run in approval-required mode. Deny beats allow in Claude Code,
 * including T3's own pre-approval of its MCP tools.
 */
export type LazosAgentRole = "inbox" | "send";

export const LAZOS_AGENT_ROLES: ReadonlyArray<LazosAgentRole> = ["inbox", "send"];
export const LAZOS_AGENTS_DIR = "agents";

/** Claude Code's names for the claude.ai Gmail connector and T3's own MCP server. */
const gmail = (tool: string) => `mcp__claude_ai_Gmail__${tool}`;
const t3 = (tool: string) => `mcp__t3-code__${tool}`;

const GMAIL_TOOLS = [
  "apply_sensitive_message_label",
  "apply_sensitive_thread_label",
  "create_draft",
  "create_label",
  "delete_draft",
  "delete_label",
  "download_gmail_attachment",
  "forward",
  "get_draft",
  "get_message",
  "get_thread",
  "label_message",
  "label_thread",
  "list_drafts",
  "list_labels",
  "mark_message_spam",
  "mark_thread_spam",
  "reply",
  "search_threads",
  "send_message",
  "trash_message",
  "trash_thread",
  "unlabel_message",
  "unlabel_thread",
  "unmark_message_spam",
  "unmark_thread_spam",
  "untrash_message",
  "untrash_thread",
  "update_draft",
  "update_label",
  "update_message_labels",
] as const;

/** Every tool T3's MCP server offers. A test fails when one is added without a decision here. */
export const T3_MCP_TOOLS: ReadonlyArray<string> = [
  "preview_dialog",
  "preview_status",
  "preview_open",
  "preview_navigate",
  "preview_resize",
  "preview_set_appearance",
  "preview_act",
  "preview_evaluate",
  "preview_wait_for",
  "preview_recording_start",
  "preview_recording_stop",
  "preview_snapshot",
  "orchestrator_capabilities",
  "delegate_task",
  "task_status",
  "task_cancel",
  "t3_workflow_stop",
  "t3_background_wait",
  "schedule_task",
  "list_scheduled_tasks",
  "delete_scheduled_task",
  "request_secret",
  "create_threads",
  "t3_thread_list",
  "t3_thread_read",
  "t3_thread_update",
  "t3_thread_send",
  "t3_thread_wait",
  "t3_thread_interrupt",
  "t3_thread_force_stop",
  "t3_environment_links",
  "t3_environment_link",
  "t3_environment_unlink",
  "t3_thread_handoff",
  "run_scheduled_task_now",
  "t3_thread_search",
  "t3_thread_configure",
  "t3_thread_transfer",
  "t3_thread_organize",
  "t3_thread_group",
  "t3_pending_request",
  "t3_queue",
  "t3_submit_output",
  "t3_workflow",
  "t3_attachment_prepare_upload",
  "t3_attachment_discard",
  "t3_thread_send_attachments",
  "t3_thread_launch",
  "t3_thread_import",
  "t3_project_list",
  "t3_project_read",
  "t3_project_create",
  "t3_project_update",
  "t3_project_delete",
  "t3_project_clone",
  "t3_feedback",
  "t3_environment_read",
  "t3_environment_preferences_update",
  "t3_mcp_servers_read",
  "t3_mcp_server_update",
  "t3_theme_read",
  "t3_theme_set",
  "t3_preview_list",
  "t3_preview_close",
  "t3_worktree_handoff",
  "t3_worktree_status",
  "t3_worktree_list",
  "t3_board_list",
  "t3_board_create",
  "t3_board_move",
  "lazos_replies_list",
  "lazos_reply_upsert",
  "lazos_reply_resolve",
  "lazos_reply_send_report",
  "lazos_gmail_setup",
  "link_pull_request",
  "link_pull_requests",
  "unlink_pull_request",
  "unlink_pull_requests",
  "list_thread_pull_requests",
  "watch_pull_request",
  "unwatch_pull_request",
  "write_pull_request_guides",
  "read_pull_request_guide",
  "pull_request_read",
  "pull_request_list",
  "pull_request_create",
  "pull_request_update",
  "pull_request_respond",
  "pull_request_review",
  "pull_request_merge",
  "ci_logs",
  "ci_rerun",
  "list_issues",
  "read_issue",
  "create_issue",
  "comment_on_issue",
  "set_issue_state",
  "link_issue",
  "unlink_issue",
  "list_thread_issues",
  "device_list",
  "device_open",
  "device_close",
  "device_screenshot",
  "send_to_user",
  "html_render",
  "html_preview",
];

const ROLE_GMAIL: Record<LazosAgentRole, ReadonlyArray<string>> = {
  inbox: ["search_threads", "get_thread", "get_message"],
  send: ["get_thread", "get_message", "reply", "update_message_labels"],
};

const ROLE_T3: Record<LazosAgentRole, ReadonlyArray<string>> = {
  inbox: ["lazos_replies_list", "lazos_reply_upsert", "lazos_reply_resolve"],
  send: ["lazos_reply_send_report"],
};

const BUILTIN_DENIED = [
  "Bash",
  "Write",
  "Edit",
  "NotebookEdit",
  "WebFetch",
  "WebSearch",
  "Task",
  "Agent",
];

export interface LazosAgentSettings {
  readonly permissions: {
    readonly allow: ReadonlyArray<string>;
    readonly deny: ReadonlyArray<string>;
    readonly disableBypassPermissionsMode: "disable";
  };
}

/** `.claude/settings.json` for a role's folder. Reads inside the folder need no rule. */
export function lazosAgentSettings(role: LazosAgentRole): LazosAgentSettings {
  const gmailAllowed = ROLE_GMAIL[role];
  const t3Allowed = ROLE_T3[role];
  return {
    permissions: {
      allow: [...gmailAllowed.map(gmail), ...t3Allowed.map(t3)],
      deny: [
        ...BUILTIN_DENIED,
        ...GMAIL_TOOLS.filter((tool) => !gmailAllowed.includes(tool)).map(gmail),
        "mcp__claude_ai_Slack",
        ...T3_MCP_TOOLS.filter((tool) => !t3Allowed.includes(tool)).map(t3),
      ],
      // Even if the person switches a thread here to Full access, nothing skips these rules.
      disableBypassPermissionsMode: "disable",
    },
  };
}

export function serializeLazosAgentSettings(settings: LazosAgentSettings): string {
  return `${JSON.stringify(settings, null, 2)}\n`;
}

/**
 * Claude Code ignores a folder's `permissions.allow` until the folder is trusted, so each role
 * folder gets `hasTrustDialogAccepted` in Claude's own `.claude.json`. Returns the new contents,
 * or `null` when nothing changes or the file isn't a JSON object (never overwrite what we can't read).
 */
export function trustClaudeProjects(
  contents: string,
  folders: ReadonlyArray<string>,
): string | null {
  let config: unknown;
  try {
    config = JSON.parse(contents);
  } catch {
    return null;
  }
  if (typeof config !== "object" || config === null || Array.isArray(config)) return null;
  const root = config as Record<string, unknown>;
  const projects =
    typeof root.projects === "object" && root.projects !== null && !Array.isArray(root.projects)
      ? (root.projects as Record<string, unknown>)
      : {};
  let changed = false;
  const next: Record<string, unknown> = { ...projects };
  for (const folder of folders) {
    const entry = projects[folder];
    const current =
      typeof entry === "object" && entry !== null && !Array.isArray(entry)
        ? (entry as Record<string, unknown>)
        : {};
    if (current.hasTrustDialogAccepted === true) continue;
    next[folder] = { ...current, hasTrustDialogAccepted: true };
    changed = true;
  }
  return changed ? `${JSON.stringify({ ...root, projects: next }, null, 2)}\n` : null;
}
