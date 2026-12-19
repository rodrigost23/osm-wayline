// The editing session (src/core/session.ts, page code): taking in query
// results, the user's changes, drafts, and the events the page listens to.
import assert from "node:assert/strict"
import { test } from "node:test"

import { endpointEntry, entryExitEntry, stopEntry, turnEntry, waysEntry } from "../src/core/history.ts"
import { createSession } from "../src/core/session.ts"
import type { QueryResult, Route, Session, SessionEvents } from "../src/core/session.ts"
import type { StopCollection, StopElement } from "../src/core/stops.ts"
import { piece, platform, result } from "./support/session_data.ts"

const opened = (data: QueryResult = result()) => {
    const session = createSession()
    const events: [keyof SessionEvents, any][] = []
    for (const event of ["load", "clear", "edit", "route", "history"] as const) session.on(event, (detail) => events.push([event, detail]))
    session.open(5)
    session.load(data)
    return { session, events, names: () => events.map(([event]) => event) }
}

const choices = (session: Session) => ({
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    ways: Object.fromEntries(Object.values(session.ways!).map((w) => [w.id, w.member])),
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    stops: session.stops!.map((c) => c.platform!.member),
    start: session.startWay?.id,
    stop: session.stopWay?.id,
})

test("a new session is empty", () => {
    const session = createSession()
    assert.equal(session.relationId, null)
    assert.equal(session.ways, null)
    assert.equal(session.stops, null)
    assert.equal(session.route, null)
    assert.equal(session.edited, false)
    assert.equal(session.undoLabel, null)
    assert.equal(session.toDraft(), null)
})

test("loading a relation takes in the result as it is on OpenStreetMap", () => {
    const data = result()
    const { session, events } = opened(data)

    assert.equal(session.relationId, 5)
    assert.equal(session.ways, data.ways)
    assert.deepEqual(session.stops, data.busStops)
    assert.equal(session.startWay, data.ways["1"])
    assert.equal(session.stopWay, data.ways["3"])
    assert.deepEqual(session.tags, { type: "route", route: "bus" })
    assert.equal(session.nameOrRef, "Line 5")
    assert.equal(session.baseVersion, 7)
    assert.deepEqual(session.downloadHistory, { session: "a", history: [[1]] })
    assert.deepEqual(session.downloadTriggers, { 4: ["cell"] })
    assert.equal(session.edited, false)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const [event, detail] = events.at(-1)!
    assert.equal(event, "load")
    assert.equal(detail.data, data)
    assert.deepEqual({ draft: detail.draft, merge: detail.merge, endpointsMoved: detail.endpointsMoved }, { draft: null, merge: false, endpointsMoved: true })
})

test("a change is applied, can be undone and redone, and is announced", () => {
    const { session, events, names } = opened()
    events.length = 0

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const changes = session.commit(waysEntry("Add way", [session.ways!["4"]!], true))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(changes!.ways, [["4", true]])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.ways!["4"]!.member, true)
    assert.equal(session.edited, true)
    assert.equal(session.undoLabel, "Add way")
    assert.deepEqual(names(), ["history", "route", "edit"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(events[2]![1].changes, changes)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.undo()!.ways, [["4", false]])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.ways!["4"]!.member, false)
    assert.equal(session.undoLabel, null)
    assert.equal(session.redoLabel, "Add way")

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.redo()!.ways, [["4", true]])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.ways!["4"]!.member, true)

    assert.equal(session.redo(), null, "nothing more to redo")
})

test("stops and the ends of the route change the same way", () => {
    const { session } = opened()

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Add stop", session.stops![2]!, true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Remove stop", session.stops![0]!, false))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(endpointEntry("Set end", "stop", session.stopWay, session.ways!["2"]!))

    assert.deepEqual(choices(session), { ways: { 1: true, 2: true, 3: true, 4: false }, stops: [false, true, true], start: "1", stop: "2" })

    session.undo()
    session.undo()
    assert.deepEqual(choices(session), { ways: { 1: true, 2: true, 3: true, 4: false }, stops: [true, true, true], start: "1", stop: "3" })
})

test("a change that changes nothing is not recorded", () => {
    const { session, events } = opened()
    events.length = 0

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.commit(waysEntry("Add way", [session.ways!["1"]!], true)), null, "way 1 is on the route already")
    assert.equal(session.edited, false)
    assert.equal(session.undoLabel, null)
    assert.deepEqual(events, [])
})

