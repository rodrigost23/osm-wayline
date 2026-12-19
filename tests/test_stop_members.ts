// Stop collections and their place on the route (src/core/stops.ts,
// page code).
import assert from "node:assert/strict"
import { test } from "node:test"

import {
    collectionKey,
    entryExitChoices,
    entryExitInEffect,
    findCollection,
    findEntryExitCollections,
    isStopMember,
    setEntryExitChoices,
    setStopMembers,
    stopElement,
    stopKeys,
    stopMemberKeys,
} from "../src/core/stops.ts"
import type { EmptyCollection, EntryExitChoice, RouteMember, StopCollection, StopElement } from "../src/core/stops.ts"

const platform = (id: number, member: boolean, type = "node"): StopElement => ({ type, id, member })
const position = (id: number, member: boolean): StopElement => ({ type: "node", id, member })

test("a collection is known by its platform, or by its stop position when there is none", () => {
    const pair = { platform: platform(1, true, "way"), stop: position(2, true) }
    const lonePlatform = { platform: platform(3, false), stop: null }
    const lonePosition = { platform: null, stop: position(4, true) }
    const empty = { platform: null, stop: null }

    assert.equal(stopElement(pair), pair.platform)
    assert.equal(stopElement(lonePosition), lonePosition.stop)
    assert.equal(stopElement(empty), null)

    assert.deepEqual([pair, lonePlatform, lonePosition, empty].map(isStopMember), [true, false, true, false])
})

test("the type is part of the key: a node and a way can share a number", () => {
    const stops: StopCollection[] = [
        { platform: platform(5, true, "node"), stop: null },
        { platform: platform(5, false, "way"), stop: null },
    ]
    assert.deepEqual(stopMemberKeys(stops), ["node,5"])
})

test("the member keys are those of the collections on the route, in order", () => {
    const stops: (StopCollection | EmptyCollection)[] = [
        { platform: platform(1, true), stop: position(2, true) },
        { platform: platform(3, false), stop: null },
        { platform: null, stop: position(4, true) },
        { platform: null, stop: null },
    ]
    assert.deepEqual(stops.map(stopKeys), [["node,1", "node,2"], ["node,3"], ["node,4"], []])
    assert.deepEqual(stopMemberKeys(stops), ["node,1+node,2", "node,4"])
    assert.deepEqual(stopMemberKeys(null), [], "nothing loaded")
})

test("setting the members marks platform and stop position alike, and clears the rest", () => {
    const stops: (StopCollection | EmptyCollection)[] = [
        { platform: platform(1, false), stop: position(2, false) },
        { platform: platform(3, true), stop: position(6, true) },
        { platform: null, stop: position(4, true) },
        { platform: null, stop: null },
    ]

    setStopMembers(stops, ["node,1"])

    assert.deepEqual(stops, [
        { platform: platform(1, true), stop: position(2, true) },
        { platform: platform(3, false), stop: position(6, false) },
        { platform: null, stop: position(4, false) },
        { platform: null, stop: null },
    ])
})

