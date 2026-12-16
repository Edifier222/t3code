import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/** Agents propose and Watches report outside this client, so the read refreshes. */
const PROJECTS_REFRESH_MS = 60_000;

export function createLazosProjectsAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** Home and the Projects page share this view of `projects.json` over the Brain. */
    get: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:lazos:projects-get",
      tag: WS_METHODS.lazosProjectsGet,
      staleTimeMs: 0,
      refreshIntervalMs: PROJECTS_REFRESH_MS,
    }),
    trail: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:lazos:projects-trail",
      tag: WS_METHODS.lazosProjectsTrail,
      staleTimeMs: 0,
    }),
    resolve: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:lazos:projects-resolve",
      tag: WS_METHODS.lazosProjectsResolve,
    }),
  };
}
