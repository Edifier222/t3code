import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export interface ThreadWorkspaceSeeder {
  readonly seed: (input: {
    readonly threadId: string;
    readonly worktreePath: string;
  }) => Effect.Effect<void>;
}

/**
 * Writes files a thread's agent needs into its worktree after checkout and before the agent
 * starts, such as per-folder agent settings. It must not fail the launch. Default: nothing.
 */
export class ThreadWorkspaceSeed extends Context.Reference<ThreadWorkspaceSeeder>(
  "t3/orchestration/ThreadWorkspaceSeed",
  { defaultValue: () => ({ seed: () => Effect.void }) },
) {}
