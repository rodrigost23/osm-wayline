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
import type { CallError, EngineCall, Route, SessionEvents } from "../src/core/session.ts"
import { piece, result } from "./support/session_data.ts"

// A call to the engine, waiting for its answer. The model is the engine's,
// which is not typed yet.
type Call = { method: string; model: any; signal: AbortSignal | null; resolve: (value: unknown) => void; reject: (error: unknown) => void }

// call() of the engine: every call waits in `calls` until the test answers it.
const manualEngine = () => {
    const calls: Call[] = []
    const call: EngineCall = (method, model, options) =>
        new Promise((resolve, reject) => calls.push({ method, model: structuredClone(model), signal: options?.signal ?? null, resolve, reject }))
    return { call, calls }
}

// lets everything that waits on an answered call run
const settle = () => new Promise((resolve) => setImmediate(resolve))

const routeOf = (input: { ways: object }): Route => ({ latLngs: [], warnings: [], ways: Object.keys(input.ways) })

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
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(calls[0]!.method, "calc_route")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(calls[0]!.model.relationId, 5)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(Object.keys(calls[0]!.model.ways), ["1", "2", "3"])
    assert.equal(session.route, null, "no route until the answer is there")

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const route = routeOf(calls[0]!.model)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.resolve(route)
    await settle()

    assert.equal(session.route, route)
    assert.deepEqual(routes.at(-1), { route, error: null, pending: false })
})

test("after a change there is no route until the new one is calculated", async () => {
    const { session, calls, queue } = withRouteQueue()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.resolve(routeOf(calls[0]!.model))
    await settle()
    assert.notEqual(session.route, null)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Add way", [session.ways!["4"]!], true))

    assert.equal(session.route, null, "the route of the ways before the change cannot be finished or uploaded")
    assert.equal(queue.busy, true)
    assert.equal(calls.length, 2)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(Object.keys(calls[1]!.model.ways), ["1", "2", "3", "4"])

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[1]!.resolve(routeOf(calls[1]!.model))
    await settle()

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.route!.ways, ["1", "2", "3", "4"])
    assert.equal(queue.busy, false)
})

test("a calculation that was running during a change is not taken", async () => {
    const { session, calls } = withRouteQueue()

    // the first calculation is still running
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Add way", [session.ways!["4"]!], true))
    assert.equal(calls.length, 1, "one calculation at a time")

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.resolve(routeOf(calls[0]!.model))
    await settle()

    assert.equal(session.route, null, "it was the route of the ways before the change")
    assert.equal(calls.length, 2, "and the calculation for the change starts")

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[1]!.resolve(routeOf(calls[1]!.model))
    await settle()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.route!.ways, ["1", "2", "3", "4"])
})

test("of the changes made during a calculation only the last one is calculated", async () => {
    const { session, calls } = withRouteQueue()

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Add way", [session.ways!["4"]!], true))
    session.undo()
    session.redo()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Remove way", [session.ways!["2"]!], false))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.resolve(routeOf(calls[0]!.model))
    await settle()

    assert.equal(calls.length, 2)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(Object.keys(calls[1]!.model.ways), ["1", "3", "4"])

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[1]!.resolve(routeOf(calls[1]!.model))
    await settle()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.route!.ways, ["1", "3", "4"])
})

test("starting over: neither the running nor the waiting calculation of the discarded changes is taken", async () => {
    const { session, calls } = withRouteQueue()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Add way", [session.ways!["4"]!], true)) // waits behind the first

    // Start over: the same relation is closed and loaded again
    session.clear()
    session.open(5)
    assert.equal(calls.length, 1, "nothing is calculated for a closed relation")
    session.load(result())

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.resolve(routeOf(calls[0]!.model))
    await settle()

    assert.equal(session.route, null, "the same relation id, but the answer is from before")
    assert.equal(calls.length, 2)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(Object.keys(calls[1]!.model.ways), ["1", "2", "3"], "the waiting request with way 4 was dropped, not sent")

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[1]!.resolve(routeOf(calls[1]!.model))
    await settle()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.route!.ways, ["1", "2", "3"])
})

test("a waiting calculation is not sent for the relation that is opened next", async () => {
    const { session, calls } = withRouteQueue()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Add way", [session.ways!["4"]!], true)) // waits behind the first

    session.clear()
    session.open(6)
    session.load(result({ pieces: [piece("50", [50, 51], true)], stops: [], start: "50", stop: "50" }))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.resolve(routeOf(calls[0]!.model))
    await settle()

    assert.equal(calls.length, 2)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(calls[1]!.model.relationId, 6)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(Object.keys(calls[1]!.model.ways), ["50"])
})

