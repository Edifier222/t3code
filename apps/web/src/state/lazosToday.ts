import { createLazosTodayAtoms } from "@t3tools/client-runtime/state/lazosToday";

import { connectionAtomRuntime } from "../connection/runtime";

export const lazosToday = createLazosTodayAtoms(connectionAtomRuntime);
