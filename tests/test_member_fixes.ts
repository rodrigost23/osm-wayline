// Fixes of the relation's members that the route cannot use as they are
// (src/core/history.ts removeMemberEntry and replaceMemberEntry, the session
// that keeps them, and the drafts and calc_route input that carry them).
import assert from "node:assert/strict"
import { test } from "node:test"

import { createHistory, removeMemberEntry, replaceMemberEntry, stopEntry } from "../src/core/history.ts"
import { createSession } from "../src/core/session.ts"
import type { QueryResult } from "../src/core/session.ts"
import type { StopCollection } from "../src/core/stops.ts"
import type { UnmatchedMember } from "../src/engine/stops.ts"
import { latLngOf, platform, result } from "./support/session_data.ts"

const unmatched = (key: string, kind: UnmatchedMember["kind"] = "platform", reason: UnmatchedMember["reason"] = "not_found"): UnmatchedMember => {
    const [type = "node", id = "0"] = key.split("/")
    return { key, type, id: Number(id), role: kind === "platform" ? "platform" : "stop", reason, kind, latLng: latLngOf(9), name: "", description: "" }
}

// The result of the session tests, with node 9 a platform member that nothing loaded stands for.
const withUnmatched = (more: Partial<QueryResult> = {}): QueryResult => result({ unmatchedMembers: [unmatched("node/9")], ...more })

const opened = (data: QueryResult = withUnmatched()) => {
    const session = createSession()
    session.open(5)
    session.load(data)
    return session
}

// The collection of the stops loaded now with the platform with the given id.
const stopWith = (stops: StopCollection[] | null, id: number): StopCollection => {
    const found = (stops ?? []).find((collection) => collection.platform?.id === String(id))
    assert.ok(found, `stop ${id} is loaded`)
    return found
}

const pickedPlatform = (stops: StopCollection[] | null, id: number) => {
    const collection = stopWith(stops, id)
    assert.ok(collection.platform)
    return { collection, element: collection.platform }
}

test("a member taken out is undone and redone", () => {
    const session = opened()
    assert.deepEqual(session.unmatchedMembers.map((member) => member.key), ["node/9"])

    const changes = session.commit(removeMemberEntry("Remove node/9", "node/9", session))
    assert.deepEqual(changes?.memberFixes, [["node/9", { to: null }]])
    assert.deepEqual(changes?.points, [latLngOf(9)], "the change is shown where the member is")
    assert.deepEqual(session.memberFixes, { "node/9": null })
    assert.equal(session.undoLabel, "Remove node/9")

    session.undo()
    assert.deepEqual(session.memberFixes, {})
    session.redo()
    assert.deepEqual(session.memberFixes, { "node/9": null })
})

test("taking out a member that is taken out already changes nothing", () => {
    const session = opened()
    session.commit(removeMemberEntry("Remove node/9", "node/9", session))
    assert.equal(session.commit(removeMemberEntry("Remove node/9", "node/9", session)), null)
    assert.equal(session.undoCount, 1)
})

test("a member replaced puts the picked stop on the route, and undo takes both back", () => {
    const session = opened()
    assert.equal(stopWith(session.stops, 103).platform?.member, false)

    const changes = session.commit(replaceMemberEntry("Replace node/9 with Stop 103", "node/9", session, pickedPlatform(session.stops, 103)))
    assert.deepEqual(changes?.memberFixes, [["node/9", { to: "node/103" }]])
    assert.deepEqual(session.memberFixes, { "node/9": "node/103" })
    assert.equal(stopWith(session.stops, 103).platform?.member, true)

    session.undo()
    assert.deepEqual(session.memberFixes, {})
    assert.equal(stopWith(session.stops, 103).platform?.member, false)

    session.redo()
    assert.deepEqual(session.memberFixes, { "node/9": "node/103" })
    assert.equal(stopWith(session.stops, 103).platform?.member, true)
})

test("a member replaced by a stop on the route already only changes the fix", () => {
    const session = opened()
    const entry = replaceMemberEntry("Replace node/9 with Stop 101", "node/9", session, pickedPlatform(session.stops, 101))
    assert.deepEqual(entry.stops, [])
    session.commit(entry)
    session.undo()
    assert.equal(stopWith(session.stops, 101).platform?.member, true, "undo leaves the stop on the route, as it was")
})