test("a calculation that fails leaves no route and says why", async () => {
    const { session, calls, routes } = withRouteQueue()
    const error = new Error("Route calculation timed out")

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.reject(error)
    await settle()

    assert.equal(session.route, null)
    assert.deepEqual(routes.at(-1), { route: null, error, pending: false })

    // and the next change is calculated as usual
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Add way", [session.ways!["4"]!], true))
    assert.equal(calls.length, 2)
})

test("a failure of a calculation that is no longer wanted is not reported", async () => {
    const { session, calls, routes } = withRouteQueue()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Add way", [session.ways!["4"]!], true))
    routes.length = 0

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.reject(new Error("timed out"))
    await settle()

    assert.deepEqual(routes, [])
})

// what the engine answers once the signal of a calculation is aborted
const cancelled = () => Object.assign(new Error("Route calculation was cancelled"), { code: "route_cancelled" })

test("a change stops the calculation that is running, and the next one starts when it has ended", async () => {
    const { session, calls, routes } = withRouteQueue()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(calls[0]!.signal!.aborted, false)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Add way", [session.ways!["4"]!], true))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(calls[0]!.signal!.aborted, true)
    assert.equal(calls.length, 1, "one at a time")
    routes.length = 0

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.reject(cancelled())
    await settle()

    assert.deepEqual(routes, [], "stopping it is not a failure to report")
    assert.equal(calls.length, 2)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(calls[1]!.signal!.aborted, false)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(Object.keys(calls[1]!.model.ways), ["1", "2", "3", "4"])
})

test("closing the relation stops the calculation that is running", async () => {
    const { session, calls } = withRouteQueue()

    session.clear()

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(calls[0]!.signal!.aborted, true)
})

test("the user can stop a calculation, which leaves no route and says so", async () => {
    const { session, calls, queue, routes } = withRouteQueue()

    queue.cancel()

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(calls[0]!.signal!.aborted, true)
    const error = cancelled()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.reject(error)
    await settle()

    assert.equal(session.route, null)
    assert.deepEqual(routes.at(-1), { route: null, error, pending: false })
    assert.equal(queue.busy, false)

    // nothing is running: stopping again does nothing
    queue.cancel()

    // and the next change is calculated as usual
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Add way", [session.ways!["4"]!], true))
    assert.equal(calls.length, 2)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(calls[1]!.signal!.aborted, false)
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
const splittingRouteOf = (input: { ways: object }): Route => ({
    ...routeOf(input),
    members: [{ id: "1", type: "way", role: "" }, { id: "3_1_2", type: "way", role: "" }],
    extraWaysToUpdate: [{ id: "3_2_2" }],
})
const RELATION_WARNING = { severity: 1, code: "relation_invalid", message: "broken", extra: [77] }

test("a route that splits ways is shown at once, and its warnings follow when the relations are checked", async () => {
    const { session, calls, routes } = withRouteQueue()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const route = splittingRouteOf(calls[0]!.model)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.resolve(route)
    await settle()

    // shown, but not complete
    assert.equal(session.route, route)
    assert.equal(route.relationCheck, "pending")
    assert.equal(calls.length, 2)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(calls[1]!.method, "check_split_relations")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(calls[1]!.model.relationId, 5)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(calls[1]!.model.route.members, route.members)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[1]!.resolve({ warnings: [RELATION_WARNING] })
    await settle()
    assert.equal(route.relationCheck, "done")
    assert.deepEqual(route.warnings, [RELATION_WARNING])
    assert.deepEqual(routes.at(-1), { route, error: null, pending: false })
})

test("a route that splits no way is not checked", async () => {
    const { session, calls } = withRouteQueue()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.resolve(routeOf(calls[0]!.model))
    await settle()
    assert.equal(calls.length, 1)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.route!.relationCheck, undefined)
})

test("the check of a route that has changed since is not taken", async () => {
    const { session, calls } = withRouteQueue()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const first = splittingRouteOf(calls[0]!.model)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.resolve(first)
    await settle()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(calls[1]!.method, "check_split_relations")

    // a change, and its route, before the check answers
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Add way", [session.ways!["4"]!], true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const second = routeOf(calls[2]!.model)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[2]!.resolve(second)
    await settle()

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[1]!.resolve({ warnings: [RELATION_WARNING] })
    await settle()
    assert.equal(session.route, second)
    assert.deepEqual(second.warnings, [])
    assert.deepEqual(first.warnings, [], "nor added to the route that has gone")
})

test("a check that fails is recorded on the route, with its error", async () => {
    const { session, calls } = withRouteQueue()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.resolve(splittingRouteOf(calls[0]!.model))
    await settle()

    const error = new Error("unreachable")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[1]!.reject(error)
    await settle()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.route!.relationCheck, "failed")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.route!.relationCheckError, error)
})

