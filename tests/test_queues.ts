// The two queues of the page (src/core/routeQueue.ts and
// downloadQueue.ts, page code): calculating the route when the session
// changes, and downloading map data. The engine is replaced by calls that are
// answered by hand, so that answers can arrive in any order.
import assert from "node:assert/strict"
import { test } from "node:test"

import { MAX_RETRY_INTERVAL, MIN_RETRY_INTERVAL, createDownloadQueue } from "../src/core/downloadQueue.ts"
import { waysEntry } from "../src/core/history.ts"
import { createRouteQueue } from "../src/core/routeQueue.ts"
import { createSession } from "../src/core/session.ts"
import type { CallError, EngineCall, Route, Session, SessionEvents } from "../src/core/session.ts"
import type { WayPiece } from "../src/core/wayPieces.ts"
import type { MethodModel, MethodName } from "../src/engine/engine.ts"
import type { Cell } from "../src/engine/geo.ts"
import { piece, result } from "./support/session_data.ts"

// A call to the engine, waiting for its answer: the model of one of its methods.
type Call = { method: MethodName; model: MethodModel<MethodName>; signal: AbortSignal | null; resolve: (value: unknown) => void; reject: (error: unknown) => void }

// call() of the engine: every call waits in `calls` until the test answers it.
const manualEngine = () => {
    const calls: Call[] = []
    const call: EngineCall = (method, model, options) =>
        new Promise((resolve, reject) =>
            calls.push({
                method,
                model: structuredClone(model),
                signal: options?.signal ?? null,
                // TODO(ts-migration): the test answers with made-up results, which are not typed as the engine's, so they are cast
                resolve: (value) => resolve(value as never),
                reject,
            }),
        )
    return { call, calls }
}

// The call made at this place in order, counted from the end when below
// zero, which the test goes on with: the test fails here when there is none.
const callAt = (calls: Call[], index: number): Call => {
    const call = calls.at(index)
    assert.ok(call, `the engine was called at place ${index}`)
    return call
}

// The model of the call, which the test goes on with: a route calculation, a
// check of the other relations of split ways, or a query of the map. The test
// fails here when the call is another.
const calcModelOf = (call: Call): MethodModel<"calc_route"> => {
    const { model } = call
    assert.ok("ways" in model, `the call is a route calculation, not ${call.method}`)
    return model
}
const splitCheckModelOf = (call: Call) => {
    const { model } = call
    assert.ok("route" in model, `the call is about a calculated route, not ${call.method}`)
    return model
}
const queryModelOf = (call: Call): MethodModel<"query"> => {
    const { model } = call
    assert.ok("downloadTargets" in model, `the call is a query of the map, not ${call.method}`)
    return model
}

// whether the call was stopped; the route queue gives every calculation a signal
const aborted = (call: Call): boolean => {
    const signal = call.signal
    assert.ok(signal, "the call can be stopped")
    return signal.aborted
}

// The loaded way, the route and the downloaded cells of the session, which
// the test goes on with: the test fails here when they are not there.
const wayOf = (session: Session, id: string): WayPiece => {
    const way = session.loaded()?.ways[id]
    assert.ok(way, `way ${id} is loaded`)
    return way
}
const routeIn = (session: Session): Route => {
    const route = session.route
    assert.ok(route, "the session has a route")
    return route
}
const downloadedCells = (session: Session) => {
    const downloaded = session.downloadHistory
    assert.ok(downloaded, "the session knows which cells were downloaded")
    return downloaded.history
}

// lets everything that waits on an answered call run
const settle = () => new Promise((resolve) => setImmediate(resolve))

// A made-up route: in place of its ways, the ids of the ways it was calculated
// from, which tell which calculation it came from. The session marks it as it
// marks a route (relationCheck).
type MadeUpRoute = {
    latLngs: []
    warnings: object[]
    ways: string[]
    members?: { id: string; type: string; role: string }[]
    extraWaysToUpdate?: { id: string }[]
    relationCheck?: Route["relationCheck"]
    relationCheckError?: CallError
}

