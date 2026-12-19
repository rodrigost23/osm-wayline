// Runs the engine (src/engine) off the main thread, so that the page
// stays responsive. The search for the route, which can take very long, runs
// in one more worker, so that the engine stays free as well.
//
// Messages in: { id, method, model } to call the engine, and
// { type: "cancel", id } to stop that call (see the engine's signal).
import { createEngine } from "./engine/engine.ts"
import { createRouteSearcher } from "./routeSearcher.ts"
import type { Engine, MethodName } from "./engine/engine.ts"

// A message from the page: a call of the engine, or the cancelling of one.
type WorkerMessage = { type: "cancel"; id: number } | { type?: undefined; id: number; method: MethodName; model: Parameters<Engine["dispatch"]>[1] }

const routeSearch = createRouteSearcher()
const engine = createEngine({ log: (message) => console.debug(message), ...(routeSearch && { routeSearch }) })

// the calls that are running: id -> AbortController
const running = new Map<number, AbortController>()

self.onmessage = async (e: MessageEvent) => {
    // TODO(ts-migration): cast to WorkerMessage, not checked
    if ((e.data as WorkerMessage).type === "cancel") {
        // TODO(ts-migration): cast to WorkerMessage, not checked
        running.get((e.data as WorkerMessage).id)?.abort()
        return
    }

    // TODO(ts-migration): cast to Extract<WorkerMessage, { method: MethodName }>, not checked
    const { id, method, model } = e.data as Extract<WorkerMessage, { method: MethodName }>
    const controller = new AbortController()
    running.set(id, controller)
    const envelope = await engine.dispatch(method, model, { signal: controller.signal })
    running.delete(id)
    self.postMessage({ type: "result", id, envelope })
}

self.postMessage({ type: "status", stage: "ready" })
