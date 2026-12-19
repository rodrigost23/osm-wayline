// Measures one relation at a time for run.ts, on a thread of its own: a
// route search keeps its thread busy until it ends.
import { parentPort } from "node:worker_threads"
import { replayTransport } from "../support/recordings.ts"
import { measureRelation } from "./measure.ts"
import { loadRecording } from "./recordings.ts"

// run.ts starts this file as a worker, which has a parent port
const port = parentPort
if (!port) throw new Error("this file runs as a worker of run.ts")
port.on("message", async ({ relationId, limits }) => {
    try {
        port.postMessage({ relationId, result: await measureRelation(relationId, replayTransport(loadRecording(relationId)), limits) })
    } catch (error) {
        // TODO(ts-migration): the thrown value is assumed to have this shape, not checked
        port.postMessage({ relationId, error: `${(error as Error | null)?.name ?? "Error"}: ${(error as Error | null)?.message ?? error}` })
    }
})