const routeOf = (input: { ways: object }): MadeUpRoute => ({ latLngs: [], warnings: [], ways: Object.keys(input.ways) })

// ---------- the route queue ----------

const withRouteQueue = () => {
    const session = createSession()
    const engine = manualEngine()
    const routes: SessionEvents["route"][] = []
    session.on("route", (detail) => routes.push(detail))
    const queue = createRouteQueue({ session, call: engine.call })
    session.open(5)
    session.load(result())
    return { session, queue, routes, ...engine }
}

test("loading a relation calculates its route", async () => {
    const { session, calls, routes } = withRouteQueue()

    assert.equal(calls.length, 1)
    assert.equal(callAt(calls, 0).method, "calc_route")
    assert.equal(calcModelOf(callAt(calls, 0)).relationId, 5)
    assert.deepEqual(Object.keys(calcModelOf(callAt(calls, 0)).ways), ["1", "2", "3"])
    assert.equal(session.route, null, "no route until the answer is there")

    const route = routeOf(calcModelOf(callAt(calls, 0)))
    callAt(calls, 0).resolve(route)
    await settle()

    assert.equal(session.route, route)
    assert.deepEqual(routes.at(-1), { route, error: null, pending: false })
})

test("after a change there is no route until the new one is calculated", async () => {
    const { session, calls, queue } = withRouteQueue()
    callAt(calls, 0).resolve(routeOf(calcModelOf(callAt(calls, 0))))
    await settle()
    assert.notEqual(session.route, null)

    session.commit(waysEntry("Add way", [wayOf(session, "4")], true))

    assert.equal(session.route, null, "the route of the ways before the change cannot be finished or uploaded")
    assert.equal(queue.busy, true)
    assert.equal(calls.length, 2)
    assert.deepEqual(Object.keys(calcModelOf(callAt(calls, 1)).ways), ["1", "2", "3", "4"])

    callAt(calls, 1).resolve(routeOf(calcModelOf(callAt(calls, 1))))
    await settle()

    assert.deepEqual(routeIn(session).ways, ["1", "2", "3", "4"])
    assert.equal(queue.busy, false)
})

test("a calculation that was running during a change is not taken", async () => {
    const { session, calls } = withRouteQueue()

    // the first calculation is still running
    session.commit(waysEntry("Add way", [wayOf(session, "4")], true))
    assert.equal(calls.length, 1, "one calculation at a time")

    callAt(calls, 0).resolve(routeOf(calcModelOf(callAt(calls, 0))))
    await settle()

    assert.equal(session.route, null, "it was the route of the ways before the change")
    assert.equal(calls.length, 2, "and the calculation for the change starts")

    callAt(calls, 1).resolve(routeOf(calcModelOf(callAt(calls, 1))))
    await settle()
    assert.deepEqual(routeIn(session).ways, ["1", "2", "3", "4"])
})

test("of the changes made during a calculation only the last one is calculated", async () => {
    const { session, calls } = withRouteQueue()

    session.commit(waysEntry("Add way", [wayOf(session, "4")], true))
    session.undo()
    session.redo()
    session.commit(waysEntry("Remove way", [wayOf(session, "2")], false))

    callAt(calls, 0).resolve(routeOf(calcModelOf(callAt(calls, 0))))
    await settle()

    assert.equal(calls.length, 2)
    assert.deepEqual(Object.keys(calcModelOf(callAt(calls, 1)).ways), ["1", "3", "4"])

    callAt(calls, 1).resolve(routeOf(calcModelOf(callAt(calls, 1))))
    await settle()
    assert.deepEqual(routeIn(session).ways, ["1", "3", "4"])
})

