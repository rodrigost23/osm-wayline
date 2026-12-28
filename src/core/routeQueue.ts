// Calculates the route again whenever the session changes. No DOM.
//
// Only one calculation runs at a time. A calculation can take very long, so
// one that is no longer wanted is stopped: when the session changes while it
// runs, and when the user gives up on it (cancel()). The most recent request
// waits until the running one has ended; older waiting requests are dropped.
// Each request carries the session's revision, and the session takes the
// result only if nothing has changed since (see session.ts).
//
// A route that splits ways is shown at once; the other relations of those
// ways are checked after it (check_split_relations), outside the queue, and
// the session takes the warnings only for the route they were asked for.
//
// call(method, model, { signal }) -> promise: runs an engine method (see
// engineClient.ts). Aborting the signal makes a running calculation fail.

import type { CallError, EngineCall, Route, Session } from "./session.ts"

type CalcInput = NonNullable<ReturnType<Session["calcInput"]>>

export const createRouteQueue = ({ session, call }: { session: Session; call: EngineCall }) => {
    let waiting: { revision: number; input: CalcInput } | null = null
    let running = false
    let controller: AbortController | null = null // of the running calculation

    const checkSplitRelations = async (revision: number, relationId: CalcInput["relationId"], route: Route) => {
        try {
            const { warnings } = await call("check_split_relations", { relationId, route })
            session.setRelationCheck(revision, warnings)
        } catch (error) {
            // TODO(ts-migration): cast to CallError, not checked
            session.setRelationCheck(revision, null, error as CallError)
        }
    }

    const run = async () => {
        if (!waiting || running) return

        const { revision, input } = waiting
        waiting = null
        running = true
        controller = new AbortController()

        try {
            const route: Route = await call("calc_route", input, { signal: controller.signal })
            if (session.setRoute(revision, route) && route?.relationCheck === "pending") checkSplitRelations(revision, input.relationId, route)
        } catch (error) {
            // TODO(ts-migration): cast to CallError, not checked
            session.setRoute(revision, null, error as CallError)
        } finally {
            running = false
            controller = null
            run()
        }
    }

    const request = () => {
        // what is being calculated is of the session before the change
        controller?.abort()

        const input = session.calcInput()

        if (!input) {
            // nothing to calculate from: there is no route, and none is coming
            waiting = null
            session.setRoute(session.revision, null)
            return
        }

        waiting = { revision: session.revision, input }
        run()
    }

    session.on("load", request)
    session.on("edit", request)
    session.on("clear", request)

    return {
        // true while a calculation is running or waiting to
        get busy() {
            return running || waiting !== null
        },

        // Stops the running calculation. The session is told that it failed
        // (ERROR_ROUTE_CANCELLED); the next change calculates again.
        cancel() {
            controller?.abort()
        },
    }
}
