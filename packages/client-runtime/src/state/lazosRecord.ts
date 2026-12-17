import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/** Agents propose impact lines outside this client, so the read refreshes. */
const RECORD_REFRESH_MS = 60_000;

export function createLazosRecordAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    get: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:lazos:record-get",
      tag: WS_METHODS.lazosRecordGet,
      staleTimeMs: 0,
      refreshIntervalMs: RECORD_REFRESH_MS,
    }),
    /** A report built from the Record on request, or a saved one; read-only. */
    report: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:lazos:record-report",
      tag: WS_METHODS.lazosRecordReport,
      staleTimeMs: 0,
    }),
    resolve: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:lazos:record-resolve",
      tag: WS_METHODS.lazosRecordResolve,
    }),
  };
}