test("starting over: neither the running nor the waiting calculation of the discarded changes is taken", async () => {
    const { session, calls } = withRouteQueue()
    session.commit(waysEntry("Add way", [wayOf(session, "4")], true)) // waits behind the first

    // Start over: the same relation is closed and loaded again
    session.clear()
    session.open(5)
    assert.equal(calls.length, 1, "nothing is calculated for a closed relation")
    session.load(result())

    callAt(calls, 0).resolve(routeOf(calcModelOf(callAt(calls, 0))))
    await settle()

    assert.equal(session.route, null, "the same relation id, but the answer is from before")
    assert.equal(calls.length, 2)
    assert.deepEqual(Object.keys(calcModelOf(callAt(calls, 1)).ways), ["1", "2", "3"], "the waiting request with way 4 was dropped, not sent")

    callAt(calls, 1).resolve(routeOf(calcModelOf(callAt(calls, 1))))
    await settle()
    assert.deepEqual(routeIn(session).ways, ["1", "2", "3"])
})

test("a waiting calculation is not sent for the relation that is opened next", async () => {
    const { session, calls } = withRouteQueue()
    session.commit(waysEntry("Add way", [wayOf(session, "4")], true)) // waits behind the first

    session.clear()
    session.open(6)
    session.load(result({ pieces: [piece("50", [50, 51], true)], stops: [], start: "50", stop: "50" }))

    callAt(calls, 0).resolve(routeOf(calcModelOf(callAt(calls, 0))))
    await settle()

    assert.equal(calls.length, 2)
    assert.equal(calcModelOf(callAt(calls, 1)).relationId, 6)
    assert.deepEqual(Object.keys(calcModelOf(callAt(calls, 1)).ways), ["50"])
})

test("a calculation that fails leaves no route and says why", async () => {
    const { session, calls, routes } = withRouteQueue()
    const error = new Error("Route calculation timed out")

    callAt(calls, 0).reject(error)
    await settle()

    assert.equal(session.route, null)
    assert.deepEqual(routes.at(-1), { route: null, error, pending: false })

    // and the next change is calculated as usual
    session.commit(waysEntry("Add way", [wayOf(session, "4")], true))
    assert.equal(calls.length, 2)
})

test("a failure of a calculation that is no longer wanted is not reported", async () => {
    const { session, calls, routes } = withRouteQueue()
    session.commit(waysEntry("Add way", [wayOf(session, "4")], true))
    routes.length = 0

    callAt(calls, 0).reject(new Error("timed out"))
    await settle()

    assert.deepEqual(routes, [])
})

// what the engine answers once the signal of a calculation is aborted
const cancelled = () => Object.assign(new Error("Route calculation was cancelled"), { code: "route_cancelled" })

test("a change stops the calculation that is running, and the next one starts when it has ended", async () => {
    const { session, calls, routes } = withRouteQueue()
    assert.equal(aborted(callAt(calls, 0)), false)

    session.commit(waysEntry("Add way", [wayOf(session, "4")], true))

    assert.equal(aborted(callAt(calls, 0)), true)
    assert.equal(calls.length, 1, "one at a time")
    routes.length = 0

    callAt(calls, 0).reject(cancelled())
    await settle()

    assert.deepEqual(routes, [], "stopping it is not a failure to report")
    assert.equal(calls.length, 2)
    assert.equal(aborted(callAt(calls, 1)), false)
    assert.deepEqual(Object.keys(calcModelOf(callAt(calls, 1)).ways), ["1", "2", "3", "4"])
})

test("closing the relation stops the calculation that is running", async () => {
    const { session, calls } = withRouteQueue()

    session.clear()

    assert.equal(aborted(callAt(calls, 0)), true)
})

test("the user can stop a calculation, which leaves no route and says so", async () => {
    const { session, calls, queue, routes } = withRouteQueue()

    queue.cancel()

    assert.equal(aborted(callAt(calls, 0)), true)
    const error = cancelled()
    callAt(calls, 0).reject(error)
    await settle()

    assert.equal(session.route, null)
    assert.deepEqual(routes.at(-1), { route: null, error, pending: false })
    assert.equal(queue.busy, false)

    // nothing is running: stopping again does nothing
    queue.cancel()

    // and the next change is calculated as usual
    session.commit(waysEntry("Add way", [wayOf(session, "4")], true))
    assert.equal(calls.length, 2)
    assert.equal(aborted(callAt(calls, 1)), false)
})

