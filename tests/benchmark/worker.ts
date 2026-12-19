// Measures one relation at a time for run.ts, on a thread of its own: a
// route search keeps its thread busy until it ends.
import { parentPort } from "node:worker_threads"
import { replayTransport } from "../support/recordings.ts"
import { measureRelation } from "./measure.ts"
import { loadRecording } from "./recordings.ts"

// run.ts starts this file as a worker, which has a parent port
parentPort!.on("message", async ({ relationId, limits }) => {
    try {
        parentPort!.postMessage({ relationId, result: await measureRelation(relationId, replayTransport(loadRecording(relationId)), limits) })
    } catch (error) {
        parentPort!.postMessage({ relationId, error: `${(error as Error | null)?.name ?? "Error"}: ${(error as Error | null)?.message ?? error}` })
    }
})