test("more map keeps the user's choices, also where the ways are cut differently", () => {
    const { session, events } = opened()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Add way", [session.ways!["4"]!], true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Remove way", [session.ways!["2"]!], false))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Add stop", session.stops![2]!, true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Remove stop", session.stops![1]!, false))
    events.length = 0

    // Everything comes back as on OpenStreetMap. Way 3 is now cut at node 4,
    // way 6 is new, and there is one more stop, listed first.
    const more = result({
        pieces: [piece("1", [1, 2], true), piece("2", [2, 3], true), piece("3_1_2", [3, 4], true), piece("3_2_2", [4, 6], true), piece("4", [6, 7]), piece("6", [4, 9])],
        stops: [platform(104, false), platform(101, true), platform(102, true), platform(103, false)],
        start: "1",
        stop: "3_2_2",
        fetchMerge: true,
        relationVersion: 8,
        downloadHistory: { session: "a", history: [[1], [2]] },
    })
    session.load(more)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(Object.fromEntries(Object.values(session.ways!).map((w) => [w.id, w.member])), {
        1: true,
        2: false,
        "3_1_2": true,
        "3_2_2": true,
        4: true,
        6: false,
    })
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.stops!.map((c) => [c.platform!.id, c.platform!.member]), [[104, false], [101, true], [102, false], [103, true]])

    // the start is the new object for the same way; the end moved to the
    // piece covering most of the old one
    assert.equal(session.startWay, more.ways["1"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.stopWay!.id, "3_2_2")

    assert.equal(session.baseVersion, 7, "the changes still started from version 7")
    assert.equal(session.undoLabel, "Remove stop", "what can be undone is kept")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.downloadHistory!.history, [[1], [2]])

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const [event, detail] = events.at(-1)!
    assert.equal(event, "load")
    assert.equal(detail.merge, true)
    assert.equal(detail.endpointsMoved, true)

    // and undoing still finds the ways, by position
    session.undo()
    session.undo()
    session.undo()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.ways!["2"]!.member, true)
})

test("more map leaves the ends alone when their ways are unchanged", () => {
    const { session, events } = opened()
    events.length = 0

    session.load(result({ fetchMerge: true }))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(events.at(-1)![1].endpointsMoved, false)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.startWay!.id, "1")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.stopWay!.id, "3")
})

test("before any change, a refresh also takes the new relation version", () => {
    const { session } = opened()
    session.load(result({ fetchMerge: true, relationVersion: 8 }))
    assert.equal(session.baseVersion, 8)
})

test("a refresh the user asked for carries the changes on from the relation as it is now", () => {
    const { session } = opened()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Add way", [session.ways!["4"]!], true))

    // more map: still an edit of version 7
    session.load(result({ fetchMerge: true, relationVersion: 8 }))
    assert.equal(session.baseVersion, 7)

    session.load(result({ fetchMerge: true, relationVersion: 8 }), null, { rebase: true })
    assert.equal(session.baseVersion, 8)
    assert.equal(session.undoLabel, "Add way", "the changes are kept")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.toDraft()!.draft.relationVersion, 8)
})

test("loading the relation again as on OpenStreetMap drops the changes and what could be undone", () => {
    const { session } = opened()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Add way", [session.ways!["4"]!], true))

    session.load(result({ relationVersion: 9 }))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.ways!["4"]!.member, false)
    assert.equal(session.undoLabel, null)
    assert.equal(session.baseVersion, 7, "edited is only reset by clear()")
})

test("a draft holds the choices, and restores them on fresh data", () => {
    const { session } = opened()
    assert.equal(session.toDraft(), null, "nothing to keep before a change")

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(endpointEntry("Set end", "stop", session.stopWay, session.ways!["2"]!))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Remove way", [session.ways!["3"]!], false))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Add stop", session.stops![2]!, true))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const { draft, history } = session.toDraft()!
    assert.deepEqual(
        { ...draft, nodes: undefined },
        {
            relationId: 5,
            nameOrRef: "Line 5",
            relationVersion: 7,
            downloadHistory: { session: "a", history: [[1]] },
            ways: { 1: true, 2: true, 3: false, 4: false },
            nodes: undefined,
            stops: ["node,101", "node,102", "node,103"],
            startWay: "1",
            stopWay: "2",
        },
    )
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(Object.keys(draft.nodes!).sort(), ["1", "2"], "nodes of the ways in use, to find them again")
    assert.deepEqual(history.undo.map((entry) => entry.label), ["Set end", "Remove way", "Add stop"])

    // a new page: the relation is downloaded again (as a merge of the same
    // map cells) and the draft is put back on it
    const restored = createSession()
    const events: SessionEvents["load"][] = []
    restored.on("load", (detail) => events.push(detail))
    restored.open(5)
    restored.load(result({ fetchMerge: true, relationVersion: 8 }), JSON.parse(JSON.stringify({ ...draft, history })))

    assert.deepEqual(choices(restored), choices(session))
    assert.equal(restored.edited, true)
    assert.equal(restored.baseVersion, 7, "the version the draft started from, not the current one")
    assert.equal(restored.undoLabel, "Add stop")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual({ merge: events[0]!.merge, endpointsMoved: events[0]!.endpointsMoved, hasDraft: events[0]!.draft !== null }, { merge: false, endpointsMoved: true, hasDraft: true })

    restored.undo()
    restored.undo()
    restored.undo()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(restored.stopWay!.id, "3")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(restored.ways!["3"]!.member, true)
})