test("with nothing to calculate from, nothing is calculated and no route is coming", async () => {
    const session = createSession()
    const { call, calls } = manualEngine()
    const routes: SessionEvents["route"][] = []
    session.on("route", (detail) => routes.push(detail))
    createRouteQueue({ session, call })

    session.open(5)
    session.load(result({ pieces: [], stops: [] }))

    assert.equal(calls.length, 0)
    assert.deepEqual(routes.at(-1), { route: null, error: null, pending: false })
})

// ---------- the other relations of split ways ----------

// a route that ends part-way along way 3: its pieces "3_1_2" and "3_2_2"
const splittingRouteOf = (input: { ways: object }): MadeUpRoute => ({
    ...routeOf(input),
    members: [{ id: "1", type: "way", role: "" }, { id: "3_1_2", type: "way", role: "" }],
    extraWaysToUpdate: [{ id: "3_2_2" }],
})
const RELATION_WARNING = { severity: 1, code: "relation_invalid", message: "broken", extra: [77] }

test("a route that splits ways is shown at once, and its warnings follow when the relations are checked", async () => {
    const { session, calls, routes } = withRouteQueue()
    const route = splittingRouteOf(calcModelOf(callAt(calls, 0)))
    callAt(calls, 0).resolve(route)
    await settle()

    // shown, but not complete
    assert.equal(session.route, route)
    assert.equal(route.relationCheck, "pending")
    assert.equal(calls.length, 2)
    assert.equal(callAt(calls, 1).method, "check_split_relations")
    assert.equal(splitCheckModelOf(callAt(calls, 1)).relationId, 5)
    assert.deepEqual(splitCheckModelOf(callAt(calls, 1)).route.members, route.members)

    callAt(calls, 1).resolve({ warnings: [RELATION_WARNING] })
    await settle()
    assert.equal(route.relationCheck, "done")
    assert.deepEqual(route.warnings, [RELATION_WARNING])
    assert.deepEqual(routes.at(-1), { route, error: null, pending: false })
})

test("a route that splits no way is not checked", async () => {
    const { session, calls } = withRouteQueue()
    callAt(calls, 0).resolve(routeOf(calcModelOf(callAt(calls, 0))))
    await settle()
    assert.equal(calls.length, 1)
    assert.equal(routeIn(session).relationCheck, undefined)
})

test("the check of a route that has changed since is not taken", async () => {
    const { session, calls } = withRouteQueue()
    const first = splittingRouteOf(calcModelOf(callAt(calls, 0)))
    callAt(calls, 0).resolve(first)
    await settle()
    assert.equal(callAt(calls, 1).method, "check_split_relations")

    // a change, and its route, before the check answers
    session.commit(waysEntry("Add way", [wayOf(session, "4")], true))
    const second = routeOf(calcModelOf(callAt(calls, 2)))
    callAt(calls, 2).resolve(second)
    await settle()

    callAt(calls, 1).resolve({ warnings: [RELATION_WARNING] })
    await settle()
    assert.equal(session.route, second)
    assert.deepEqual(second.warnings, [])
    assert.deepEqual(first.warnings, [], "nor added to the route that has gone")
})

test("a check that fails is recorded on the route, with its error", async () => {
    const { session, calls } = withRouteQueue()
    callAt(calls, 0).resolve(splittingRouteOf(calcModelOf(callAt(calls, 0))))
    await settle()

    const error = new Error("unreachable")
    callAt(calls, 1).reject(error)
    await settle()
    assert.equal(routeIn(session).relationCheck, "failed")
    assert.equal(routeIn(session).relationCheckError, error)
})

// ---------- the download queue ----------

const CELL_A = { x: 1, y: 1 }
const CELL_B = { x: 2, y: 1 }
const CELL_C = { x: 3, y: 1 }
// the cell that is downloaded with the relation
const LOADED = { x: 0, y: 0 }

