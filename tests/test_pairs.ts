// Platforms paired with stop positions by hand (src/core/stops.ts applyPairs,
// history.ts pairEntry, and the session that keeps the pairs).
import assert from "node:assert/strict"
import { test } from "node:test"

import { createHistory, entryExitEntry, pairEntry, stopEntry } from "../src/core/history.ts"
import { createSession } from "../src/core/session.ts"
import type { QueryResult, Session, SessionEvents } from "../src/core/session.ts"
import type { StopCollection, StopElement } from "../src/core/stops.ts"
import { applyPairs, collectionKey } from "../src/core/stops.ts"
import { latLngOf, platform, result } from "./support/session_data.ts"

const position = (id: number, member: boolean | null = false): StopElement => ({ type: "node", id, member, latLng: latLngOf(id), name: `Stop ${id}` })
const bay = (id: number, member: boolean | null = false): StopElement => ({ type: "way", id, member, latLng: latLngOf(id), name: `Bay ${id}` })

const keys = (stops: StopCollection[]) => stops.map(collectionKey)
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const members = (session: Session) => Object.fromEntries(session.stops!.map((c) => [collectionKey(c), Boolean((c.platform ?? c.stop)!.member)]))
// what the user sees of the stops: every collection with its elements' membership and its choice
const snapshot = (session: Session) => JSON.parse(JSON.stringify(session.stops))

// --- applyPairs ---

