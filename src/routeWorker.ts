// Searches for the route, and nothing else: a worker of its own for the one
// part of the engine that can run for very long, so that it can be stopped by
// ending the worker (see routeSearcher.ts).
import { searchRoute } from "./engine/route.ts"
import type { FoundRoute } from "./engine/route.ts"
import type { RouteSearchInput } from "./engine/engine.ts"

// What the worker answers: the route found, or why the search failed.
export type RouteWorkerReply = { ok: true; found: FoundRoute } | { ok: false; detail: string }

self.onmessage = (e: MessageEvent) => {
    // TODO(ts-migration): cast to RouteSearchInput, not checked
    const { ways, startWayId, stopWayId, collections, restrictions } = e.data as RouteSearchInput
    try {
        self.postMessage({ ok: true, found: searchRoute(ways, startWayId, stopWayId, collections, restrictions) })
    } catch (error) {
        console.error(error)
        // TODO(ts-migration): the thrown value is assumed to have this shape, not checked
        self.postMessage({ ok: false, detail: `${(error as Error | undefined)?.name ?? "Error"}: ${(error as Error | undefined)?.message ?? error}` })
    }
}