test("a draft whose end way is gone falls back to the end on OpenStreetMap", () => {
    const { session } = opened()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(endpointEntry("Set end", "stop", session.stopWay, session.ways!["2"]!))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const { draft } = session.toDraft()!

    const restored = createSession()
    restored.open(5)
    // way 2 no longer exists
    restored.load(result({ pieces: [piece("1", [1, 2], true), piece("3", [3, 4, 6], true), piece("4", [6, 7])], fetchMerge: true }), draft)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(restored.stopWay!.id, "3")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(restored.startWay!.id, "1")
})

test("a route is taken for the revision it was asked for, and announced", () => {
    const { session, events } = opened()
    events.length = 0
    const route = { latLngs: [], warnings: [] }

    assert.equal(session.setRoute(session.revision, route), true)
    assert.equal(session.route, route)

    const error = new Error("timed out")
    assert.equal(session.setRoute(session.revision, null, error), true)
    assert.equal(session.route, null)

    assert.deepEqual(events, [
        ["route", { route, error: null, pending: false }],
        ["route", { route: null, error, pending: false }],
    ])
})

test("every change drops the route, and a route asked for before the change is refused", () => {
    const { session, events } = opened()
    const asked = session.revision
    // TODO(ts-migration): cast to Route, not checked
    session.setRoute(asked, { latLngs: [] } as Route)
    events.length = 0

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Add way", [session.ways!["4"]!], true))

    assert.equal(session.route, null, "the route of the ways before the change is gone at once")
    assert.deepEqual(events[1], ["route", { route: null, error: null, pending: true }])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(events.at(-1)![0], "edit", "and the change is announced after that")

    // the calculation that was running comes back
    // TODO(ts-migration): cast to Route, not checked
    assert.equal(session.setRoute(asked, { latLngs: [[1, 1]] } as Route), false)
    assert.equal(session.route, null)

    // undo, redo and taking in more map count as changes too
    for (const change of [() => session.undo(), () => session.redo(), () => session.load(result({ fetchMerge: true }))]) {
        const before = session.revision
        // TODO(ts-migration): cast to Route, not checked
        session.setRoute(before, { latLngs: [] } as Route)
        change()
        assert.equal(session.route, null)
        // TODO(ts-migration): cast to Route, not checked
        assert.equal(session.setRoute(before, { latLngs: [] } as Route), false)
    }
})

test("a route asked for before the relation was closed or loaded again is refused", () => {
    const { session } = opened()
    const asked = session.revision

    session.clear()
    session.open(5)
    session.load(result())

    // TODO(ts-migration): cast to Route, not checked
    assert.equal(session.setRoute(asked, { latLngs: [] } as Route), false, "the same relation id, but not the same data")
    assert.equal(session.route, null)
    // TODO(ts-migration): cast to Route, not checked
    assert.equal(session.setRoute(session.revision, { latLngs: [] } as Route), true)
})

test("opening and closing a relation start a new epoch; changes and more map do not", () => {
    const session = createSession()
    const epochs = [session.epoch]

    session.open(5)
    epochs.push(session.epoch)
    session.load(result())
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Add way", [session.ways!["4"]!], true))
    session.load(result({ fetchMerge: true }))
    epochs.push(session.epoch)
    session.clear()
    epochs.push(session.epoch)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(epochs[1], epochs[0]! + 1)
    assert.equal(epochs[2], epochs[1])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(epochs[3], epochs[2]! + 1)
})

