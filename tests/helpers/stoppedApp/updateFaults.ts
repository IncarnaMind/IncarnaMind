/** Counts and stops the writes of the thread it is loaded in, before anything there writes. */
import { workerData } from "node:worker_threads";
import { armFault, countWrites, type Fault, untouched, writesSoFar } from "./faults";

const { root, notes, fault } = workerData as { root: string; notes: string; fault: Fault | null };
const tell = (said: object) =>
  untouched.writeFileSync(notes, `${JSON.stringify(said)}\n`, { flag: "a" });

countWrites(root);
armFault(fault, (what) => tell({ said: "met", what }));
process.once("exit", () => tell({ said: "over", writes: writesSoFar() }));
