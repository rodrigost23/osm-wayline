// Which stop collections are on the route as it is on OpenStreetMap
// (assignMembers in src/engine/stops.ts).
import assert from "node:assert/strict"
import { test } from "node:test"

import { addUnplacedMembers, assignMembers, findUnmatchedMembers } from "../src/engine/stops.ts"
import type { Collection, Stop } from "../src/engine/stops.ts"

// an element has only what these functions read
// TODO(ts-migration): cast to Stop, not checked
const element = (type: string, id: number) => ({ type, id: String(id), member: null, name: "Hub", latLng: [47.6, -122.4] }) as Stop
const relationWith = (...members: [type: string, ref: number, role: string][]) => ({ members: members.map(([type, ref, role]) => ({ type, ref, role })) })
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const onRoute = (collections: Collection[]) => collections.map((c) => Boolean((c.platform ?? c.stop)!.member))

test("a collection is on the route when the relation has its platform", () => {
    const collections: Collection[] = [
        { platform: element("node", 1), stop: element("node", 2) },
        { platform: element("node", 3), stop: null },
        { platform: element("way", 4), stop: null },
    ]
    const marked = assignMembers(collections, relationWith(["node", 1, "platform"], ["way", 4, "platform"]))

    assert.deepEqual(onRoute(marked), [true, false, true])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(marked[0]!.stop!.member, true, "the stop position that goes with the platform too")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(collections[0]!.platform!.member, null, "the collections given are left as they were")
})

test("a stop position without a platform is on the route when the relation has it", () => {
    const collections: Collection[] = [
        { platform: null, stop: element("node", 5) },
        { platform: null, stop: element("node", 6) },
    ]
    assert.deepEqual(onRoute(assignMembers(collections, relationWith(["node", 6, "stop"]))), [false, true])
})

// A platform between two tracks: a collection with the stop position on each.
const island = () => {
    const platform = element("way", 10)
    return [
        { platform, stop: element("node", 11) },
        { platform, stop: element("node", 12) },
        { platform: element("node", 20), stop: null },
    ]
}

test("of two collections with the same platform, the one whose stop position the relation has too is on the route", () => {
    const marked = assignMembers(island(), relationWith(["node", 12, "stop"], ["way", 10, "platform"], ["node", 20, "platform"]))

    assert.deepEqual(onRoute(marked), [false, true, true])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(marked[1]!.stop!.member, true)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(marked[0]!.stop!.member, null)
})

test("the order of the members does not matter for that", () => {
    const marked = assignMembers(island(), relationWith(["way", 10, "platform"], ["node", 11, "stop"]))
    assert.deepEqual(onRoute(marked), [true, false, false])
})

test("when the relation has the platform alone, there is no telling which collection is meant", () => {
    assert.deepEqual(onRoute(assignMembers(island(), relationWith(["way", 10, "platform"]))), [false, false, false])
})

test("nor when it has the stop positions of both", () => {
    assert.deepEqual(onRoute(assignMembers(island(), relationWith(["way", 10, "platform"], ["node", 11, "stop"], ["node", 12, "stop"]))), [false, false, false])
})

test("two platforms with the same two stop positions: each goes with the stop position the relation has", () => {
    // every combination is a collection, as at a hub with two platforms and two tracks
    const [platformA, platformB] = [element("way", 10), element("way", 30)]
    const [east, west] = [element("node", 11), element("node", 12)]
    const collections = [platformA, platformB].flatMap((platform) => [east, west].map((stop) => ({ platform, stop })))

    const marked = assignMembers(collections, relationWith(["node", 12, "stop"], ["way", 10, "platform"]))

    assert.deepEqual(onRoute(marked), [false, true, false, false])
})

// ---------- what assignMembers cannot place (https://github.com/watmildon/humPTy-osm/issues/19) ----------

const elementWith = (type: string, id: number, publicTransport: string): Stop => ({ ...element(type, id), public_transport: publicTransport })
const describe = (collections: Collection[]) =>
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    collections.map((c) => `${c.platform ? `${c.platform.type}/${c.platform.id}` : "-"}+${c.stop ? `${c.stop.type}/${c.stop.id}` : "-"}${(c.platform ?? c.stop)!.member ? " on" : ""}`)