// Ways 4, 5 and 6 are off the route; adding one asks for the map cells around it.
const mapData = (cellsLoaded: Cell[], more = {}) =>
    result({
        pieces: [piece("1", [1, 2], true), piece("2", [2, 3], true), piece("3", [3, 4, 6], true), piece("4", [6, 7]), piece("5", [7, 8]), piece("6", [8, 9])],
        downloadHistory: { session: "s", history: [cellsLoaded.map((cell) => ({ ...cell }))] },
        downloadTriggers: { 4: [{ ...CELL_A }], 5: [{ ...CELL_A }, { ...CELL_B }], 6: [{ ...CELL_C }] },
        ...more,
    })

// What the engine answers to a query: the same map with the asked cells added.
const answerOf = (model: MethodModel<"query">) => {
    const { downloadHistory, downloadTargets } = model
    assert.ok(downloadHistory && downloadTargets, "the query asks for more of the map")
    return mapData([...downloadHistory.history.flat(), ...downloadTargets], { fetchMerge: true })
}

const withDownloadQueue = () => {
    const session = createSession()
    const engine = manualEngine()
    const timers: { fn: () => void; milliseconds: number }[] = []
    const busy: boolean[] = []
    const errors: CallError[] = []
    const queue = createDownloadQueue({
        session,
        call: engine.call,
        schedule: (fn, milliseconds) => timers.push({ fn, milliseconds }),
        onBusy: (state) => busy.push(state),
        onError: (error) => errors.push(error),
    })
    session.open(5)
    session.load(mapData([LOADED]))
    const add = (id: string) => session.commit(waysEntry("Add way", [wayOf(session, id)], true))
    const answer = async (index: number) => {
        const call = callAt(engine.calls, index)
        call.resolve(answerOf(queryModelOf(call)))
        await settle()
    }
    return { session, queue, timers, busy, errors, add, answer, ...engine }
}

test("adding a way downloads the map around it and keeps the change", async () => {
    const { session, queue, calls, busy, add, answer } = withDownloadQueue()

    add("4")

    assert.equal(calls.length, 1)
    assert.equal(callAt(calls, 0).method, "query")
    assert.deepEqual(callAt(calls, 0).model, { relationId: 5, downloadHistory: { session: "s", history: [[LOADED]] }, downloadTargets: [CELL_A] })
    assert.deepEqual(busy, [true])
    assert.equal(queue.busy, true)

    await answer(0)

    assert.deepEqual(downloadedCells(session), [[LOADED, CELL_A]])
    assert.equal(wayOf(session, "4").member, true, "the added way is still on the route")
    assert.equal(session.undoLabel, "Add way")
    assert.deepEqual(busy, [true, false])
})

test("a way that asks for nothing downloads nothing", () => {
    const { session, calls, busy } = withDownloadQueue()

    session.commit(waysEntry("Remove way", [wayOf(session, "2")], false))
    session.undo()

    assert.equal(calls.length, 0)
    assert.deepEqual(busy, [])
})

test("a cell is asked for once, however many ways want it", async () => {
    const { calls, add, answer } = withDownloadQueue()

    add("4") // cell A, starts at once
    add("5") // cells A (being downloaded) and B

    await answer(0)

    assert.equal(calls.length, 2)
    assert.deepEqual(queryModelOf(callAt(calls, 1)).downloadTargets, [CELL_B])
})

test("what is asked for during a download waits, and is asked with the cells that download brought", async () => {
    const { calls, busy, add, answer } = withDownloadQueue()

    add("4")
    add("6")
    add("5")
    assert.equal(calls.length, 1, "one query at a time")

    await answer(0)

    assert.equal(calls.length, 2)
    assert.deepEqual(queryModelOf(callAt(calls, 1)).downloadTargets, [CELL_C, CELL_B])
    assert.deepEqual(queryModelOf(callAt(calls, 1)).downloadHistory?.history, [[LOADED, CELL_A]])
    assert.deepEqual(busy, [true], "busy all the while")

    await answer(1)
    assert.deepEqual(busy, [true, false])
})

