// Runs the engine (src/engine) off the main thread, so that the page
// stays responsive. The search for the route, which can take very long, runs
// in one more worker, so that the engine stays free as well.
//
// Messages in: { id, method, model } to call the engine, and
// { type: "cancel", id } to stop that call (see the engine's signal).
import { createEngine } from "./engine/engine.js"
import { createRouteSearcher } from "./routeSearcher.js"

const routeSearch = createRouteSearcher()
const engine = createEngine({ log: (message) => console.debug(message), ...(routeSearch && { routeSearch }) })

// the calls that are running: id -> AbortController
const running = new Map()

self.onmessage = async (e) => {
    if (e.data.type === "cancel") {
        running.get(e.data.id)?.abort()
        return
    }

    const { id, method, model } = e.data
    const controller = new AbortController()
    running.set(id, controller)
    const envelope = await engine.dispatch(method, model, { signal: controller.signal })
    running.delete(id)
    self.postMessage({ type: "result", id, envelope })
}

self.postMessage({ type: "status", stage: "ready" })