// ---------- the download queue ----------

const CELL_A = { x: 1, y: 1 }
const CELL_B = { x: 2, y: 1 }
const CELL_C = { x: 3, y: 1 }

// Ways 4, 5 and 6 are off the route; adding one asks for the map cells around it.
const mapData = (cellsLoaded: string[], more = {}) =>
    result({
        pieces: [piece("1", [1, 2], true), piece("2", [2, 3], true), piece("3", [3, 4, 6], true), piece("4", [6, 7]), piece("5", [7, 8]), piece("6", [8, 9])],
        downloadHistory: { session: "s", history: [cellsLoaded] },
        downloadTriggers: { 4: [{ ...CELL_A }], 5: [{ ...CELL_A }, { ...CELL_B }], 6: [{ ...CELL_C }] },
        ...more,
    })

// What the engine answers to a query: the same map with the asked cells added.
const answerOf = (model: any) => mapData([...model.downloadHistory.history.flat(), ...model.downloadTargets.map((cell: { x: number; y: number }) => `${cell.x},${cell.y}`)], { fetchMerge: true })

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
    session.load(mapData(["0,0"]))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const add = (id: string) => session.commit(waysEntry("Add way", [session.ways![id]!], true))
    const answer = async (index: number) => {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        engine.calls[index]!.resolve(answerOf(engine.calls[index]!.model))
        await settle()
    }
    return { session, queue, timers, busy, errors, add, answer, ...engine }
}

test("adding a way downloads the map around it and keeps the change", async () => {
    const { session, queue, calls, busy, add, answer } = withDownloadQueue()

    add("4")

    assert.equal(calls.length, 1)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(calls[0]!.method, "query")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(calls[0]!.model, { relationId: 5, downloadHistory: { session: "s", history: [["0,0"]] }, downloadTargets: [CELL_A] })
    assert.deepEqual(busy, [true])
    assert.equal(queue.busy, true)

    await answer(0)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.downloadHistory!.history, [["0,0", "1,1"]])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.ways!["4"]!.member, true, "the added way is still on the route")
    assert.equal(session.undoLabel, "Add way")
    assert.deepEqual(busy, [true, false])
})

test("a way that asks for nothing downloads nothing", () => {
    const { session, calls, busy } = withDownloadQueue()

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Remove way", [session.ways!["2"]!], false))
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
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(calls[1]!.model.downloadTargets, [CELL_B])
})

test("what is asked for during a download waits, and is asked with the cells that download brought", async () => {
    const { calls, busy, add, answer } = withDownloadQueue()

    add("4")
    add("6")
    add("5")
    assert.equal(calls.length, 1, "one query at a time")

    await answer(0)

    assert.equal(calls.length, 2)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(calls[1]!.model.downloadTargets, [CELL_C, CELL_B])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(calls[1]!.model.downloadHistory.history, [["0,0", "1,1"]])
    assert.deepEqual(busy, [true], "busy all the while")

    await answer(1)
    assert.deepEqual(busy, [true, false])
})

test("a download that fails is tried again, after a wait that doubles up to a limit", async () => {
    const { session, calls, timers, busy, errors, add, answer } = withDownloadQueue()
    add("4")

    const waits = []
    for (let attempt = 0; attempt < 7; attempt++) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        calls.at(-1)!.reject(new Error("429"))
        await settle()

        assert.equal(calls.length, attempt + 1, "nothing is sent while waiting")
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        waits.push(timers.at(-1)!.milliseconds)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        timers.at(-1)!.fn()
        assert.equal(calls.length, attempt + 2)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.deepEqual(calls.at(-1)!.model.downloadTargets, [CELL_A], "the same cells again")
    }

    assert.deepEqual(waits, [1000, 2000, 4000, 8000, 16000, 30000, 30000])
    assert.equal(waits[0], MIN_RETRY_INTERVAL)
    assert.equal(waits.at(-1), MAX_RETRY_INTERVAL)
    assert.equal(errors.length, 7)
    assert.deepEqual(busy, [true], "the download is still under way")

    await answer(calls.length - 1)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.downloadHistory!.history, [["0,0", "1,1"]])
    assert.deepEqual(busy, [true, false])

    // after a success the wait starts short again
    add("6")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls.at(-1)!.reject(new Error("429"))
    await settle()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(timers.at(-1)!.milliseconds, MIN_RETRY_INTERVAL)
})

