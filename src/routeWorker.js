// Searches for the route, and nothing else: a worker of its own for the one
// part of the engine that can run for very long, so that it can be stopped by
// ending the worker (see routeSearcher.js).
import { searchRoute } from "./engine/route.js"

self.onmessage = (e) => {
    const { ways, startWayId, stopWayId, collections, restrictions } = e.data
    try {
        self.postMessage({ ok: true, found: searchRoute(ways, startWayId, stopWayId, collections, restrictions) })
    } catch (error) {
        console.error(error)
        self.postMessage({ ok: false, detail: `${error?.name ?? "Error"}: ${error?.message ?? error}` })
    }
}