test("a platform between two tracks, listed without a stop position, gets a collection of its own on the route", () => {
    const platform = elementWith("way", 10, "platform")
    const collections: Collection[] = [
        { platform, stop: elementWith("node", 11, "stop_position") },
        { platform, stop: elementWith("node", 12, "stop_position") },
    ]
    const relation = relationWith(["way", 10, "platform"])
    const placed = addUnplacedMembers(assignMembers(collections, relation), relation)

    assert.deepEqual(describe(placed), ["way/10+node/11", "way/10+node/12", "way/10+- on"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(placed[2]!.platform!.member, true)
    assert.equal(platform.member, null, "the collections given are left as they were")
})

test("a stop position shared by two platforms, listed without either, gets a collection of its own on the route", () => {
    const position = elementWith("node", 500, "stop_position")
    const collections: Collection[] = [
        { platform: elementWith("node", 601, "platform"), stop: position },
        { platform: elementWith("node", 602, "platform"), stop: position },
    ]
    const relation = relationWith(["node", 500, "stop"])
    assert.deepEqual(describe(addUnplacedMembers(assignMembers(collections, relation), relation)), ["node/601+node/500", "node/602+node/500", "-+node/500 on"])
})

test("a stop position listed without the platform it is paired with is kept, without the platform", () => {
    const collections = [{ platform: elementWith("node", 1, "platform"), stop: elementWith("node", 2, "stop_position") }]
    const relation = relationWith(["node", 2, "stop"])
    assert.deepEqual(describe(addUnplacedMembers(assignMembers(collections, relation), relation)), ["node/1+node/2", "-+node/2 on"])
})

test("each element the relation lists and no collection on the route holds gets one collection, once", () => {
    const marked = addUnplacedMembers(
        assignMembers(
            island().map((c) => ({ platform: c.platform && { ...c.platform, public_transport: "platform" }, stop: c.stop && { ...c.stop, public_transport: "stop_position" } })),
            relationWith(["way", 10, "platform"], ["node", 11, "stop"], ["node", 12, "stop"], ["node", 20, "platform"]),
        ),
        relationWith(["way", 10, "platform"], ["node", 11, "stop"], ["node", 12, "stop"], ["node", 20, "platform"]),
    )
    assert.deepEqual(describe(marked), ["way/10+node/11", "way/10+node/12", "node/20+- on", "way/10+- on", "-+node/11 on", "-+node/12 on"])
})

test("nothing is added when every listed element is on the route already", () => {
    const relation = relationWith(["node", 12, "stop"], ["way", 10, "platform"], ["node", 20, "platform"])
    const marked = assignMembers(island(), relation)
    assert.deepEqual(addUnplacedMembers(marked, relation), marked)
})

// ---------- a role that names the other kind ----------

// a stop position, as the stop grouping gives one
// TODO(ts-migration): cast to Stop, not checked
const stopPosition = (id: number) => ({ ...element("node", id), public_transport: "stop_position", tags: { public_transport: "stop_position" } }) as Stop

test("a stop position listed as a platform is not put on the route, and is reported", () => {
    const collections: Collection[] = [{ platform: null, stop: stopPosition(5) }]
    const relation = relationWith(["node", 5, "platform"])
    assert.deepEqual(onRoute(addUnplacedMembers(assignMembers(collections, relation), relation)), [false])
    assert.deepEqual(
        findUnmatchedMembers(collections, relation).map((m) => [m.key, m.reason, m.kind, m.description]),
        [["node/5", "wrong_role", "platform", "stop position"]],
    )
})

test("a member listed with both roles is put on the route by the right one, and not reported", () => {
    const collections: Collection[] = [{ platform: null, stop: stopPosition(5) }]
    const relation = relationWith(["node", 5, "platform"], ["node", 5, "stop"])
    assert.deepEqual(onRoute(assignMembers(collections, relation)), [true])
    assert.deepEqual(findUnmatchedMembers(collections, relation), [])
})

test("a stop member that no collection holds is reported as not found, once", () => {
    const relation = relationWith(["node", 9, "stop"], ["way", 3, ""], ["node", 9, "stop"])
    assert.deepEqual(
        findUnmatchedMembers([], relation).map((m) => [m.key, m.reason, m.kind]),
        [["node/9", "not_found", "stop_position"]],
    )
})
