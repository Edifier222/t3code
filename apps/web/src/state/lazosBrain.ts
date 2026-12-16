import { createLazosBrainAtoms } from "@t3tools/client-runtime/state/lazosBrain";

import { connectionAtomRuntime } from "../connection/runtime";

export const lazosBrain = createLazosBrainAtoms(connectionAtomRuntime);