test("a download that fails is tried again, after a wait that doubles up to a limit", async () => {
    const { session, calls, timers, busy, errors, add, answer } = withDownloadQueue()
    add("4")

    const waits = []
    for (let attempt = 0; attempt < 7; attempt++) {
        callAt(calls, -1).reject(new Error("429"))
        await settle()

        assert.equal(calls.length, attempt + 1, "nothing is sent while waiting")
        const timer = timers.at(-1)
        assert.ok(timer, "a retry is scheduled")
        waits.push(timer.milliseconds)
        timer.fn()
        assert.equal(calls.length, attempt + 2)
        assert.deepEqual(queryModelOf(callAt(calls, -1)).downloadTargets, [CELL_A], "the same cells again")
    }

    assert.deepEqual(waits, [1000, 2000, 4000, 8000, 16000, 30000, 30000])
    assert.equal(waits[0], MIN_RETRY_INTERVAL)
    assert.equal(waits.at(-1), MAX_RETRY_INTERVAL)
    assert.equal(errors.length, 7)
    assert.deepEqual(busy, [true], "the download is still under way")

    await answer(calls.length - 1)
    assert.deepEqual(downloadedCells(session), [[LOADED, CELL_A]])
    assert.deepEqual(busy, [true, false])

    // after a success the wait starts short again
    add("6")
    callAt(calls, -1).reject(new Error("429"))
    await settle()
    const timer = timers.at(-1)
    assert.ok(timer, "a retry is scheduled")
    assert.equal(timer.milliseconds, MIN_RETRY_INTERVAL)
})

test("a refresh downloads the loaded map again and keeps the changes", async () => {
    const { session, queue, calls, busy } = withDownloadQueue()
    session.commit(waysEntry("Remove way", [wayOf(session, "2")], false))

    const refreshed = queue.refresh()

    assert.deepEqual(callAt(calls, 0).model, { relationId: 5, downloadHistory: { session: "s", history: [[LOADED]] }, downloadTargets: [], reload: true })

    callAt(calls, 0).resolve(mapData([LOADED], { fetchMerge: true, relationVersion: 8 }))
    assert.equal(await refreshed, true)

    assert.equal(wayOf(session, "2").member, false)
    assert.equal(session.undoLabel, "Remove way")
    assert.equal(session.baseVersion, 8, "and they are now changes to the relation as it is")
    assert.deepEqual(busy, [], "the download bar is for downloads of more map")
})

test("a refresh asked for during a download waits for it, and refreshes what it brought as well", async () => {
    const { session, queue, calls, add, answer } = withDownloadQueue()

    add("4")
    const refreshed = queue.refresh()
    assert.equal(calls.length, 1, "the refresh is not sent while the download runs")

    await answer(0)

    // the user goes on in the new area in the meantime
    assert.equal(calls.length, 2)
    assert.deepEqual(queryModelOf(callAt(calls, 1)).downloadHistory?.history, [[LOADED, CELL_A]], "built from the cells there are now, not from those when it was asked for")
    assert.equal(queryModelOf(callAt(calls, 1)).reload, true)
    assert.deepEqual(queryModelOf(callAt(calls, 1)).downloadTargets, [])

    await answer(1)
    assert.equal(await refreshed, true)
    assert.deepEqual(downloadedCells(session), [[LOADED, CELL_A]])
    assert.equal(wayOf(session, "4").member, true)
})

test("a download asked for during a refresh waits for it, and adds to the refreshed map", async () => {
    const { session, queue, calls, add, answer } = withDownloadQueue()

    const refreshed = queue.refresh()
    add("4")
    assert.equal(calls.length, 1, "the download is not sent while the refresh runs")
    assert.equal(queryModelOf(callAt(calls, 0)).reload, true)

    await answer(0)
    assert.equal(await refreshed, true)

    assert.equal(calls.length, 2)
    assert.deepEqual(queryModelOf(callAt(calls, 1)).downloadTargets, [CELL_A])
    assert.equal(queryModelOf(callAt(calls, 1)).reload, undefined)

    await answer(1)
    assert.deepEqual(downloadedCells(session), [[LOADED, CELL_A]])
})

