import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/** The chief of staff posts on its own schedule, so the feed refreshes. */
const CHIEF_REFRESH_MS = 30_000;

export function createLazosChiefAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return {
    get: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:lazos:chief-get",
      tag: WS_METHODS.lazosChiefGet,
      staleTimeMs: 0,
      refreshIntervalMs: CHIEF_REFRESH_MS,
    }),
    resolve: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:lazos:chief-resolve",
      tag: WS_METHODS.lazosChiefResolve,
    }),
    /** The pinned chief of staff chat, made the first time. */
    openChat: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:lazos:chief-chat",
      tag: WS_METHODS.lazosChiefChat,
    }),
  };
}
