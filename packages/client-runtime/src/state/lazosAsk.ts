import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/** The Ask thread and the sender pass change `ask.json` outside this client, so the read refreshes. */
const ASK_REFRESH_MS = 30_000;

export function createLazosAskAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return {
    /** Home's Needs you and the Ask page share this read of `ask.json`. */
    get: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:lazos:ask-get",
      tag: WS_METHODS.lazosAskGet,
      staleTimeMs: 0,
      refreshIntervalMs: ASK_REFRESH_MS,
    }),
    resolve: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:lazos:ask-resolve",
      tag: WS_METHODS.lazosAskResolve,
    }),
    open: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:lazos:ask-open",
      tag: WS_METHODS.lazosAskOpen,
    }),
  };
}