test("a refresh goes ahead of a download that is waiting to be tried again", async () => {
    const { queue, calls, timers, add, answer } = withDownloadQueue()
    add("4")
    callAt(calls, 0).reject(new Error("429"))
    await settle()

    const refreshed = queue.refresh()
    assert.equal(calls.length, 2)
    assert.equal(queryModelOf(callAt(calls, 1)).reload, true)

    await answer(1)
    assert.equal(await refreshed, true)
    assert.equal(calls.length, 2, "the download still waits for its time")

    const [retry] = timers
    assert.ok(retry, "a retry is scheduled")
    retry.fn()
    assert.equal(calls.length, 3)
    assert.deepEqual(queryModelOf(callAt(calls, 2)).downloadTargets, [CELL_A])
})

test("a refresh that fails says so, and downloads go on", async () => {
    const { queue, calls, add } = withDownloadQueue()

    const refreshed = queue.refresh()
    add("4")
    const error = new Error("Overpass is overloaded")
    callAt(calls, 0).reject(error)

    await assert.rejects(refreshed, error)
    await settle()
    assert.equal(calls.length, 2)
    assert.deepEqual(queryModelOf(callAt(calls, 1)).downloadTargets, [CELL_A])
})

test("refreshes asked for while one is running are served by one more query", async () => {
    const { queue, calls, answer } = withDownloadQueue()

    const first = queue.refresh()
    const second = queue.refresh()
    const third = queue.refresh()
    assert.equal(calls.length, 1)

    await answer(0)
    assert.equal(await first, true)
    assert.equal(calls.length, 2, "the map may have changed since the first one started")

    await answer(1)
    assert.deepEqual([await second, await third], [true, true])
    assert.equal(calls.length, 2)
})

test("answers for a relation that was closed are dropped", async () => {
    const { session, queue, calls, busy, add } = withDownloadQueue()
    add("4")
    add("6") // waits
    const loads: (number | null)[] = []
    session.on("load", () => loads.push(session.relationId))

    session.clear()
    assert.deepEqual(busy, [true, false], "nothing is being downloaded for a closed relation")

    callAt(calls, 0).resolve(answerOf(queryModelOf(callAt(calls, 0))))
    await settle()

    assert.deepEqual(loads, [])
    assert.equal(session.ways, null)
    assert.equal(calls.length, 1, "and what was waiting is not sent")
    assert.equal(queue.busy, false)
})

test("a download of the relation that was open before does not reach the one opened next", async () => {
    const { session, calls, add } = withDownloadQueue()
    add("4")

    // Start over
    session.clear()
    session.open(5)
    session.load(mapData([LOADED]))

    callAt(calls, 0).resolve(answerOf(queryModelOf(callAt(calls, 0))))
    await settle()

    assert.deepEqual(downloadedCells(session), [[LOADED]], "the same relation id, but the answer is from before")
    assert.equal(wayOf(session, "4").member, false)

    // and the new one downloads as usual
    add("6")
    assert.equal(calls.length, 2)
    assert.deepEqual(queryModelOf(callAt(calls, 1)).downloadTargets, [CELL_C])
})

test("a refresh of a relation that is closed meanwhile resolves to false", async () => {
    const { session, queue, calls } = withDownloadQueue()

    const running = queue.refresh()
    const waiting = queue.refresh() // asked again while the first runs
    session.clear()

    callAt(calls, 0).resolve(answerOf(queryModelOf(callAt(calls, 0))))
    assert.deepEqual([await running, await waiting], [false, false])
    assert.equal(session.ways, null)
    assert.equal(await queue.refresh(), false, "nothing is open")
    assert.equal(calls.length, 1)
})

test("a download waiting to be tried again is forgotten when the relation is closed", async () => {
    const { session, calls, timers, busy, add } = withDownloadQueue()
    add("4")
    callAt(calls, 0).reject(new Error("429"))
    await settle()

    session.clear()
    session.open(5)
    session.load(mapData([LOADED]))
    const [retry] = timers
    assert.ok(retry, "a retry is scheduled")
    retry.fn()

    assert.equal(calls.length, 1)
    assert.deepEqual(busy, [true, false])
})