test("a member taken out after it was replaced is replaced again by undo", () => {
    const session = opened()
    session.commit(replaceMemberEntry("Replace node/9 with Stop 103", "node/9", session, pickedPlatform(session.stops, 103)))
    session.commit(removeMemberEntry("Remove node/9", "node/9", session))
    assert.deepEqual(session.memberFixes, { "node/9": null })
    session.undo()
    assert.deepEqual(session.memberFixes, { "node/9": "node/103" })
})

test("the fixes are kept in saved history", () => {
    const session = opened()
    const entry = replaceMemberEntry("Replace node/9 with Stop 103", "node/9", session, pickedPlatform(session.stops, 103))

    const history = createHistory()
    history.push(entry)
    const restored = createHistory()
    restored.load(JSON.parse(JSON.stringify(history.save())))
    assert.equal(restored.undoLabel, "Replace node/9 with Stop 103")

    const unreadable = createHistory()
    unreadable.load({ undo: [{ label: "Remove node/9", memberFixes: [{ key: "node/9", before: null, after: { to: 5 } }] }], redo: [] })
    assert.equal(unreadable.undoLabel, null, "a fix that cannot be read drops the history")
})

test("a draft keeps the fixes, and only when there are any", () => {
    const session = opened()
    session.commit(stopEntry("Remove Stop 102", stopWith(session.stops, 102), false))
    assert.equal(Object.hasOwn(session.toDraft()?.draft ?? {}, "memberFixes"), false)

    session.commit(replaceMemberEntry("Replace node/9 with Stop 103", "node/9", session, pickedPlatform(session.stops, 103)))
    const saved = session.toDraft()
    assert.ok(saved)
    assert.deepEqual(saved.draft.memberFixes, { "node/9": "node/103" })

    const restored = createSession()
    restored.open(5)
    restored.load(withUnmatched({ fetchMerge: true }), JSON.parse(JSON.stringify({ ...saved.draft, history: saved.history })))
    assert.deepEqual(restored.memberFixes, { "node/9": "node/103" })
    assert.equal(stopWith(restored.stops, 103).platform?.member, true)

    restored.undo()
    assert.deepEqual(restored.memberFixes, {})
    assert.equal(stopWith(restored.stops, 103).platform?.member, false)
})

test("fixes that cannot be read in a draft are dropped", () => {
    const restored = createSession()
    restored.open(5)
    restored.load(withUnmatched(), { relationId: 5, ways: {}, stops: [], memberFixes: JSON.parse('{"node/9": 3}') })
    assert.deepEqual(restored.memberFixes, {})
})

test("more map keeps the fixes of the members it still names, and another relation has none", () => {
    const session = opened(withUnmatched({ unmatchedMembers: [unmatched("node/9"), unmatched("node/8", "stop_position", "wrong_role")] }))
    session.commit(removeMemberEntry("Remove node/9", "node/9", session))
    session.commit(removeMemberEntry("Remove node/8", "node/8", session))

    session.load(withUnmatched({ fetchMerge: true, unmatchedMembers: [unmatched("node/8", "stop_position", "wrong_role")] }))
    assert.deepEqual(session.memberFixes, { "node/8": null }, "node 9 is loaded now, and needs no fix")
    assert.deepEqual(session.unmatchedMembers.map((member) => member.key), ["node/8"])

    session.load(withUnmatched())
    assert.deepEqual(session.memberFixes, {}, "a relation loaded as it is on OpenStreetMap has no fixes")

    session.commit(removeMemberEntry("Remove node/9", "node/9", session))
    session.clear()
    assert.deepEqual(session.memberFixes, {})
    assert.deepEqual(session.unmatchedMembers, [])
})

test("the calc_route input carries the fixes only when there are any", () => {
    const session = opened()
    assert.equal(Object.hasOwn(session.calcInput() ?? {}, "memberFixes"), false)

    session.commit(removeMemberEntry("Remove node/9", "node/9", session))
    assert.deepEqual(session.calcInput()?.memberFixes, { "node/9": null })
})

test("a result without unmatched members has none", () => {
    const session = opened(result({ stops: [platform(101, true)] }))
    assert.deepEqual(session.unmatchedMembers, [])
    assert.deepEqual(session.memberFixes, {})
})
