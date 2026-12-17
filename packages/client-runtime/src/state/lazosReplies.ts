import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import { createEnvironmentRpcCommand } from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";

/** The server owns LazOS replies.json, which its Gmail sender also writes; clients go through it. */
export function createLazosRepliesAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    resolve: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:lazos:replies-resolve",
      tag: WS_METHODS.lazosRepliesResolve,
    }),
    polish: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:lazos:replies-polish",
      tag: WS_METHODS.lazosRepliesPolish,
    }),
    /** One-click Gmail and Slack setup from Home. */
    setup: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:lazos:setup-start",
      tag: WS_METHODS.lazosSetupStart,
    }),
    /** Gates, Pause all agents and backups. */
    control: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:lazos:control",
      tag: WS_METHODS.lazosControl,
    }),
  };
}
