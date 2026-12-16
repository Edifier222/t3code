import { createLazosProjectsAtoms } from "@t3tools/client-runtime/state/lazosProjects";

import { connectionAtomRuntime } from "../connection/runtime";

export const lazosProjects = createLazosProjectsAtoms(connectionAtomRuntime);
