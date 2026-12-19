// Measures one relation at a time for run.mjs, on a thread of its own: a
// route search keeps its thread busy until it ends.
import { parentPort } from "node:worker_threads"
import { replayTransport } from "../support/recordings.mjs"
import { measureRelation } from "./measure.mjs"
import { loadRecording } from "./recordings.mjs"

parentPort.on("message", async ({ relationId, limits }) => {
    try {
        parentPort.postMessage({ relationId, result: await measureRelation(relationId, replayTransport(loadRecording(relationId)), limits) })
    } catch (error) {
        parentPort.postMessage({ relationId, error: `${error?.name ?? "Error"}: ${error?.message ?? error}` })
    }
})
