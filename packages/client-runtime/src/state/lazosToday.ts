import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/** Agents propose and record meetings outside this client, so the read refreshes. */
const TODAY_REFRESH_MS = 30_000;

export function createLazosTodayAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return {
    /** Home's Needs you and the Today page share this read of `today.json`. */
    get: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:lazos:today-get",
      tag: WS_METHODS.lazosTodayGet,
      staleTimeMs: 0,
      refreshIntervalMs: TODAY_REFRESH_MS,
    }),
    resolve: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:lazos:today-resolve",
      tag: WS_METHODS.lazosTodayResolve,
    }),
  };
}