test("the calculation input is built from the session, or there is none", () => {
    const session = createSession()
    assert.equal(session.calcInput(), null)

    session.open(5)
    session.load(result())
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const input = session.calcInput()!

    assert.equal(input.relationId, 5)
    assert.equal(input.startWay, "1")
    assert.equal(input.stopWay, "3")
    assert.deepEqual(Object.keys(input.ways), ["1", "2", "3"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(input.busStops.map((c) => c.platform!.id), [101, 102])
    assert.deepEqual(input.tags, { type: "route", route: "bus" })

    // a relation with no ways has nothing to calculate from
    session.load(result({ pieces: [], stops: [] }))
    assert.equal(session.calcInput(), null)
})

test("a stop on the route stays on it when more map groups it differently", () => {
    const position = (id: number, member: boolean): StopElement => ({ type: "node", id, member, latLng: [47.6, -122.4], name: `Stop ${id}` })
    // stop position 201 stands alone at the edge of the map, and is on the route
    const { session } = opened(result({ stops: [platform(101, true), { platform: null, stop: position(201, true) }] }))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Remove stop", session.stops![0]!, false))

    // more map brings its platform, and the engine pairs the two
    const paired: StopCollection = { platform: { type: "way", id: 301, member: false, latLng: [47.6, -122.4], name: "Stop 201" }, stop: position(201, true) }
    session.load(result({ stops: [platform(101, true), paired], fetchMerge: true }))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.stops!.map((c) => (c.platform ?? c.stop)!.member), [false, true])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.stops![1]!.platform!.member, true)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.toDraft()!.draft.stops, ["way,301+node,201"])
})

test("a change to a stop can be undone after the stop was grouped differently", () => {
    const position = (id: number, member: boolean): StopElement => ({ type: "node", id, member, latLng: [47.6, -122.4], name: `Stop ${id}` })
    const { session } = opened(result({ stops: [platform(101, true), { platform: null, stop: position(201, false) }] }))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Add stop", session.stops![1]!, true))

    const paired: StopCollection = { platform: { type: "way", id: 301, member: false, latLng: [47.6, -122.4], name: "Stop 201" }, stop: position(201, false) }
    session.load(result({ stops: [platform(101, true), paired], fetchMerge: true }))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.stops![1]!.platform!.member, true)

    const changes = session.undo()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(changes!.stops, [[session.stops?.[1], false]])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.stops![1]!.platform!.member, false)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.stops![1]!.stop!.member, false)
})

// Two platforms served from one stop position: the engine returns a
// collection for each, and both hold the same object for the stop position.
const sharedStopPosition = (): StopCollection[] => {
    const position: StopElement = { type: "node", id: 500, member: null, latLng: [47.6, -122.4], name: "Transit Center" }
    const bay = (id: number): StopCollection => ({ platform: { type: "node", id, member: null, latLng: [47.6, -122.4], name: `Bay ${id}` }, stop: position })
    return [platform(101, true), bay(601), bay(602)]
}

test("adding one of two platforms that share a stop position leaves the other off the route", () => {
    const { session } = opened(result({ stops: sharedStopPosition() }))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Add stop", session.stops![1]!, true))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.stops!.map((c) => [c.platform!.member, c.stop?.member]), [[true, undefined], [true, true], [null, null]])

    // what the calculation gets: whole collections, each wholly on the route
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const input = session.calcInput()!
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(input.busStops.map((c) => c.platform!.id), [101, 601])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(input.busStops.every((c) => (!c.platform || c.platform!.member) && (!c.stop || c.stop!.member)))

    session.undo()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.calcInput()!.busStops.map((c) => c.platform!.id), [101])
})

test("platforms that share a stop position stay apart through more map and a draft", () => {
    const { session } = opened(result({ stops: sharedStopPosition() }))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Add stop", session.stops![1]!, true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const { draft } = session.toDraft()!
    assert.deepEqual(draft.stops, ["node,101", "node,601+node,500"])

    session.load(result({ stops: sharedStopPosition(), fetchMerge: true }))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.stops!.map((c) => Boolean(c.platform!.member)), [true, true, false])

    const restored = createSession()
    restored.open(5)
    restored.load(result({ stops: sharedStopPosition(), fetchMerge: true }), draft)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(restored.stops!.map((c) => Boolean(c.platform!.member)), [true, true, false])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(restored.stops!.map((c) => Boolean(c.stop?.member)), [false, true, false])
})

test("the result of the query is left as it was", () => {
    const data = result({ stops: sharedStopPosition() })
    const { session } = opened(data)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Add stop", session.stops![1]!, true))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(data.busStops[1]!.platform!.member, null)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(data.busStops[1]!.stop!.member, null)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(data.busStops[1]!.stop, data.busStops[2]!.stop)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.notEqual(session.stops![1]!.stop, session.stops![2]!.stop)
})

