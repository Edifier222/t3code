import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { WEB_CHECK_FILE_NAME } from "@t3tools/shared/lazosControl";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as NodeOS from "node:os";

import * as ServerConfig from "../config.ts";
import {
  ThreadWorkspaceSeed,
  type ThreadWorkspaceSeeder,
} from "../orchestration-v2/ThreadWorkspaceSeed.ts";
import * as ProcessRunner from "../processRunner.ts";
import { trustClaudeProjects } from "./agentWorkspaces.ts";
import {
  BOARD_SETTINGS_FILE,
  boardAgentSettings,
  excludeWithSettings,
  isBoardThread,
  mergeBoardAgentSettings,
} from "./boardAgentSettings.ts";
import { UPKEEP_DIR } from "./schedulerUpkeep.ts";
import {
  buildUrlCheckScript,
  URL_CHECK_BLOCKED_COMMAND,
  URL_CHECK_FILE_NAME,
  urlCheckHookCommand,
} from "./urlCheck.ts";

/**
 * Before a Board card's agent starts, its worktree gets `.claude/settings.local.json` with the
 * Board rules, git-excluded first so it can never be committed. Any failure leaves the file out,
 * and the agent then asks for each step as its approval-required mode does.
 */
const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processes = yield* ProcessRunner.ProcessRunner;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const write = (filePath: string, contents: string) =>
    writeFileStringAtomically({ filePath, contents }).pipe(Effect.provide(context));
  const readOrEmpty = (filePath: string) =>
    fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));

  const urlCheckCommand = Effect.gen(function* () {
    if (yield* fs.exists(path.join(config.lazosDir, WEB_CHECK_FILE_NAME)))
      return URL_CHECK_BLOCKED_COMMAND;
    const script = path.join(config.lazosDir, UPKEEP_DIR, URL_CHECK_FILE_NAME);
    if (!(yield* fs.exists(script))) {
      yield* fs.makeDirectory(path.dirname(script), { recursive: true });
      yield* write(script, buildUrlCheckScript());
    }
    return urlCheckHookCommand(process.execPath, script);
  });

  const seed = Effect.fn("BoardWorkspaceSeed.seed")(function* (worktreePath: string) {
    const gitPath = yield* processes.run({
      command: "git",
      args: ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"],
      cwd: worktreePath,
    });
    const excludePath = gitPath.stdout.trim();
    if (gitPath.code !== 0 || excludePath === "") return;
    const exclude = excludeWithSettings(yield* readOrEmpty(excludePath));
    if (exclude !== null) {
      yield* fs.makeDirectory(path.dirname(excludePath), { recursive: true });
      yield* write(excludePath, exclude);
    }

    const settingsPath = path.join(worktreePath, BOARD_SETTINGS_FILE);
    const existing = (yield* fs.exists(settingsPath))
      ? yield* fs.readFileString(settingsPath)
      : null;
    const merged = mergeBoardAgentSettings(existing, boardAgentSettings(yield* urlCheckCommand));
    if (merged === null) {
      yield* Effect.logWarning("LazOS left a Board worktree's Claude settings alone: not JSON", {
        settingsPath,
      });
      return;
    }
    yield* fs.makeDirectory(path.dirname(settingsPath), { recursive: true });
    yield* write(settingsPath, merged);

    // Claude applies a folder's allow rules only once the folder is trusted in `.claude.json`.
    const claudeJson = path.join(
      yield* Config.String("CLAUDE_CONFIG_DIR").pipe(Config.withDefault(NodeOS.homedir())),
      ".claude.json",
    );
    const real = yield* fs.realPath(worktreePath).pipe(Effect.orElseSucceed(() => worktreePath));
    const trusted = trustClaudeProjects(yield* fs.readFileString(claudeJson), [
      ...new Set([worktreePath, real]),
    ]);
    if (trusted !== null) yield* write(claudeJson, trusted);
  });

  const service: ThreadWorkspaceSeeder = {
    seed: ({ threadId, worktreePath }) =>
      isBoardThread(threadId)
        ? seed(worktreePath).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("LazOS could not write a Board worktree's Claude settings", {
                worktreePath,
                cause,
              }),
            ),
          )
        : Effect.void,
  };
  return service;
});

export const layer = Layer.effect(ThreadWorkspaceSeed, make).pipe(
  Layer.provide(ProcessRunner.layer),
);