test("a pair is matched by its platform or by its stop position", () => {
    const stops: StopCollection[] = [{ platform: platform(1, false), stop: position(2, false) }]

    setStopMembers(stops, ["node,2"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(isStopMember(stops[0]!), true)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(stops[0]!.platform!.member, true)

    setStopMembers(stops, ["node,1"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(isStopMember(stops[0]!), true)

    setStopMembers(stops, ["node,7"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(isStopMember(stops[0]!), false)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(stops[0]!.stop!.member, false)
})

test("a stop position on the route stays on it when a download finds its platform", () => {
    // at the edge of the downloaded map: the stop position stands alone
    const loaded: StopCollection[] = [{ platform: null, stop: position(4, true) }]
    const keys = stopMemberKeys(loaded)

    // more map: the engine pairs it with the platform across the road
    const again: StopCollection[] = [{ platform: platform(9, false, "way"), stop: position(4, false) }]
    setStopMembers(again, keys)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(isStopMember(again[0]!), true)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(stopElement(again[0]!), again[0]!.platform, "though it is now known by the platform")
})

test("a pair on the route is followed by its platform when the stop position goes to another", () => {
    const loaded: StopCollection[] = [{ platform: platform(1, true), stop: position(2, true) }]
    const keys = stopMemberKeys(loaded)

    const again: StopCollection[] = [
        { platform: platform(1, false), stop: null },
        { platform: platform(8, false), stop: position(2, false) },
        { platform: platform(3, false), stop: null },
    ]
    setStopMembers(again, keys)

    assert.deepEqual(again.map(isStopMember), [true, false, false])
})

test("of two platforms served from one stop position, only the one on the route is remembered", () => {
    // each platform is a collection, with the same stop position
    const loaded: StopCollection[] = [
        { platform: platform(1, true), stop: position(5, true) },
        { platform: platform(2, false), stop: position(5, false) },
    ]
    const keys = stopMemberKeys(loaded)
    assert.deepEqual(keys, ["node,1+node,5"])

    const again: StopCollection[] = [
        { platform: platform(1, false), stop: position(5, false) },
        { platform: platform(2, false), stop: position(5, false) },
    ]
    setStopMembers(again, keys)

    assert.deepEqual(again.map(isStopMember), [true, false])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(again.map((c) => c.stop!.member), [true, false])
})

test("the key of a collection names both of its elements", () => {
    assert.equal(collectionKey({ platform: platform(1, true, "way"), stop: position(2, true) }), "way,1+node,2")
    assert.equal(collectionKey({ platform: platform(3, false), stop: null }), "node,3")
    assert.equal(collectionKey({ platform: null, stop: position(4, true) }), "node,4")
    assert.equal(collectionKey({ platform: null, stop: null }), null)
})

// A platform between two tracks: a collection with the stop position on each.
const island = (first: boolean, second: boolean): StopCollection[] => [
    { platform: platform(1, first, "way"), stop: position(5, first) },
    { platform: platform(1, second, "way"), stop: position(6, second) },
]

test("of two collections with the same platform, only the one on the route is remembered", () => {
    const keys = stopMemberKeys(island(false, true))
    assert.deepEqual(keys, ["way,1+node,6"])

    const again = island(false, false)
    setStopMembers(again, keys)
    assert.deepEqual(again.map(isStopMember), [false, true])
})

test("a remembered key stands for one collection: that pair, or else the first with its platform", () => {
    const stops: StopCollection[] = [{ platform: platform(9, false), stop: null }, ...island(false, false)]

    assert.equal(findCollection(stops, "way,1+node,6"), 2)
    assert.equal(findCollection(stops, "way,1+node,5"), 1)
    assert.equal(findCollection(stops, "node,9"), 0)
    // the stop position has gone to another platform since: found by the platform
    assert.equal(findCollection(stops, "way,1+node,77"), 1)
    // saved before pairs were remembered: the platform's key
    assert.equal(findCollection(stops, "way,1"), 1)
    // a stop position that stood alone and has a platform now
    assert.equal(findCollection(stops, "node,6"), 2)
    assert.equal(findCollection(stops, "node,404"), -1)
})

test("keys from an older draft, one for each stop, still match", () => {
    // a draft saved before both keys were kept: the platform's key only
    const again: StopCollection[] = [
        { platform: platform(1, false), stop: position(2, false) },
        { platform: null, stop: position(4, false) },
    ]
    setStopMembers(again, ["node,1", "node,4"])

    assert.deepEqual(again.map(isStopMember), [true, true])
})

test("the keys taken from one list restore the same members on another", () => {
    const loaded: StopCollection[] = [
        { platform: platform(1, true), stop: null },
        { platform: platform(2, false), stop: null },
        { platform: null, stop: position(3, true) },
    ]
    // downloaded again: everything as on OpenStreetMap, in another order, with one more stop
    const again: StopCollection[] = [
        { platform: null, stop: position(3, false) },
        { platform: platform(9, true), stop: null },
        { platform: platform(2, true), stop: null },
        { platform: platform(1, false), stop: null },
    ]

    setStopMembers(again, stopMemberKeys(loaded))

    assert.deepEqual(stopMemberKeys(again), ["node,3", "node,1"])
})

// --- entry and exit (https://github.com/watmildon/humPTy-osm/issues/26) ---

test("the entry and exit choices are remembered by collection key, and found again like membership", () => {
    const stops: StopCollection[] = [
        { platform: platform(1, true, "way"), stop: position(2, true), entryExit: "entry_only" },
        { platform: platform(3, false), stop: null, entryExit: "exit_only" },
        { platform: platform(4, true), stop: null },
        // a choice the page never makes, so the type does not allow it
        // TODO(ts-migration): cast to EntryExitChoice, not checked
        { platform: null, stop: position(5, true), entryExit: "sometimes" as EntryExitChoice },
    ]
    // also for a stop off the route, and not an unreadable one
    const choices = entryExitChoices(stops)
    assert.deepEqual(choices, { "way,1+node,2": "entry_only", "node,3": "exit_only" })
    const members = stopMemberKeys(stops)

    // downloaded again: the pair's stop position went to another platform
    const again: StopCollection[] = [
        { platform: platform(4, true), stop: null },
        { platform: platform(1, true, "way"), stop: position(7, true) },
        { platform: platform(3, false), stop: null },
    ]
    setEntryExitChoices(again, { ...choices, "node,404": "exit_only", "node,4": "never" }, members)
    assert.deepEqual(
        again.map((c) => c.entryExit),
        [undefined, "entry_only", "exit_only"],
    )
    // nothing remembered, nothing to do
    setEntryExitChoices(again, undefined)
    assert.deepEqual(entryExitChoices([]), {})
})

test("a choice is not handed on to another pairing of a platform, nor over its own choice", () => {
    // platform 1 between two tracks: with stop position 2 on the route, entry
    // only; with stop position 3 off it, exit only. Then 3 is replaced by 4.
    const before: StopCollection[] = [
        { platform: platform(1, true), stop: position(2, true), entryExit: "entry_only" },
        { platform: platform(1, false), stop: position(3, false), entryExit: "exit_only" },
    ]
    const again: StopCollection[] = [
        { platform: platform(1, false), stop: position(2, false) },
        { platform: platform(1, false), stop: position(4, false) },
    ]
    setStopMembers(again, stopMemberKeys(before))
    setEntryExitChoices(again, entryExitChoices(before), stopMemberKeys(before))
    assert.deepEqual(
        again.map((c) => c.entryExit),
        ["entry_only", undefined],
    )

    // the same when the pairing that went was on the route: it hands its
    // choice to the new one, never over the one that is there as it was
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const onRoute: StopCollection[] = [before[0]!, { ...before[1], platform: platform(1, true), stop: position(3, true) }]
    const later: StopCollection[] = [
        { platform: platform(1, false), stop: position(2, false) },
        { platform: platform(1, false), stop: position(4, false) },
    ]
    setStopMembers(later, stopMemberKeys(onRoute))
    setEntryExitChoices(later, entryExitChoices(onRoute), stopMemberKeys(onRoute))
    assert.deepEqual(
        later.map((c) => c.entryExit),
        ["entry_only", "exit_only"],
    )
})

test("a choice follows membership to every collection that inherits it", () => {
    // a lone stop position on the route, exit only, gets two platforms
    const before: StopCollection[] = [{ platform: null, stop: position(5, true), entryExit: "exit_only" }]
    const again: StopCollection[] = [
        { platform: platform(1, false), stop: position(5, false) },
        { platform: platform(2, false), stop: position(5, false) },
    ]
    setStopMembers(again, stopMemberKeys(before))
    setEntryExitChoices(again, entryExitChoices(before), stopMemberKeys(before))
    assert.deepEqual(again.map(isStopMember), [true, true])
    assert.deepEqual(
        again.map((c) => c.entryExit),
        ["exit_only", "exit_only"],
    )
})

test("an entry and exit change is undone on the collections it stands for, and only those", () => {
    const stops: StopCollection[] = [
        { platform: platform(1, true), stop: position(2, true), entryExit: "entry_only" },
        { platform: platform(1, false), stop: position(4, false) },
        { platform: platform(6, true), stop: position(5, true), entryExit: "exit_only" },
        { platform: platform(7, true), stop: position(5, true), entryExit: "exit_only" },
    ]
    // there as it was
    assert.deepEqual(findEntryExitCollections(stops, "node,1+node,2", "entry_only"), [0])
    // a pairing that is gone: not the other pairing with its own choice, nor
    // the new one without the choice the change left
    assert.deepEqual(findEntryExitCollections(stops, "node,1+node,3", "exit_only"), [])
    // a lone stop position that got two platforms: both
    assert.deepEqual(findEntryExitCollections(stops, "node,5", "exit_only"), [2, 3])
    // to give a choice where there was none: those on the route
    assert.deepEqual(findEntryExitCollections(stops, "node,1+node,3", null), [])
})

test("the entry and exit in effect at a stop is read from the route's members", () => {
    const pair = { platform: platform(1, true, "way"), stop: position(2, true) }
    const members = (role: string): RouteMember[] => [
        { type: "node", id: 9, role: "platform" },
        { type: "node", id: 2, role: `stop${role}` },
        { type: "way", id: 1, role: `platform${role}` },
        { type: "way", id: 2, role: "" },
    ]
    assert.equal(entryExitInEffect(pair, members("")), "entry_and_exit")
    assert.equal(entryExitInEffect(pair, members("_entry_only")), "entry_only")
    assert.equal(entryExitInEffect(pair, members("_exit_only")), "exit_only")
    // not in the route, or no route: not known
    assert.equal(entryExitInEffect({ platform: platform(3, true), stop: null }, members("")), null)
    assert.equal(entryExitInEffect(pair, undefined), null)
    // way 2 of the route is not the node 2 of a stop
    assert.equal(entryExitInEffect({ platform: null, stop: position(2, true) }, [{ type: "way", id: 2, role: "" }]), null)
    // members that do not say the same, or another role: none of the three
    assert.equal(
        entryExitInEffect(pair, [
            { type: "node", id: 2, role: "stop" },
            { type: "way", id: 1, role: "platform_entry_only" },
        ]),
        null,
    )
    for (const role of ["platform_on_demand", "stop:1", "platform_entry_only_x", ""])
        assert.equal(entryExitInEffect({ platform: platform(1, true, "way"), stop: null }, [{ type: "way", id: 1, role }]), null, role)
    // a stop listed at both ends of a roundtrip, the same at both
    assert.equal(entryExitInEffect(pair, [...members("_exit_only"), ...members("_exit_only")]), "exit_only")
})