// A platform between two tracks, with a stop position on each: the engine
// returns a collection for each, and cannot tell which one the relation means,
// so neither is on the route.
const islandPlatform = (): StopCollection[] => {
    const island: StopElement = { type: "way", id: 700, member: null, latLng: [47.6, -122.4], name: "Hub" }
    const track = (id: number, lat: number): StopElement => ({ type: "node", id, member: null, latLng: [lat, -122.4], name: "Hub" })
    return [platform(101, true), { platform: island, stop: track(701, 47.5999) }, { platform: island, stop: track(702, 47.6001) }]
}

test("of two stops with the same platform, a change is to the one it was made to", () => {
    const { session } = opened(result({ stops: islandPlatform() }))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const members = () => session.stops!.map((c) => Boolean(c.platform!.member))

    // the second of the two, as when its pin is clicked
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const changes = session.commit(stopEntry("Add stop Hub", session.stops![2]!, true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(changes!.stops, [[session.stops?.[2], true]])
    assert.deepEqual(members(), [true, false, true])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.calcInput()!.busStops.map((c) => c.stop?.id), [undefined, 702])

    // and the first
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Add stop Hub", session.stops![1]!, true))
    assert.deepEqual(members(), [true, true, true])

    session.undo()
    assert.deepEqual(members(), [true, false, true])
    session.undo()
    assert.deepEqual(members(), [true, false, false])
    session.redo()
    assert.deepEqual(members(), [true, false, true])
})

test("which of two stops with the same platform is on the route survives more map and a draft", () => {
    const { session } = opened(result({ stops: islandPlatform() }))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Add stop Hub", session.stops![2]!, true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const { draft, history } = session.toDraft()!
    assert.deepEqual(draft.stops, ["node,101", "way,700+node,702"])

    session.load(result({ stops: islandPlatform(), fetchMerge: true }))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.stops!.map((c) => Boolean(c.platform!.member)), [true, false, true])

    const restored = createSession()
    restored.open(5)
    restored.load(result({ stops: islandPlatform(), fetchMerge: true }), JSON.parse(JSON.stringify({ ...draft, history })))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(restored.stops!.map((c) => Boolean(c.platform!.member)), [true, false, true])

    restored.undo()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(restored.stops!.map((c) => Boolean(c.platform!.member)), [true, false, false])
})

test("a change saved before pairs were remembered is to the first stop with that platform", () => {
    const { session } = opened(result({ stops: islandPlatform() }))

    // as an older page saved it: the platform's key alone
    const changes = session.commit({ label: "Add stop Hub", stops: [{ key: "way,700", before: false, after: true }] })

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(changes!.stops, [[session.stops?.[1], true]])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.stops!.map((c) => Boolean(c.platform!.member)), [true, true, false])
})

test("an end way that was deleted on OpenStreetMap moves to where the relation ends there", () => {
    const { session } = opened()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(endpointEntry("Set end", "stop", session.stopWay, session.ways!["2"]!))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Remove way", [session.ways!["3"]!], false))

    // refreshed: way 2 is gone, and the relation on OpenStreetMap ends on way 3
    session.load(result({ pieces: [piece("1", [1, 2], true), piece("3", [3, 4, 6], true), piece("4", [6, 7])], fetchMerge: true }))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.stopWay!.id, "3")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.stopWay, session.ways!["3"]!)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.ways!["3"]!.member, true, "the last way is on the route, though the user had taken it off")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.startWay!.id, "1")
    assert.notEqual(session.calcInput(), null)
})

test("the first and the last way are on the route after a draft is restored", () => {
    const { session } = opened()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(endpointEntry("Set end", "stop", session.stopWay, session.ways!["2"]!))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Remove way", [session.ways!["3"]!], false))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const { draft } = session.toDraft()!

    const restored = createSession()
    restored.open(5)
    // way 2 no longer exists: the end falls back to way 3, which the draft has off the route
    restored.load(result({ pieces: [piece("1", [1, 2], true), piece("3", [3, 4, 6], true), piece("4", [6, 7])], fetchMerge: true }), draft)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(restored.stopWay!.id, "3")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(restored.ways!["3"]!.member, true)
})

test("the ends of the route are the loaded way objects, also when the result has copies of them", () => {
    const data = result()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    data.startWay = { ...data.startWay! }
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    data.stopWay = { ...data.stopWay! }
    const { session } = opened(data)

    assert.equal(session.startWay, data.ways["1"])
    assert.equal(session.stopWay, data.ways["3"])
})