test("a platform paired with another platform's stop position takes it, and leaves its own on its own", () => {
    const base: StopCollection[] = [
        { platform: bay(1, true), stop: position(11, true) },
        { platform: bay(2, true), stop: position(12, true) },
    ]

    const stops = applyPairs(base, { "way,1": "node,12" })

    assert.deepEqual(keys(stops), ["way,1+node,12", "way,2", "node,11"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(stops[0]!.stop!.member, true, "the stop position goes with its platform")
    assert.equal(stops[2]!.stop!.member, false, "a stop position left on its own is off the route")
    assert.deepEqual(keys(base), ["way,1+node,11", "way,2+node,12"], "the engine's collections are left as they were")
})

test("a platform paired with a stop position on its own takes it in", () => {
    const base: StopCollection[] = [{ platform: bay(1), stop: position(11) }, { platform: null, stop: position(13) }, platform(101, true)]
    assert.deepEqual(keys(applyPairs(base, { "way,1": "node,13" })), ["way,1+node,13", "node,101", "node,11"])
})

test("a platform unpaired stands alone, and so does its stop position", () => {
    const base: StopCollection[] = [{ platform: bay(1, true), stop: position(11, true) }]
    const stops = applyPairs(base, { "way,1": null })
    assert.deepEqual(keys(stops), ["way,1", "node,11"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(stops[0]!.platform!.member, true)
    assert.equal(stops[1]!.stop!.member, false)
})

test("a platform the engine put with two stop positions ends up in one collection", () => {
    const island = bay(700)
    const base: StopCollection[] = [{ platform: island, stop: position(701) }, platform(101, true), { platform: island, stop: position(702) }]

    assert.deepEqual(keys(applyPairs(base, { "way,700": "node,702" })), ["node,101", "way,700+node,702", "node,701"])
    assert.deepEqual(keys(applyPairs(base, { "way,700": null })), ["way,700", "node,101", "node,701", "node,702"])
})

test("of two platforms that share a stop position, the other one loses it", () => {
    const shared = position(500)
    const base: StopCollection[] = [{ platform: bay(601), stop: shared }, { platform: bay(602), stop: shared }]

    const stops = applyPairs(base, { "way,602": "node,500" })
    assert.deepEqual(keys(stops), ["way,601", "way,602+node,500"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.notEqual(stops[1]!.stop, shared, "elements are copies")
})

test("a pair whose platform or stop position is not loaded is left for later", () => {
    const base: StopCollection[] = [{ platform: bay(1, true), stop: position(11, true) }, { platform: null, stop: position(12) }]

    const stops = applyPairs(base, { "way,99": "node,12", "way,1": "node,99" })

    assert.deepEqual(stops, base)
    assert.notEqual(stops[0], base[0])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.notEqual(stops[0]!.platform, base[0]!.platform)
})

test("pairs give the same stops whatever order they were made in", () => {
    const base = (): StopCollection[] => [
        { platform: bay(1), stop: position(11) },
        { platform: bay(2), stop: position(12) },
        { platform: bay(3), stop: position(13) },
    ]
    const swapped = { "way,1": "node,12", "way,2": "node,11", "way,3": null }
    const reversed = Object.fromEntries(Object.entries(swapped).reverse())

    assert.deepEqual(keys(applyPairs(base(), swapped)), ["way,1+node,12", "way,2+node,11", "way,3", "node,13"])
    assert.deepEqual(applyPairs(base(), reversed), applyPairs(base(), swapped))
})

// --- the session ---

// Platform 301 is paired with stop position 201, platform 302 with 202, both
// on the route; stop position 203 stands alone, off the route; platform 101
// has no stop position.
const pairedStops = (): StopCollection[] => [
    platform(101, true),
    { platform: bay(301, true), stop: position(201, true) },
    { platform: bay(302, true), stop: position(202, true) },
    { platform: null, stop: position(203, false) },
]

const opened = (data: QueryResult = result({ stops: pairedStops() })) => {
    const session = createSession()
    const events: [keyof SessionEvents, any][] = []
    for (const event of ["load", "edit"] as const) session.on(event, (detail) => events.push([event, detail]))
    session.open(5)
    session.load(data)
    return { session, events }
}

test("a pairing is a change: the stops are made anew, and undo and redo give back exactly what was there", () => {
    const { session, events } = opened()
    const before = snapshot(session)
    events.length = 0

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const changes = session.commit(pairEntry("Pair Bay 301 with Stop 202", "way,301", "node,202", session))!

    assert.deepEqual(changes.pairs, [["way,301", { stop: "node,202" }]])
    assert.equal(changes.rebuiltStops, session.stops)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(keys(session.stops!), ["node,101", "way,301+node,202", "way,302", "node,203", "node,201"])
    assert.deepEqual(members(session), { "node,101": true, "way,301+node,202": true, "way,302": true, "node,203": false, "node,201": false })
    assert.deepEqual(session.pairs, { "way,301": "node,202" })
    assert.ok(changes.points.length > 0)
    assert.deepEqual(events.map(([event]) => event), ["edit"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(events[0]![1].changes, changes)
    const after = snapshot(session)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const undone = session.undo()!
    assert.deepEqual(undone.pairs, [["way,301", null]])
    assert.deepEqual(snapshot(session), before)
    assert.deepEqual(session.pairs, {})

    session.redo()
    assert.deepEqual(snapshot(session), after)
    assert.deepEqual(session.pairs, { "way,301": "node,202" })
})

test("the stop position takes its platform's membership", () => {
    // platform 302 off the route, stop position 203 alone on it
    const stops = pairedStops()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    stops[2]!.platform!.member = false
    stops[2]!.stop!.member = false
    stops[3]!.stop!.member = true
    const { session } = opened(result({ stops }))
    const before = snapshot(session)

    session.commit(pairEntry("Pair Bay 302 with Stop 203", "way,302", "node,203", session))
    assert.deepEqual(members(session), { "node,101": true, "way,301+node,201": true, "way,302+node,203": false, "node,202": false })
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.stops![2]!.stop!.member, false)

    session.undo()
    assert.deepEqual(snapshot(session), before)

    // and a platform on the route takes a stop position that was off it along
    session.redo()
    session.commit(pairEntry("Pair Bay 301 with Stop 202", "way,301", "node,202", session))
    assert.deepEqual(members(session), { "node,101": true, "way,301+node,202": true, "way,302+node,203": false, "node,201": false })
})

test("an unpaired platform keeps its membership, and its stop position goes off the route", () => {
    const { session } = opened()
    const before = snapshot(session)

    session.commit(pairEntry("Unpair Bay 301", "way,301", null, session))

    assert.deepEqual(members(session), { "node,101": true, "way,301": true, "way,302+node,202": true, "node,203": false, "node,201": false })
    assert.deepEqual(session.pairs, { "way,301": null })

    session.undo()
    assert.deepEqual(snapshot(session), before)
})

test("a platform's entry and exit choice stays with it", () => {
    const { session } = opened()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(entryExitEntry("Set Bay 301 to exit only", session.stops![1]!, "exit_only"))
    const before = snapshot(session)

    session.commit(pairEntry("Pair Bay 301 with Stop 203", "way,301", "node,203", session))
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        session.stops!.map((c) => [collectionKey(c), c.entryExit ?? null]),
        [
            ["node,101", null],
            ["way,301+node,203", "exit_only"],
            ["way,302+node,202", null],
            ["node,201", null],
        ],
    )
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.calcInput()!.busStops.find((c) => c.platform?.id === 301)!.entryExit, "exit_only")

    session.undo()
    assert.deepEqual(snapshot(session), before)
})

test("a stop position another platform was paired with by hand leaves that platform alone, and undo pairs them again", () => {
    const { session } = opened()
    session.commit(pairEntry("Pair Bay 301 with Stop 203", "way,301", "node,203", session))
    const before = snapshot(session)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const changes = session.commit(pairEntry("Pair Bay 302 with Stop 203", "way,302", "node,203", session))!

    assert.deepEqual(changes.pairs, [
        ["way,302", { stop: "node,203" }],
        ["way,301", { stop: null }],
    ])
    assert.deepEqual(session.pairs, { "way,301": null, "way,302": "node,203" })
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(keys(session.stops!), ["node,101", "way,301", "way,302+node,203", "node,201", "node,202"])

    session.undo()
    assert.deepEqual(snapshot(session), before)
    assert.deepEqual(session.pairs, { "way,301": "node,203" })
})

test("a pairing that changes nothing, or names what is not loaded, is not recorded", () => {
    const { session } = opened()

    assert.equal(session.commit(pairEntry("Pair Bay 999", "way,999", "node,201", session)), null)
    assert.equal(session.commit(pairEntry("Pair Bay 301", "way,301", "node,999", session)), null)
    assert.equal(session.undoLabel, null)

    session.commit(pairEntry("Pair Bay 301 with Stop 203", "way,301", "node,203", session))
    assert.equal(session.commit(pairEntry("Pair Bay 301 with Stop 203", "way,301", "node,203", session)), null)
    assert.equal(session.undoCount, 1)
})

test("a stop taken off the route after a pairing is undone in order", () => {
    const { session } = opened()
    const before = snapshot(session)

    session.commit(pairEntry("Pair Bay 301 with Stop 203", "way,301", "node,203", session))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Remove stop", session.stops![1]!, false))
    assert.equal(members(session)["way,301+node,203"], false)

    session.undo()
    assert.equal(members(session)["way,301+node,203"], true)
    session.undo()
    assert.deepEqual(snapshot(session), before)
})

test("more map keeps the pairs, also where the engine pairs differently", () => {
    const { session } = opened()
    session.commit(pairEntry("Pair Bay 301 with Stop 203", "way,301", "node,203", session))

    // the engine now puts platform 301 with stop position 202, and 302 with 201
    session.load(
        result({
            stops: [
                platform(101, true),
                { platform: bay(301, true), stop: position(202, true) },
                { platform: bay(302, true), stop: position(201, true) },
                { platform: null, stop: position(203, false) },
            ],
            fetchMerge: true,
        }),
    )

    assert.deepEqual(session.pairs, { "way,301": "node,203" })
    assert.deepEqual(members(session), { "node,101": true, "way,301+node,203": true, "way,302+node,201": true, "node,202": false })
    assert.equal(session.undoLabel, "Pair Bay 301 with Stop 203")

    // undo takes the pair off, and the engine's pairing is back
    session.undo()
    assert.deepEqual(session.pairs, {})
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(keys(session.stops!), ["node,101", "way,301+node,202", "way,302+node,201", "node,203"])
    assert.deepEqual(members(session), { "node,101": true, "way,301+node,202": true, "way,302+node,201": true, "node,203": false })
})

test("a pair waits for the download that brings its stop position", () => {
    const { session } = opened()
    session.commit(pairEntry("Pair Bay 301 with Stop 203", "way,301", "node,203", session))

    // stop position 203 is not in this result
    session.load(result({ stops: pairedStops().slice(0, 3), fetchMerge: true }))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(keys(session.stops!), ["node,101", "way,301+node,201", "way,302+node,202"])
    assert.deepEqual(session.pairs, { "way,301": "node,203" })

    session.load(result({ stops: pairedStops(), fetchMerge: true }))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(keys(session.stops!), ["node,101", "way,301+node,203", "way,302+node,202", "node,201"])
    assert.equal(members(session)["way,301+node,203"], true, "the platform was on the route")
})

test("loading the relation as on OpenStreetMap drops the pairs", () => {
    const { session } = opened()
    session.commit(pairEntry("Pair Bay 301 with Stop 203", "way,301", "node,203", session))

    session.load(result({ stops: pairedStops() }))

    assert.deepEqual(session.pairs, {})
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(keys(session.stops!), keys(pairedStops()))
})

test("a draft keeps the pairs, and restores them with what can be undone", () => {
    const { session } = opened()
    session.commit(pairEntry("Pair Bay 302 with Stop 203", "way,302", "node,203", session))
    session.commit(pairEntry("Unpair Bay 301", "way,301", null, session))
    const saved = snapshot(session)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const { draft, history } = session.toDraft()!
    assert.deepEqual(draft.pairs, { "way,301": null, "way,302": "node,203" })

    const restored = createSession()
    restored.open(5)
    restored.load(result({ stops: pairedStops(), fetchMerge: true }), JSON.parse(JSON.stringify({ ...draft, history })))

    assert.deepEqual(restored.pairs, draft.pairs)
    assert.deepEqual(snapshot(restored), saved)

    restored.undo()
    restored.undo()
    assert.deepEqual(restored.pairs, {})
    assert.deepEqual(members(restored), { "node,101": true, "way,301+node,201": true, "way,302+node,202": true, "node,203": false })
})

test("a draft without pairs is as it was, and an unreadable one is left out", () => {
    const { session } = opened()
    session.commit(stopEntry("Remove stop", session.stops![0]!, false))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(Object.hasOwn(session.toDraft()!.draft, "pairs"), false)

    const restored = createSession()
    restored.open(5)
    // TODO(ts-migration): a draft with unreadable pairs, cast on purpose; the ! is asserted, not checked
    const draft = { ...session.toDraft()!.draft, pairs: { "way,301": 5, "way,302": "node,203" } as any }
    restored.load(result({ stops: pairedStops(), fetchMerge: true }), draft)
    assert.deepEqual(restored.pairs, { "way,302": "node,203" })

    const other = createSession()
    other.open(5)
    // TODO(ts-migration): a draft with unreadable pairs, cast on purpose; the ! is asserted, not checked
    other.load(result({ stops: pairedStops(), fetchMerge: true }), { ...session.toDraft()!.draft, pairs: ["way,301"] as any })
    assert.deepEqual(other.pairs, {})
    assert.deepEqual(keys(other.stops!), keys(pairedStops()))
})

test("a pair is not on the route only because its stop position was on the route alone", () => {
    const stops: StopCollection[] = [platform(101, true), { platform: bay(301, false), stop: null }, { platform: null, stop: position(201, true) }]
    const { session } = opened(result({ stops }))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Remove stop", session.stops![0]!, false))

    // as a draft could hold it: the stop position on the route alone, and
    // paired with its platform since
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const draft = { ...session.toDraft()!.draft, stops: ["node,201"], pairs: { "way,301": "node,201" } }
    const restored = createSession()
    restored.open(5)
    restored.load(result({ stops, fetchMerge: true }), draft)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(keys(restored.stops!), ["node,101", "way,301+node,201"])
    assert.deepEqual(members(restored), { "node,101": false, "way,301+node,201": false })
})

test("the history reads pairs from a draft, and leaves out stacks that cannot be read", () => {
    const history = createHistory()
    const entry = (pairs: unknown) => ({ label: "Pair", pairs })

    history.load({ undo: [entry([{ platform: "way,1", before: null, after: { stop: "node,2" } }]), entry([{ platform: "way,1", before: { stop: null }, after: null }])], redo: [] })
    assert.equal(history.undoCount, 2)

    for (const bad of [
        [{ platform: "way,1", before: null, after: { stop: 2 } }],
        [{ platform: 1, before: null, after: null }],
        [{ platform: "way,1", before: "node,2", after: null }],
        [{ before: null, after: null }],
        {},
    ]) {
        history.load({ undo: [entry(bad)], redo: [] })
        assert.equal(history.undoCount, 0, JSON.stringify(bad))
    }
})