test("a refresh downloads the loaded map again and keeps the changes", async () => {
    const { session, queue, calls, busy } = withDownloadQueue()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Remove way", [session.ways!["2"]!], false))

    const refreshed = queue.refresh()

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(calls[0]!.model, { relationId: 5, downloadHistory: { session: "s", history: [["0,0"]] }, downloadTargets: [], reload: true })

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.resolve(mapData(["0,0"], { fetchMerge: true, relationVersion: 8 }))
    assert.equal(await refreshed, true)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.ways!["2"]!.member, false)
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
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(calls[1]!.model.downloadHistory.history, [["0,0", "1,1"]], "built from the cells there are now, not from those when it was asked for")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(calls[1]!.model.reload, true)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(calls[1]!.model.downloadTargets, [])

    await answer(1)
    assert.equal(await refreshed, true)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.downloadHistory!.history, [["0,0", "1,1"]])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.ways!["4"]!.member, true)
})

test("a download asked for during a refresh waits for it, and adds to the refreshed map", async () => {
    const { session, queue, calls, add, answer } = withDownloadQueue()

    const refreshed = queue.refresh()
    add("4")
    assert.equal(calls.length, 1, "the download is not sent while the refresh runs")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(calls[0]!.model.reload, true)

    await answer(0)
    assert.equal(await refreshed, true)

    assert.equal(calls.length, 2)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(calls[1]!.model.downloadTargets, [CELL_A])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(calls[1]!.model.reload, undefined)

    await answer(1)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.downloadHistory!.history, [["0,0", "1,1"]])
})

test("a refresh goes ahead of a download that is waiting to be tried again", async () => {
    const { queue, calls, timers, add, answer } = withDownloadQueue()
    add("4")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.reject(new Error("429"))
    await settle()

    const refreshed = queue.refresh()
    assert.equal(calls.length, 2)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(calls[1]!.model.reload, true)

    await answer(1)
    assert.equal(await refreshed, true)
    assert.equal(calls.length, 2, "the download still waits for its time")

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    timers[0]!.fn()
    assert.equal(calls.length, 3)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(calls[2]!.model.downloadTargets, [CELL_A])
})

test("a refresh that fails says so, and downloads go on", async () => {
    const { queue, calls, add } = withDownloadQueue()

    const refreshed = queue.refresh()
    add("4")
    const error = new Error("Overpass is overloaded")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.reject(error)

    await assert.rejects(refreshed, error)
    await settle()
    assert.equal(calls.length, 2)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(calls[1]!.model.downloadTargets, [CELL_A])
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

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.resolve(answerOf(calls[0]!.model))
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
    session.load(mapData(["0,0"]))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.resolve(answerOf(calls[0]!.model))
    await settle()

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.downloadHistory!.history, [["0,0"]], "the same relation id, but the answer is from before")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.ways!["4"]!.member, false)

    // and the new one downloads as usual
    add("6")
    assert.equal(calls.length, 2)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(calls[1]!.model.downloadTargets, [CELL_C])
})

test("a refresh of a relation that is closed meanwhile resolves to false", async () => {
    const { session, queue, calls } = withDownloadQueue()

    const running = queue.refresh()
    const waiting = queue.refresh() // asked again while the first runs
    session.clear()

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.resolve(answerOf(calls[0]!.model))
    assert.deepEqual([await running, await waiting], [false, false])
    assert.equal(session.ways, null)
    assert.equal(await queue.refresh(), false, "nothing is open")
    assert.equal(calls.length, 1)
})

test("a download waiting to be tried again is forgotten when the relation is closed", async () => {
    const { session, calls, timers, busy, add } = withDownloadQueue()
    add("4")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    calls[0]!.reject(new Error("429"))
    await settle()

    session.clear()
    session.open(5)
    session.load(mapData(["0,0"]))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    timers[0]!.fn()

    assert.equal(calls.length, 1)
    assert.deepEqual(busy, [true, false])
})