test("closing the relation empties the session", () => {
    const { session, events, names } = opened()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(waysEntry("Add way", [session.ways!["4"]!], true))
    // TODO(ts-migration): cast to Route, not checked
    session.setRoute(session.revision, { latLngs: [] } as Route)
    events.length = 0

    session.clear()

    assert.deepEqual(
        [session.relationId, session.tags, session.ways, session.stops, session.startWay, session.stopWay, session.route, session.downloadHistory, session.downloadTriggers, session.baseVersion],
        [null, null, null, null, null, null, null, null, null, null],
    )
    assert.equal(session.edited, false)
    assert.equal(session.undoLabel, null)
    assert.equal(session.toDraft(), null)
    assert.deepEqual(names(), ["history", "route", "clear"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(events[1]![1], { route: null, error: null, pending: false }, "no new route is coming")

    // a change that arrives late does nothing
    assert.equal(session.undo(), null)
})

test("a listener can be removed again", () => {
    const session = createSession()
    let calls = 0
    const remove = session.on("route", () => calls++)

    session.setRoute(session.revision, null)
    remove()
    session.setRoute(session.revision, null)

    assert.equal(calls, 1)
})

// --- entry and exit (https://github.com/watmildon/humPTy-osm/issues/26) ---

// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const entryExits = (session: Session) => session.stops!.map((c) => c.entryExit ?? null)

test("a stop's entry and exit choice is a change: it goes to the calculation, and can be undone", () => {
    const { session, names, events } = opened()
    events.length = 0
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const changes = session.commit(entryExitEntry("Set stop Stop 102 to exit only", session.stops![1]!, "exit_only"))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(changes!.entryExit, [[session.stops?.[1], "exit_only"]])
    assert.deepEqual(names(), ["history", "route", "edit"])
    assert.equal(session.edited, true)
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        session.calcInput()!.busStops.map((c) => c.entryExit ?? null),
        [null, "exit_only"],
    )

    session.undo()
    assert.deepEqual(entryExits(session), [null, null, null])
    session.redo()
    assert.deepEqual(entryExits(session), [null, "exit_only", null])

    // it stays with the stop off the route, and applies again when it is back
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Remove stop", session.stops![1]!, false))
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        session.calcInput()!.busStops.map((c) => c.platform!.id),
        [101],
    )
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Add stop", session.stops![1]!, true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.calcInput()!.busStops[1]!.entryExit, "exit_only")
})

test("entry and exit choices survive more map, also where stops are grouped differently, and undo still finds them", () => {
    const position = (id: number, member: boolean): StopElement => ({ type: "node", id, member, latLng: [47.6, -122.4], name: `Stop ${id}` })
    const { session } = opened(result({ stops: [platform(101, true), { platform: null, stop: position(201, true) }] }))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(entryExitEntry("Set stop to entry only", session.stops![1]!, "entry_only"))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(entryExitEntry("Set stop to exit only", session.stops![0]!, "exit_only"))

    // more map brings stop position 201 its platform, and one more stop first
    const paired: StopCollection = { platform: { type: "way", id: 301, member: false, latLng: [47.6, -122.4], name: "Stop 201" }, stop: position(201, true) }
    session.load(result({ stops: [platform(104, false), platform(101, true), paired], fetchMerge: true }))
    assert.deepEqual(entryExits(session), [null, "exit_only", "entry_only"])
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        session.calcInput()!.busStops.map((c) => c.entryExit ?? null),
        ["exit_only", "entry_only"],
    )

    session.undo()
    session.undo()
    assert.deepEqual(entryExits(session), [null, null, null])
})

test("a choice on a lone stop position goes to both platforms more map pairs it with, and undo takes it from both", () => {
    const position = (id: number, member: boolean): StopElement => ({ type: "node", id, member, latLng: [47.6, -122.4], name: `Stop ${id}` })
    const bay = (id: number): StopElement => ({ type: "way", id, member: false, latLng: [47.6, -122.4], name: `Bay ${id}` })
    const { session } = opened(result({ stops: [platform(101, true), { platform: null, stop: position(201, true) }] }))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(entryExitEntry("Set stop to exit only", session.stops![1]!, "exit_only"))

    session.load(
        result({
            stops: [platform(101, true), { platform: bay(301), stop: position(201, false) }, { platform: bay(302), stop: position(201, false) }],
            fetchMerge: true,
        }),
    )
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        session.stops!.map((c) => (c.platform ?? c.stop)!.member),
        [true, true, true],
    )
    assert.deepEqual(entryExits(session), [null, "exit_only", "exit_only"])

    session.undo()
    assert.deepEqual(entryExits(session), [null, null, null])
    session.redo()
    assert.deepEqual(entryExits(session), [null, "exit_only", "exit_only"])
})

