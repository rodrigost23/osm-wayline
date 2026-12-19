// Runs the search for the route in a worker of its own (routeWorker.ts), for
// the engine's routeSearch option. The search cannot be interrupted, so it is
// stopped by ending its worker; the next search gets a new one.
//
// -> (input, signal) => promise of what searchRoute returns. Rejects when the
// signal aborts. null where workers cannot start workers: the engine then
// searches in its own thread, where a search cannot be stopped.
import type { RouteSearchInput } from "./engine/engine.ts"
import type { FoundRoute } from "./engine/route.ts"
import type { RouteWorkerReply } from "./routeWorker.ts"

export type RouteSearcher = (input: RouteSearchInput, signal: AbortSignal | null) => Promise<FoundRoute>

export const createRouteSearcher = (): RouteSearcher | null => {
    if (typeof Worker === "undefined") return null

    const start = () => new Worker(new URL("./routeWorker.ts", import.meta.url), { type: "module" })

    // started ahead of time, so that a search does not wait for it
    let spare: Worker | null = start()

    return (input, signal) =>
        new Promise<FoundRoute>((resolve, reject) => {
            if (signal?.aborted) return reject(new Error("Route search stopped"))

            const worker = spare ?? start()
            spare = null

            const finish = <T,>(settle: (value: T) => void, value: T, reusable: boolean) => {
                signal?.removeEventListener("abort", stop)
                if (reusable && spare === null) spare = worker
                else worker.terminate()
                spare ??= start()
                settle(value)
            }
            const stop = () => finish(reject, new Error("Route search stopped"), false)

            worker.onmessage = (e: MessageEvent<RouteWorkerReply>) => {
                if (e.data.ok) finish(resolve, e.data.found, true)
                else finish(reject, new Error(e.data.detail), true)
            }
            worker.onerror = (e) => finish(reject, new Error(e.message || "The route search could not be started"), false)

            signal?.addEventListener("abort", stop)
            worker.postMessage(input)
        })
}
