import { createBoardAtoms } from "@t3tools/client-runtime/state/board";

import { connectionAtomRuntime } from "../connection/runtime";

export const boardAtoms = createBoardAtoms(connectionAtomRuntime);