test("a draft keeps the entry and exit choices; one saved before they were kept still loads", () => {
    const { session } = opened()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(entryExitEntry("Set stop to entry only", session.stops![0]!, "entry_only"))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(entryExitEntry("Set stop to exit only", session.stops![2]!, "exit_only"))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const { draft, history } = session.toDraft()!
    assert.deepEqual(draft.entryExit, { "node,101": "entry_only", "node,103": "exit_only" })

    const restored = createSession()
    restored.open(5)
    restored.load(result({ fetchMerge: true }), JSON.parse(JSON.stringify({ ...draft, history })))
    assert.deepEqual(entryExits(restored), ["entry_only", null, "exit_only"])
    restored.undo()
    assert.deepEqual(entryExits(restored), ["entry_only", null, null])

    // a draft without them, as saved before
    const older = createSession()
    older.open(5)
    const { entryExit, ...withoutChoices } = draft
    older.load(result({ fetchMerge: true }), JSON.parse(JSON.stringify(withoutChoices)))
    assert.deepEqual(entryExits(older), [null, null, null])

    // a draft with no choices does not mention them
    const plain = opened().session
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    plain.commit(stopEntry("Add stop", plain.stops![2]!, true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal("entryExit" in plain.toDraft()!.draft, false)
})

test("loading the relation again as on OpenStreetMap drops the entry and exit choices", () => {
    const { session } = opened()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(entryExitEntry("Set stop to entry only", session.stops![0]!, "entry_only"))
    session.load(result())
    assert.deepEqual(entryExits(session), [null, null, null])
})

// --- turn-round points (https://github.com/watmildon/humPTy-osm/issues/66) ---

test("turn-round points start as the relation says, change with the user, and go to the calculation", () => {
    const { session, names, events } = opened(result({ turnNodes: [6] }))
    assert.deepEqual(session.turnNodes, [6])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.calcInput()!.turnNodes, [6])
    assert.equal(session.edited, false)

    events.length = 0
    const changes = session.commit(turnEntry("Add U-turn", 2, true, false))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(changes!.turnNodes, [[2, true]])
    assert.deepEqual(names(), ["history", "route", "edit"])
    assert.equal(session.edited, true)
    assert.equal(session.undoLabel, "Add U-turn")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.calcInput()!.turnNodes, [6, 2])

    session.commit(turnEntry("Remove U-turn", 6, false, true))
    assert.deepEqual(session.turnNodes, [2])
    session.undo()
    assert.deepEqual(session.turnNodes, [2, 6])
    session.undo()
    assert.deepEqual(session.turnNodes, [6])
    session.redo()
    assert.deepEqual(session.turnNodes, [6, 2])

    // what the session gives is not what it holds
    session.turnNodes.push(99)
    assert.deepEqual(session.turnNodes, [6, 2])

    // a result without any (an engine from before them) has none
    assert.deepEqual(opened().session.turnNodes, [])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(opened().session.calcInput()!.turnNodes, [])
})

test("more map keeps the user's turn-round points; loading the relation again takes those it says", () => {
    const { session } = opened(result({ turnNodes: [6] }))
    session.commit(turnEntry("Remove U-turn", 6, false, true))
    session.commit(turnEntry("Add U-turn", 2, true, false))

    session.load(result({ fetchMerge: true, turnNodes: [6] }))
    assert.deepEqual(session.turnNodes, [2])
    assert.equal(session.undoLabel, "Add U-turn")

    session.load(result({ turnNodes: [6] }))
    assert.deepEqual(session.turnNodes, [6])

    session.clear()
    assert.deepEqual(session.turnNodes, [])
})

test("a draft keeps the turn-round points the user changed, and otherwise takes those the relation says", () => {
    // draft: as a draft is kept, which can hold anything
    const restore = (draft: object, data: QueryResult) => {
        const restored = createSession()
        restored.open(5)
        restored.load(data, JSON.parse(JSON.stringify(draft)))
        return restored
    }

    // changed: the draft has them, also when none are left
    const { session } = opened(result({ turnNodes: [6] }))
    session.commit(turnEntry("Remove U-turn", 6, false, true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    let saved = session.toDraft()!
    assert.deepEqual(saved.draft.turnNodes, [])
    let restored = restore({ ...saved.draft, history: saved.history }, result({ fetchMerge: true, turnNodes: [6] }))
    assert.deepEqual(restored.turnNodes, [])
    restored.undo()
    assert.deepEqual(restored.turnNodes, [6])

    session.commit(turnEntry("Add U-turn", 2, true, false))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    saved = session.toDraft()!
    assert.deepEqual(saved.draft.turnNodes, [2])
    assert.deepEqual(restore(saved.draft, result({ fetchMerge: true, turnNodes: [6] })).turnNodes, [2])

    // back to what the relation says, or never changed: the draft does not
    // mention them, like one saved before they were kept
    session.undo()
    session.undo()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal("turnNodes" in session.toDraft()!.draft, false)
    const other = opened(result({ turnNodes: [6] })).session
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    other.commit(stopEntry("Add stop", other.stops![2]!, true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    saved = other.toDraft()!
    assert.equal("turnNodes" in saved.draft, false)
    assert.deepEqual(restore(saved.draft, result({ fetchMerge: true, turnNodes: [6] })).turnNodes, [6])
    // and follows the relation when that has changed on OpenStreetMap since
    assert.deepEqual(restore(saved.draft, result({ fetchMerge: true, turnNodes: [4] })).turnNodes, [4])

    // what cannot be read is not taken
    assert.deepEqual(restore({ ...saved.draft, turnNodes: "nope" }, result({ fetchMerge: true, turnNodes: [6] })).turnNodes, [6])
    assert.deepEqual(restore({ ...saved.draft, turnNodes: [2, "x", 3.5, 4] }, result({ fetchMerge: true })).turnNodes, [2, 4])
})

// A platform between two tracks that the relation lists without a stop
// position: the engine gives it a collection of its own, on the route, beside
// its two pairings, which are not (https://github.com/watmildon/humPTy-osm/issues/19).
const islandListedAlone = (): StopCollection[] => {
    const island = (member: boolean | null): StopElement => ({ type: "way", id: 300, member, latLng: [47.6, -122.4], name: "Island", public_transport: "platform" })
    const position = (id: number): StopElement => ({ type: "node", id, member: null, latLng: [47.6, -122.4], name: "Island", public_transport: "stop_position" })
    const shared = island(null)
    return [platform(101, true), { platform: shared, stop: position(311) }, { platform: shared, stop: position(312) }, { platform: island(true), stop: null }]
}
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const onRoute = (session: Session) => session.stops!.map((c) => Boolean((c.platform ?? c.stop)!.member))

test("a platform in three collections: only its own collection is on the route, through more map and a draft", () => {
    const { session } = opened(result({ stops: islandListedAlone() }))
    assert.deepEqual(onRoute(session), [true, false, false, true])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.calcInput()!.busStops.map((c) => [c.platform!.id, c.stop?.id ?? null]), [
        [101, null],
        [300, null],
    ])

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(entryExitEntry("Set stop Island to exit only", session.stops![3]!, "exit_only"))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Add stop Island", session.stops![1]!, true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const { draft, history } = session.toDraft()!
    assert.deepEqual(draft.stops, ["node,101", "way,300+node,311", "way,300"])
    assert.deepEqual(draft.entryExit, { "way,300": "exit_only" })

    // more map: the same three collections again
    session.load(result({ stops: islandListedAlone(), fetchMerge: true }))
    assert.deepEqual(onRoute(session), [true, true, false, true])
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        session.stops!.map((c) => c.entryExit ?? null),
        [null, null, null, "exit_only"],
    )

    const restored = createSession()
    restored.open(5)
    restored.load(result({ stops: islandListedAlone(), fetchMerge: true }), JSON.parse(JSON.stringify({ ...draft, history })))
    assert.deepEqual(onRoute(restored), [true, true, false, true])
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        restored.stops!.map((c) => c.entryExit ?? null),
        [null, null, null, "exit_only"],
    )

    // undone, in turn
    restored.undo()
    assert.deepEqual(onRoute(restored), [true, false, false, true])
    restored.undo()
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        restored.stops!.map((c) => c.entryExit ?? null),
        [null, null, null, null],
    )
})

test("a platform's own collection taken off the route stays off through more map", () => {
    const { session } = opened(result({ stops: islandListedAlone() }))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Remove stop Island", session.stops![3]!, false))
    assert.deepEqual(onRoute(session), [true, false, false, false])

    session.load(result({ stops: islandListedAlone(), fetchMerge: true }))
    assert.deepEqual(onRoute(session), [true, false, false, false])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.calcInput()!.busStops.map((c) => c.platform!.id), [101])
    // what was loaded is still told to the calculation, so the platform is removed
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(session.calcInput()!.loaded.stops.includes("way/300"))
})
