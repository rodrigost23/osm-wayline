// The relation's own stops and platforms, and its members that the editor
// does not load (https://github.com/watmildon/humPTy-osm/issues/19): its stops
// are shown whatever their name, kind or place, and what is not loaded is
// kept as it is, where it is.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createEngine } from "../src/engine/engine.ts"
import type { MethodModel, MethodResult } from "../src/engine/engine.ts"
import type { LatLng } from "../src/engine/geo.ts"
import type { Transport } from "../src/engine/net.ts"
import type { RelationMember } from "../src/engine/relationBuilder.ts"
import type { Collection } from "../src/engine/stops.ts"
import type { Tags } from "../src/engine/tags.ts"
import { memberStopKind } from "../src/engine/memberStops.ts"
import { buildMembers, keepHiddenMembers } from "../src/engine/relationBuilder.ts"
import { buildStopCollections, stopFromData } from "../src/engine/stops.ts"
import { parseXml } from "../src/engine/xml.ts"
import { calcInput } from "./support/calcInput.ts"
import { PLATFORM, ROAD, ROUTE_TAGS, SOURCES, at, codes, makeWorld, memberList } from "./support/world.ts"
import type { SourceSettings, WorldMap } from "./support/world.ts"

type Member = WorldMap["relations"][string]["members"][number]
type Query = MethodResult<"query">

// A street running east along nodes 1-6, with a side street north from node
// 5, and two footpaths that are members of the relation but no roads.
//
//               20 - 21        22 - 23
//                                  9
//                                  |
//   1 - 2 - 3 - 4 - 5 - 6
const NODES: Record<string, LatLng> = {
    1: at(0),
    2: at(1),
    3: at(2),
    4: at(3),
    5: at(4),
    6: at(5),
    9: at(4, 1),
    20: at(1, 0.6),
    21: at(2, 0.6),
    22: at(3, 0.6),
    23: at(4, 0.6),
    101: at(1, -0.1),
    201: at(2, -0.1), // a platform without a name
    301: at(3, 0.3), // a member that is no stop
    102: at(4, -0.1),
    103: at(5, -0.1),
    401: at(40, -0.1), // far beyond the downloaded area
}
const NODE_TAGS: Record<string, Tags> = { 101: PLATFORM("First"), 201: { highway: "bus_stop" }, 102: PLATFORM("Second"), 103: PLATFORM("Third"), 401: PLATFORM("Far") }
const FOOTWAY: Tags = { highway: "footway" }

const MEMBERS: Member[] = [
    ["node", 101, "platform_entry_only"],
    ["node", 201, "platform"],
    ["node", 301, ""],
    ["node", 102, "platform"],
    ["node", 103, "platform_exit_only"],
    ["way", 10, ""],
    ["way", 20, ""],
    ["way", 11, ""],
    ["way", 12, ""],
]

const street = ({ members = MEMBERS, ways = {} }: { members?: Member[]; ways?: WorldMap["ways"] } = {}): WorldMap => ({
    nodes: NODES,
    nodeTags: NODE_TAGS,
    ways: {
        10: { nodes: [1, 2, 3], tags: ROAD },
        11: { nodes: [3, 4], tags: ROAD },
        12: { nodes: [4, 5, 6], tags: ROAD },
        20: { nodes: [20, 21], tags: FOOTWAY },
        21: { nodes: [22, 23], tags: FOOTWAY },
        ...ways,
    },
    relations: { 1: { tags: ROUTE_TAGS, members } },
})

const load = async (definition: WorldMap, settings: SourceSettings = {}, transport: Transport | null = null) => {
    const world = makeWorld(definition)
    const engine = createEngine({ transport: transport ?? world.transport })
    await engine.call("configure", { overpassUrls: ["https://overpass.example/api/interpreter"], ...settings })
    const query = await engine.call("query", { relationId: 1 })
    return { world, engine, query }
}

const keyOf = (element: { type: string; id: string | number }) => `${element.type}/${element.id}`
const collectionWith = (query: Query, key: string) => query.busStops.find((c) => [c.platform, c.stop].some((e) => e && keyOf(e) === key))

// the query result with the stops of the given keys taken off the route
const without = (query: Query, ...keys: string[]) => ({
    ...query,
    busStops: query.busStops.map((c) => {
        if (![c.platform, c.stop].some((e) => e && keys.includes(keyOf(e)))) return c
        return { platform: c.platform && { ...c.platform, member: false }, stop: c.stop && { ...c.stop, member: false } }
    }),
})

const changedMembers = (osc: string) => {
    const relation = [parseXml(osc).osmChange.modify.relation].flat().find((r) => r["@id"] === "1")
    return [relation.member].flat().map((m) => `${m["@type"]}/${m["@ref"]}:${m["@role"]}`)
}

for (const [source, settings] of SOURCES) {
    test(`${source}: an unnamed platform of the relation is shown, and a member that is no stop is kept through an edit and the change`, async () => {
        const { engine, query } = await load(street(), settings)

        // shown, on the route, though it has no name and no public_transport tag
        const unnamed = collectionWith(query, "node/201")
        assert.ok(unnamed, "the unnamed platform is shown")
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.equal(unnamed.platform!.member, true)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.equal(unnamed.platform!.name, "")
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.equal(unnamed.platform!.public_transport, "platform")
        assert.equal(collectionWith(query, "node/301"), undefined, "a member that is no stop is not shown")

        // the user takes stop 102 off the route
        const route = await engine.call("calc_route", calcInput(1, without(query, "node/102")))

        assert.deepEqual(memberList(route), [
            "node/101:platform_entry_only",
            "node/201:platform",
            "node/301:",
            "node/103:platform_exit_only",
            "way/10:",
            "way/20:",
            "way/11:",
            "way/12:",
        ])
        const warning = route.warnings.find((w) => w.code === "members_not_loaded")
        assert.deepEqual(warning, {
            severity: 0,
            code: "members_not_loaded",
            message: "Some members cannot be shown here and are kept where they are in the member list",
            extra: ["node/301", "way/20"],
            members: [
                { type: "node", id: 301, role: "" },
                { type: "way", id: 20, role: "" },
            ],
        })
        assert.ok(route.warnings.every((w) => w.severity === 0), "nothing that keeps the route from being finished")

        // TODO(ts-migration): the code sends tags, which the download_osm_change model does not declare
        const osc = await engine.call("download_osm_change", { relationId: 1, route, tags: query.tags } as MethodModel<"download_osm_change">)
        assert.deepEqual(changedMembers(osc), [
            "node/101:platform_entry_only",
            "node/201:platform",
            "node/301:",
            "node/103:platform_exit_only",
            "way/10:",
            "way/20:",
            "way/11:",
            "way/12:",
        ])
    })
}

test("an unedited relation with members that are not loaded is unchanged", async () => {
    const { engine, query } = await load(street())
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(
        memberList(route),
        MEMBERS.map(([type, ref, role]) => `${type}/${ref}:${role}`),
    )
    assert.deepEqual(codes(route), ["unchanged", "members_not_loaded"])
})

test("a shown stop of the relation that is taken off the route is removed; what is not loaded stays", async () => {
    const { engine, query } = await load(street())
    // the unnamed platform is a stop like any other
    const route = await engine.call("calc_route", calcInput(1, without(query, "node/201")))

    // 301 came after 201, which is gone: it goes after the member before that
    assert.deepEqual(memberList(route).slice(0, 4), ["node/101:platform_entry_only", "node/301:", "node/102:platform", "node/103:platform_exit_only"])
})

test("members that are not loaded are kept beside a way that the change splits", async () => {
    const members: Member[] = [...MEMBERS, ["way", 21, ""]]
    // a side street cuts way 12 in two at node 5
    const { engine, query } = await load(street({ members, ways: { 15: { nodes: [5, 9], tags: ROAD } } }))
    assert.deepEqual(Object.keys(query.ways).filter((id) => id.startsWith("12")), ["12_1_2", "12_2_2"])

    // the route ends at node 5, part-way along way 12; stop 103 is beyond
    const input = calcInput(1, without(query, "node/103"), { deselect: new Set(["12_2_2"]), stopWay: "12_1_2" })
    const route = await engine.call("calc_route", input)

    assert.deepEqual(memberList(route), [
        "node/101:platform_entry_only",
        "node/201:platform",
        "node/301:",
        "node/102:platform_exit_only",
        "way/10:",
        "way/20:",
        "way/11:",
        "way/12_1_2:",
        "way/21:",
    ])

    // TODO(ts-migration): the code sends tags, which the download_osm_change model does not declare
    const osc = await engine.call("download_osm_change", { relationId: 1, route, tags: query.tags } as MethodModel<"download_osm_change">)
    assert.deepEqual(changedMembers(osc), [
        "node/101:platform_entry_only",
        "node/201:platform",
        "node/301:",
        "node/102:platform_exit_only",
        "way/10:",
        "way/20:",
        "way/11:",
        "way/12:",
        "way/21:",
    ])
    // way 12 is split; the footpaths are not touched
    const change = parseXml(osc).osmChange
    assert.deepEqual([change.modify.way].flat().map((w) => w["@id"]), ["12"])
    assert.deepEqual([change.create.way].flat().map((w) => w["@id"]), ["-1"])
})

test("a stop of the relation outside the downloaded area is shown, is said to be far away, and can be taken off", async () => {
    const members: Member[] = [...MEMBERS.slice(0, 5), ["node", 401, "platform"], ...MEMBERS.slice(5)]
    const { engine, query } = await load(street({ members }))

    const far = collectionWith(query, "node/401")
    assert.ok(far, "shown")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(far.platform!.member, true)

    // it is placed by the nearest point of the route, here its end, and only
    // said to be far away (low): it does not keep the route from being finished
    const route = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(route.warnings.find((w) => w.code === "stops_far_away")?.extra, ["node/401"])
    assert.ok(memberList(route).includes("node/401:platform_exit_only"))

    const fixed = await engine.call("calc_route", calcInput(1, without(query, "node/401")))
    assert.ok(!memberList(fixed).some((m) => m.startsWith("node/401:")))
    assert.ok(!codes(fixed).includes("stops_far_away"))
})

test("a failed read of the relation's stops fails the load", async () => {
    const world = makeWorld(street())
    const failing = async (method: string, url: string, body: string | null, headers: Record<string, string>) => {
        if (url.includes("/0.6/nodes.json")) return { status: 503, text: "busy" }
        // TODO(ts-migration): cast to (...args: unknown[]) =, not checked
        return (world.transport as (...args: unknown[]) => ReturnType<Transport>)(method, url, body, headers)
    }
    const engine = createEngine({ transport: failing })
    const answer = await engine.dispatch("query", { relationId: 1 })
    assert.equal(answer.ok, false)
    assert.equal(answer.error.status, 503)
})

test("the relation's stops are read in one request, and its ways that are no roads in another", async () => {
    const { world } = await load(street())
    const reads = world.requests.filter((r) => r.url.includes("api.openstreetmap.org")).map((r) => new URL(r.url).pathname.replace(/^\/api/, ""))
    assert.deepEqual(reads, ["/0.6/relations.json", "/0.6/ways.json", "/0.6/nodes.json"])
    const ways = world.requests.find((r) => r.url.includes("/0.6/ways.json"))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(new URL(ways!.url).searchParams.get("ways"), "20")
})

test("a stop position shared by two platforms, listed without either, gets a collection of its own", async () => {
    const definition = street({
        members: [
            ["node", 101, "platform_entry_only"],
            ["node", 3, "stop"],
            ["node", 103, "platform_exit_only"],
            ["way", 10, ""],
            ["way", 11, ""],
            ["way", 12, ""],
        ],
    })
    // two bays on either side of the street, served from the stop position at node 3
    definition.nodes = { ...NODES, 601: at(2, -0.1), 602: at(2, 0.1) }
    definition.nodeTags = { ...NODE_TAGS, 3: { public_transport: "stop_position", name: "Hub" }, 601: PLATFORM("Hub"), 602: PLATFORM("Hub") }
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    delete definition.nodeTags![201]
    const { engine, query } = await load(definition)

    const withStop = query.busStops.filter((c) => c.stop && keyOf(c.stop) === "node/3")
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        withStop.map((c) => [c.platform ? keyOf(c.platform) : null, Boolean((c.platform ?? c.stop)!.member)]),
        [
            ["node/601", false],
            ["node/602", false],
            [null, true],
        ],
    )

    // the relation keeps its stop position, and gains no platform
    const route = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(memberList(route), ["node/101:platform_entry_only", "node/3:stop", "node/103:platform_exit_only", "way/10:", "way/11:", "way/12:"])
    assert.ok(codes(route).includes("unchanged"))
})

test("the relation's first stop is its first stop that is not hidden", async () => {
    // a platform mapped as a relation that cannot be shown (it has no nodes) comes first
    const definition = street({
        members: [
            ["relation", 77, "platform"],
            ["node", 101, "platform_entry_only"],
            ["node", 102, "platform"],
            ["node", 103, "platform_exit_only"],
            ["way", 10, ""],
            ["way", 11, ""],
            ["way", 12, ""],
        ],
    })
    definition.relations[77] = { tags: { type: "multipolygon", public_transport: "platform" }, members: [] }
    definition.nodes = { ...NODES, 100: at(0.5, -0.1) }
    definition.nodeTags = { ...NODE_TAGS, 100: PLATFORM("Zeroth") }
    const { engine, query } = await load(definition)
    assert.equal(collectionWith(query, "relation/77"), undefined)

    // the user adds a stop before 101, which then loses the entry only that
    // was the automatic one for the first stop
    const added = { ...query, busStops: query.busStops.map((c) => (c.platform?.id === "100" ? { platform: { ...c.platform, member: true }, stop: null } : c)) }
    const route = await engine.call("calc_route", calcInput(1, added))
    assert.deepEqual(memberList(route).slice(0, 5), [
        "relation/77:platform",
        "node/100:platform_entry_only",
        "node/101:platform",
        "node/102:platform",
        "node/103:platform_exit_only",
    ])
})

// ---------- the kind of a member, and grouping ----------

test("a member is a platform or a stop position by its tags, and when they do not say, by its role", () => {
    assert.equal(memberStopKind({ public_transport: "stop_position" }, "platform"), "stop_position")
    assert.equal(memberStopKind({ highway: "bus_stop" }, ""), "platform")
    assert.equal(memberStopKind({ highway: "platform" }, ""), "platform")
    assert.equal(memberStopKind({ railway: "platform" }, ""), "platform")
    assert.equal(memberStopKind({ railway: "tram_stop" }, ""), "stop_position")
    assert.equal(memberStopKind({}, "platform_exit_only"), "platform")
    assert.equal(memberStopKind({}, "stop_entry_only"), "stop_position")
    assert.equal(memberStopKind({ public_transport: "station" }, "stop"), "stop_position")
    assert.equal(memberStopKind({ amenity: "bench" }, ""), null)
    assert.equal(memberStopKind({}, "stopover"), null)
})

test("an unnamed stop position of the relation is not discarded next to named stops", () => {
    const stop = (id: number, name: string, publicTransport: string, east: number) => stopFromData({ type: "node", id, lat: at(east)[0], lon: at(east)[1], tags: { public_transport: publicTransport, ...(name && { name }) } })
    const stops = [stop(1, "Main", "platform", 0), stop(2, "", "stop_position", 0.1), stop(3, "", "stop_position", 0.2)]

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const ids = (collections: Collection[]) => collections.flatMap((c) => [c.platform, c.stop]).filter(Boolean).map((s) => s!.id).sort()
    assert.deepEqual(ids(buildStopCollections(stops)), ["1"])
    assert.deepEqual(ids(buildStopCollections(stops, new Set(["node/3"]))), ["1", "3"])
})

// ---------- where hidden members go ----------

const relation = (...list: string[]): RelationMember[] => list.map((text) => {
    const [key, role = ""] = text.split(":")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const [type, id] = key!.split("/")
    // TODO(ts-migration): cast to RelationMember, not checked
    return { type, id, role } as RelationMember
})
const listed = (...list: string[]) => relation(...list)
const show = (members: RelationMember[]) => members.map((m) => `${m.type}/${m.id}${m.role ? `:${m.role}` : ""}`)

test("a hidden stop among the stops goes after the member before it", () => {
    const members = relation("node/1:stop_entry_only", "node/2:platform_entry_only", "node/9", "node/3:platform", "node/4:platform_exit_only", "way/10", "way/11")
    const hidden = (m: RelationMember) => m.id === "9"
    // the user adds platform 5 after 4
    const built = listed("node/1:stop_entry_only", "node/2:platform_entry_only", "node/3:platform", "node/4:platform", "node/5:platform_exit_only", "way/10", "way/11")

    assert.deepEqual(show(keepHiddenMembers(built, members, hidden)), [
        "node/1:stop_entry_only",
        "node/2:platform_entry_only",
        "node/9",
        "node/3:platform",
        "node/4:platform",
        "node/5:platform_exit_only",
        "way/10",
        "way/11",
    ])
})

test("a hidden way in the middle of the ways keeps its place", () => {
    const members = relation("node/1:platform", "node/2:platform", "way/10", "way/20", "way/11", "way/12")
    const hidden = (m: RelationMember) => m.id === "20"
    // the user takes way 12 off
    assert.deepEqual(show(keepHiddenMembers(listed("node/1:platform", "node/2:platform", "way/10", "way/11"), members, hidden)), [
        "node/1:platform",
        "node/2:platform",
        "way/10",
        "way/20",
        "way/11",
    ])
})

test("a hidden member with nothing before it goes first; one whose member before was removed goes after the one before that", () => {
    const members = relation("relation/77", "node/1:platform", "node/2:platform", "relation/88:platform", "node/3:platform", "way/10", "way/11")
    const hidden = (m: RelationMember) => m.type === "relation"
    // the user takes platform 2 off
    assert.deepEqual(show(keepHiddenMembers(listed("node/1:platform", "node/3:platform", "way/10", "way/11"), members, hidden)), [
        "relation/77",
        "node/1:platform",
        "relation/88:platform",
        "node/3:platform",
        "way/10",
        "way/11",
    ])
})

test("a member listed twice stands for its occurrence; several hidden in a row keep their order", () => {
    // a roundtrip that lists platform 1 at both ends: what follows the first
    // 1 goes after the first 1 in the list, not after the last
    const members = relation("node/1:platform", "node/8", "node/9", "node/2:platform", "node/3:platform", "node/1:platform", "way/10")
    const hidden = (m: RelationMember) => m.id === "8" || m.id === "9"
    const built = listed("node/1:platform", "node/2:platform", "node/3:platform", "node/1:platform", "way/10")
    assert.deepEqual(show(keepHiddenMembers(built, members, hidden)), ["node/1:platform", "node/8", "node/9", "node/2:platform", "node/3:platform", "node/1:platform", "way/10"])

    // occurrences are counted: with 1 listed once now, that is its first
    const once = listed("node/2:platform", "node/3:platform", "node/1:platform", "way/10")
    assert.deepEqual(show(keepHiddenMembers(once, members, hidden)), ["node/2:platform", "node/3:platform", "node/1:platform", "node/8", "node/9", "way/10"])
})

test("pieces of a way stand for the way, and pieces in a row for one occurrence of it", () => {
    const members = relation("way/10", "way/12", "way/20", "way/11")
    const hidden = (m: RelationMember) => m.id === "20"
    // way 12 is driven in two pieces, then way 11
    const built = listed("way/10", "way/12_1_3", "way/12_2_3", "way/11")
    assert.deepEqual(show(keepHiddenMembers(built, members, hidden)), ["way/10", "way/12_1_3", "way/12_2_3", "way/20", "way/11"])
})

test("a hidden member between the way out and the way back along one way stays between them", () => {
    // out along way 20 to a turning circle and back; the relation lists 50 between
    const members = relation("way/10", "way/20", "way/50", "way/20", "way/10")
    const hidden = (m: RelationMember) => m.id === "50"
    // the same piece twice in a row is the route turning round: two occurrences
    assert.deepEqual(show(keepHiddenMembers(listed("way/10", "way/20_1_2", "way/20_1_2", "way/10"), members, hidden)), ["way/10", "way/20_1_2", "way/50", "way/20_1_2", "way/10"])
    assert.deepEqual(show(keepHiddenMembers(listed("way/10", "way/20", "way/20", "way/10"), members, hidden)), ["way/10", "way/20", "way/50", "way/20", "way/10"])
})

test("with nothing hidden the list is the one built", () => {
    const built = listed("node/1:platform", "way/10")
    assert.equal(keepHiddenMembers(built, relation("node/1:platform", "way/10"), () => false), built)
})

// ---------- unnamed stop positions, doubles and look-alike ids ----------

const POSITION = { public_transport: "stop_position" }

test("an unnamed stop position of the relation pairs with its named platform: an unedited relation is unchanged", async () => {
    const members: Member[] = [
        ["node", 2, "stop_entry_only"],
        ["node", 101, "platform_entry_only"],
        ["node", 5, "stop"],
        ["node", 102, "platform"],
        ["node", 6, "stop_exit_only"],
        ["node", 103, "platform_exit_only"],
        ["way", 10, ""],
        ["way", 11, ""],
        ["way", 12, ""],
    ]
    const definition = street({ members })
    definition.nodeTags = { 101: PLATFORM("First"), 102: PLATFORM("Second"), 103: PLATFORM("Third"), 2: POSITION, 5: POSITION, 6: POSITION }
    const { engine, query } = await load(definition)

    assert.deepEqual(
        query.busStops.map((c) => `${c.stop ? keyOf(c.stop) : "-"}+${c.platform ? keyOf(c.platform) : "-"}`).sort(),
        ["node/2+node/101", "node/5+node/102", "node/6+node/103"],
    )
    const route = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(memberList(route), members.map(([type, ref, role]) => `${type}/${ref}:${role}`))
    assert.deepEqual(codes(route), ["unchanged"])
})

test("a roundtrip that lists its first stop, an unnamed stop position and its platform, at both ends is unchanged", async () => {
    // a loop: east along 1-2-3, north along 3-33-31, west along 31-34-30, south back to 1
    const members: Member[] = [
        ["node", 2, "stop"],
        ["node", 101, "platform"],
        ["node", 33, "stop"],
        ["node", 102, "platform"],
        ["node", 34, "stop"],
        ["node", 103, "platform"],
        ["node", 2, "stop"],
        ["node", 101, "platform"],
        ["way", 10, ""],
        ["way", 30, ""],
        ["way", 31, ""],
        ["way", 32, ""],
    ]
    const definition = {
        nodes: { 1: at(0), 2: at(1), 3: at(2), 33: at(2, 0.5), 31: at(2, 1), 34: at(1, 1), 30: at(0, 1), 101: at(1, -0.1), 102: at(2.1, 0.5), 103: at(1, 1.1) },
        nodeTags: { 2: POSITION, 33: POSITION, 34: POSITION, 101: PLATFORM("First"), 102: PLATFORM("Second"), 103: PLATFORM("Third") },
        ways: {
            10: { nodes: [1, 2, 3], tags: ROAD },
            30: { nodes: [3, 33, 31], tags: ROAD },
            31: { nodes: [31, 34, 30], tags: ROAD },
            32: { nodes: [30, 1], tags: ROAD },
        },
        relations: { 1: { tags: { ...ROUTE_TAGS, roundtrip: "yes" }, members } },
    }
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(memberList(route), members.map(([type, ref, role]) => `${type}/${ref}:${role}`))
    assert.ok(codes(route).includes("unchanged"), JSON.stringify(codes(route)))
})

test("unnamed stop positions of the relation pair with the relation's named platforms beside them, one each", () => {
    const stop = (id: number, name: string, tags: Tags, latLng: LatLng) => stopFromData({ type: "node", id, lat: latLng[0], lon: latLng[1], tags: { ...tags, ...(name && { name }) } })
    // two platforms of one name across a street, a stop position beside each
    const stops = [
        stop(1, "Main", { highway: "bus_stop", public_transport: "platform" }, at(2, -0.1)),
        stop(2, "Main", { highway: "bus_stop", public_transport: "platform" }, at(2, 0.1)),
        stop(3, "", POSITION, at(2, -0.02)),
        stop(4, "", POSITION, at(2, 0.02)),
    ]
    const pairs = (collections: Collection[]) => collections.map((c) => `${c.platform?.id ?? "-"}+${c.stop?.id ?? "-"}`).sort()

    const all = new Set(["node/1", "node/2", "node/3", "node/4"])
    assert.deepEqual(pairs(buildStopCollections(stops, all)), ["1+3", "2+4"])
    // not the relation's: discarded, as before
    assert.deepEqual(pairs(buildStopCollections(stops)), ["1+-", "2+-"])
    // platforms that are not the relation's are no match
    assert.deepEqual(pairs(buildStopCollections(stops, new Set(["node/3", "node/4"]))), ["-+3", "-+4", "1+-", "2+-"])
    // nor is a group that has a stop position already
    const withNamedPosition = [...stops, stop(5, "Main", POSITION, at(2.05))]
    assert.ok(pairs(buildStopCollections(withNamedPosition, new Set([...all, "node/5"]))).includes("-+3"))
})

test("a stop position on the route alone and in a pair the user picks is listed once", async () => {
    // the relation lists stop position 5, not the platform 102 it is paired with
    const members: Member[] = [["node", 101, "platform_entry_only"], ["node", 5, "stop"], ["node", 103, "platform_exit_only"], ...MEMBERS.slice(5)]
    const definition = street({ members })
    definition.nodeTags = { ...NODE_TAGS, 5: { public_transport: "stop_position", name: "Second" } }
    const { engine, query } = await load(definition)
    const pair = query.busStops.find((c) => c.platform && c.stop && keyOf(c.platform) === "node/102")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(keyOf(pair!.stop!), "node/5")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(!pair!.platform!.member)

    // the user puts the pair on the route
    const picked = {
        ...query,
        busStops: query.busStops.map((c) => (c === pair ? { platform: { ...c.platform, member: true }, stop: { ...c.stop, member: true } } : c)),
    }
    // TODO(ts-migration): cast to Query, not checked
    const route = await engine.call("calc_route", calcInput(1, picked as Query))
    assert.deepEqual(memberList(route).slice(0, 4), ["node/101:platform_entry_only", "node/5:stop", "node/102:platform", "node/103:platform_exit_only"])
    assert.ok(!codes(route).includes("stops_not_reached"))
})

test("a platform on the route alone and in a pair the user picks is listed once, with that stop position", async () => {
    const { engine, query } = await load(street())
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const platform = collectionWith(query, "node/102")!.platform
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const position = (id: number, member: boolean) => ({ ...stopFromData({ type: "node", id, lat: NODES[id]![0], lon: NODES[id]![1], tags: { public_transport: "stop_position", name: "Second" } }), member })
    // a platform between two tracks: a pair with each stop position, and one of its own
    const island = (pickedPair: boolean) => ({
        ...query,
        busStops: [
            ...query.busStops.filter((c) => c.platform && keyOf(c.platform) !== "node/102"),
            { platform: { ...platform, member: pickedPair }, stop: position(5, pickedPair) },
            { platform: { ...platform, member: false }, stop: position(4, false) },
            { platform: { ...platform, member: true }, stop: null },
        ],
    })

    // TODO(ts-migration): cast to Query, not checked
    const route = await engine.call("calc_route", calcInput(1, island(true) as Query))
    assert.deepEqual(memberList(route).slice(2, 5), ["node/301:", "node/5:stop", "node/102:platform"])
    assert.ok(!codes(route).includes("stops_not_reached"))

    // the pair taken off again: the platform alone
    // TODO(ts-migration): cast to Query, not checked
    const alone = await engine.call("calc_route", calcInput(1, island(false) as Query))
    assert.deepEqual(memberList(alone).slice(2, 4), ["node/301:", "node/102:platform"])
    assert.ok(!memberList(alone).includes("node/5:stop"))
})

test("a road that the relation lists with a platform role stays a way member, once", async () => {
    const members: Member[] = [
        ["node", 101, "platform_entry_only"],
        ["node", 102, "platform"],
        ["node", 103, "platform_exit_only"],
        ["way", 10, ""],
        ["way", 11, "platform"],
        ["way", 12, ""],
    ]
    const definition = street({ members })
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    delete definition.nodeTags![201]
    const { engine, query } = await load(definition)
    assert.equal(collectionWith(query, "way/11"), undefined)

    const route = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(memberList(route), members.map(([type, ref, role]) => `${type}/${ref}:${role}`))
    assert.ok(codes(route).includes("unchanged"))
})

test("a node and a way with the same number are two stops", async () => {
    const members: Member[] = [
        ["node", 101, "platform_entry_only"],
        ["node", 7, "platform"],
        ["way", 7, "platform"],
        ["node", 103, "platform_exit_only"],
        ["way", 10, ""],
        ["way", 11, ""],
        ["way", 12, ""],
    ]
    const definition = street({ members, ways: { 7: { nodes: [70, 71], tags: { highway: "platform", public_transport: "platform", name: "Far Side" } } } })
    definition.nodes = { ...NODES, 7: at(1.5, -0.1), 70: at(3.4, -0.1), 71: at(3.6, -0.1) }
    definition.nodeTags = { ...NODE_TAGS, 7: PLATFORM("Seven") }
    const { engine, query } = await load(definition)
    assert.ok(collectionWith(query, "node/7") && collectionWith(query, "way/7"))

    const route = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(memberList(route).slice(0, 4), ["node/101:platform_entry_only", "node/7:platform", "way/7:platform", "node/103:platform_exit_only"])
    assert.ok(!codes(route).includes("stops_not_reached"))
})

test("a platform of the relation beside a bus stop of the same name is loaded and kept where it is", async () => {
    // a bus stop node and a platform area of the same name: both are the relation's, so both are stops
    const members: Member[] = [["node", 101, "platform_entry_only"], ["node", 102, "platform"], ["way", 8, "platform"], ["node", 103, "platform_exit_only"], ...MEMBERS.slice(5)]
    const definition = street({ members, ways: { 8: { nodes: [80, 81], tags: { highway: "platform", public_transport: "platform", name: "Second" } } } })
    definition.nodes = { ...NODES, 80: at(3.95, -0.12), 81: at(4.05, -0.12) }
    const { engine, query } = await load(definition)
    assert.notEqual(collectionWith(query, "way/8"), undefined)

    const route = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(memberList(route).slice(0, 4), ["node/101:platform_entry_only", "node/102:platform", "way/8:platform", "node/103:platform_exit_only"])
    // the footway is still not loaded
    assert.deepEqual(route.warnings.find((w) => w.code === "members_not_loaded")?.extra, ["way/20"])
})

test("the stops on a roundtrip's first way go by type and id", () => {
    // the path drives its first way, 10, again at its end, the same way round
    const route = {
        busStops: ["1", "2", "3"].map((id) => ({ platform: { id, type: "node" }, stop: null })),
        ways: ["10", "11", "10"].map((id) => ({ way: { id }, reversed_latLngs: false })),
        latLngs: [[0, 0], [0, 1], [0, 2], [0, 3]],
        tags: { roundtrip: "yes" },
    }
    const stops = (members: RelationMember[]) => members.filter((m) => m.type === "node").map((m) => m.id)
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    assert.deepEqual(stops(buildMembers(route as never, [], { firstWayStopIds: new Set(["node/1"]) })), ["1", "2", "3", "1"])
    // way 1 is not node 1
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    assert.deepEqual(stops(buildMembers(route as never, [], { firstWayStopIds: new Set(["way/1"]) })), ["1", "2", "3"])
})

// ---------- which stop an unnamed stop position or platform goes with ----------

const members2 = (...list: string[]) => list.map((text) => {
    const [key, role = ""] = text.split(":")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const [type, id] = key!.split("/")
    // TODO(ts-migration): cast to Member, not checked
    return [type, Number(id), role] as Member
})
const unchangedRoute = async (definition: WorldMap) => {
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query))
    return { route, query }
}

for (const otherIsMember of [false, true]) {
    test(`an unnamed pair stays together beside another stop's platform${otherIsMember ? " that the relation lists" : ""}`, async () => {
        // stop position 2 and platform 201, both unnamed; 40 m on, the platform of another stop
        const members = members2(
            "node/2:stop_entry_only",
            "node/201:platform_entry_only",
            ...(otherIsMember ? ["node/202:platform"] : []),
            "node/102:platform",
            "node/103:platform_exit_only",
            "way/10",
            "way/11",
            "way/12",
        )
        const definition = street({ members })
        definition.nodes = { ...NODES, 201: at(1, -0.1), 202: at(1.44, -0.1) }
        definition.nodeTags = { 2: POSITION, 201: { highway: "bus_stop" }, 202: PLATFORM("Other"), 102: PLATFORM("Second"), 103: PLATFORM("Third") }
        const { route } = await unchangedRoute(definition)

        assert.deepEqual(memberList(route), members.map(([type, ref, role]) => `${type}/${ref}:${role}`))
        assert.ok(codes(route).includes("unchanged"), JSON.stringify(codes(route)))
    })
}

test("an unnamed stop position is matched by the distance between the two, not through the stops between", async () => {
    // a named stop position 45 m on links stop position 2 to platform 205, 91 m away
    const members = members2("node/2:stop_entry_only", "node/205:platform", "node/102:platform", "node/103:platform_exit_only", "way/10", "way/11", "way/12")
    const definition = street({ members })
    definition.nodes = { ...NODES, 205: at(2, -0.1), 206: at(1.5) }
    definition.nodeTags = { 2: POSITION, 205: PLATFORM("Far"), 206: { public_transport: "stop_position", name: "Link" }, 102: PLATFORM("Second"), 103: PLATFORM("Third") }
    const { route, query } = await unchangedRoute(definition)

    assert.ok(query.busStops.some((c) => !c.platform && c.stop && keyOf(c.stop) === "node/2"), "stop position 2 stands alone")
    assert.deepEqual(memberList(route), members.map(([type, ref, role]) => `${type}/${ref}:${role}`))
    assert.ok(codes(route).includes("unchanged"), JSON.stringify(codes(route)))
})

test("known limit: a lone unnamed stop position pairs with the next stop's platform when that is close enough", async () => {
    // Stop position 2 has no platform of its own; the relation's platform 202 of
    // the next stop is 45 m on. Within that distance nothing tells a stop's own
    // platform from the next stop's, so the two are paired, and the relation
    // changes: 202 is listed with 2, as the first stop. Accepted.
    const members = members2("node/2:stop_entry_only", "node/202:platform", "node/102:platform", "node/103:platform_exit_only", "way/10", "way/11", "way/12")
    const definition = street({ members })
    definition.nodes = { ...NODES, 202: at(1.5, -0.02) }
    definition.nodeTags = { 2: POSITION, 202: PLATFORM("Next"), 102: PLATFORM("Second"), 103: PLATFORM("Third") }
    const { route } = await unchangedRoute(definition)

    assert.deepEqual(memberList(route).slice(0, 2), ["node/2:stop_entry_only", "node/202:platform_entry_only"])
    assert.ok(!codes(route).includes("unchanged"))
})

test("an unnamed platform of the relation pairs with its named stop position", async () => {
    const members = members2("node/101:platform_entry_only", "node/5:stop", "node/102:platform", "node/103:platform_exit_only", "way/10", "way/11", "way/12")
    const definition = street({ members })
    definition.nodeTags = { 101: PLATFORM("First"), 5: { public_transport: "stop_position", name: "Second" }, 102: { highway: "bus_stop" }, 103: PLATFORM("Third") }
    const { route, query } = await unchangedRoute(definition)

    const pair = collectionWith(query, "node/102")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(pair!.stop && keyOf(pair!.stop), "node/5")
    assert.deepEqual(memberList(route), members.map(([type, ref, role]) => `${type}/${ref}:${role}`))
    assert.ok(codes(route).includes("unchanged"), JSON.stringify(codes(route)))
})

// ---------- a match is the pairing ----------

const pairsOf = (query: Query) => query.busStops.map((c) => `${c.platform ? keyOf(c.platform) : "-"}+${c.stop ? keyOf(c.stop) : "-"}`).sort()
const asListed = (members: Member[]) => members.map(([type, ref, role]) => `${type}/${ref}:${role}`)

// TODO(ts-migration): cast to [string, LatLng][], not checked
for (const [label, lonely] of [["", at(1.6, -0.1)], [", and all three platforms nearest the first", at(0.6, -0.1)]] as [string, LatLng][]) {
    test(`unnamed stop positions matched with platforms of a named group stay with those platforms${label}`, async () => {
        // Three platforms named "Main": 31 and 32 are the relation's, 33 is not.
        // Stop position 41 is 5 m from 31; 32 is nearer to 41 than to 42.
        const members = members2("node/41:stop_entry_only", "node/31:platform_entry_only", "node/42:stop_exit_only", "node/32:platform_exit_only", "way/10", "way/11", "way/12")
        const definition = street({ members, ways: { 10: { nodes: [1, 41, 2, 42, 3], tags: ROAD } } })
        definition.nodes = { ...NODES, 41: at(0.8), 42: at(1.3), 31: at(0.8, -0.04), 32: at(1, -0.2), 33: lonely }
        definition.nodeTags = { 41: POSITION, 42: POSITION, 31: PLATFORM("Main"), 32: PLATFORM("Main"), 33: PLATFORM("Main") }
        const { route, query } = await unchangedRoute(definition)

        assert.deepEqual(pairsOf(query), ["node/31+node/41", "node/32+node/42", "node/33+-"])
        assert.deepEqual(memberList(route), asListed(members))
        assert.ok(codes(route).includes("unchanged"), JSON.stringify(codes(route)))
    })
}

test("an unnamed platform matched with a named stop position stays with it beside the stop position's twin", async () => {
    // 71 and its twin for the other direction, 72, are named stop positions
    // tagged highway=bus_stop; platform 81 has no name and no highway tag
    const members = members2("node/71:stop_entry_only", "node/81:platform_entry_only", "way/10", "way/11", "way/12")
    const definition = street({ members, ways: { 10: { nodes: [1, 71, 2, 3], tags: ROAD } } })
    const named = { highway: "bus_stop", public_transport: "stop_position", name: "Main" }
    definition.nodes = { ...NODES, 71: at(0.8), 72: at(0.8, 0.05), 81: at(0.8, -0.1) }
    definition.nodeTags = { 71: named, 72: named, 81: { public_transport: "platform" } }
    const { route, query } = await unchangedRoute(definition)

    assert.deepEqual(pairsOf(query), ["-+node/72", "node/81+node/71"])
    assert.deepEqual(memberList(route), asListed(members))
    assert.ok(codes(route).includes("unchanged"), JSON.stringify(codes(route)))
})

test("an unnamed pair of the relation stays a pair beside unnamed stops that are not its", async () => {
    // platform 11 and stop position 12 are the relation's; stop position 13
    // and platform 14 are not, and pairing all four afresh would cross them.
    // A name of punctuation only counts as no name, which is how stops that
    // are not the relation's come to be unnamed here.
    const members = members2("node/12:stop_entry_only", "node/11:platform_entry_only", "way/10", "way/11", "way/12")
    const definition = street({ members, ways: { 10: { nodes: [1, 12, 2, 13, 3], tags: ROAD } } })
    definition.nodes = { ...NODES, 12: at(0.8), 13: at(1.111), 11: at(0.944, -0.0376), 14: at(0.667, -0.0376) }
    definition.nodeTags = { 11: { highway: "bus_stop" }, 12: POSITION, 13: { ...POSITION, name: "-" }, 14: PLATFORM("-") }
    const { route, query } = await unchangedRoute(definition)

    assert.deepEqual(pairsOf(query), ["node/11+node/12", "node/14+node/13"])
    assert.deepEqual(memberList(route), asListed(members))
    assert.ok(codes(route).includes("unchanged"), JSON.stringify(codes(route)))
})

for (const [source, settings] of SOURCES)
    test(`${source}: the route's ways that cannot be loaded, such as footways, are named when the relation is opened`, async () => {
        // way 20 is a footway on the route; way 21 a footway that is no member;
        // way 7, with no role, a platform, which is shown as a stop
        const members: Member[] = [...MEMBERS, ["way", 7, ""]]
        const definition = street({ members, ways: { 7: { nodes: [70, 71], tags: { highway: "platform", public_transport: "platform", name: "Far Side" } } } })
        definition.nodes = { ...NODES, 70: at(3.4, -0.1), 71: at(3.6, -0.1) }
        const { engine, query } = await load(definition, settings)
        assert.deepEqual(query.unsupportedWays, [{ id: 20, kind: "highway=footway" }])

        // and again when the map data is downloaded again
        const again = await engine.call("query", { relationId: 1, downloadHistory: query.downloadHistory, downloadTargets: [], reload: true })
        assert.deepEqual(again.unsupportedWays, [{ id: 20, kind: "highway=footway" }])
    })

test("a relation whose ways are all roads has none that cannot be loaded", async () => {
    const { query } = await load(street({ members: MEMBERS.filter(([type, id]) => !(type === "way" && id === 20)) }))
    assert.deepEqual(query.unsupportedWays, [])
})

// ---------- members the route cannot use as they are (stops.findUnmatchedMembers) ----------

// A stop position on the street, at node 3, listed as a platform.
const withMisnamedStop = (): WorldMap => {
    const members: Member[] = [["node", 101, "platform_entry_only"], ["node", 3, "platform"], ["node", 102, "platform"], ["node", 103, "platform_exit_only"], ...MEMBERS.slice(5)]
    const definition = street({ members })
    definition.nodeTags = { ...NODE_TAGS, 3: { public_transport: "stop_position", bus: "yes", name: "Middle" } }
    return definition
}

test("a stop position listed as a platform is reported, off the route, and blocks finishing", async () => {
    const { engine, query } = await load(withMisnamedStop())
    assert.deepEqual(
        query.unmatchedMembers.map((m) => [m.key, m.reason, m.kind, m.description, m.name]),
        [["node/3", "wrong_role", "platform", "stop position", "Middle"]],
    )
    assert.equal(collectionWith(query, "node/3")?.stop?.member, null, "not put on the route as a stop")

    const route = await engine.call("calc_route", calcInput(1, query))
    const warning = route.warnings.find((w) => w.code === "member_wrong_role")
    assert.deepEqual(warning && [warning.severity, warning.message, warning.extra, warning.after], [1, "node/3 is a stop position, not a platform", ["node/3"], "node/101"])
})

test("a member the user removes leaves the relation, with a low warning", async () => {
    const { engine, query } = await load(withMisnamedStop())
    const route = await engine.call("calc_route", { ...calcInput(1, query), memberFixes: { "node/3": null } })

    assert.ok(!memberList(route).some((m) => m.startsWith("node/3:")))
    assert.ok(!codes(route).includes("member_wrong_role"))
    const warning = route.warnings.find((w) => w.code === "members_removed")
    assert.deepEqual(warning && [warning.severity, warning.message], [0, "A member will be removed from the relation: node/3"])
})

test("a member replaced with a stop on the route leaves the relation and nothing blocks", async () => {
    const { engine, query } = await load(withMisnamedStop())
    const route = await engine.call("calc_route", { ...calcInput(1, query), memberFixes: { "node/3": "node/102" } })

    assert.deepEqual(memberList(route).slice(0, 3), ["node/101:platform_entry_only", "node/102:platform", "node/103:platform_exit_only"])
    assert.ok(route.warnings.every((w) => w.severity !== 1))
})

test("a stop position listed as a platform that the user puts on the route gets the role of a stop", async () => {
    const { engine, query } = await load(withMisnamedStop())
    const onRoute = {
        ...query,
        busStops: query.busStops.map((c) => (c.stop && keyOf(c.stop) === "node/3" && !c.platform ? { ...c, stop: { ...c.stop, member: true } } : c)),
    }
    const route = await engine.call("calc_route", calcInput(1, onRoute))

    assert.ok(memberList(route).includes("node/3:stop"))
    assert.ok(!codes(route).includes("member_wrong_role"))
})

test("a stop member that cannot be read is reported missing and kept where it is", async () => {
    // node 999 is not on the map at all
    const members: Member[] = [["node", 101, "platform_entry_only"], ["node", 999, "platform"], ["node", 102, "platform"], ["node", 103, "platform_exit_only"], ...MEMBERS.slice(5)]
    const { engine, query } = await load(street({ members }))
    assert.deepEqual(
        query.unmatchedMembers.map((m) => [m.key, m.reason, m.latLng]),
        [["node/999", "not_found", null]],
    )

    const route = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(memberList(route).slice(0, 4), ["node/101:platform_entry_only", "node/999:platform", "node/102:platform", "node/103:platform_exit_only"])
    const warning = route.warnings.find((w) => w.code === "member_not_found")
    assert.deepEqual(warning && [warning.severity, warning.message, warning.after], [1, "Missing node/999 (platform)", "node/101"])
    assert.deepEqual(route.warnings.find((w) => w.code === "members_not_loaded")?.extra, ["way/20"])
})

test("matching roles give no member warnings", async () => {
    const { engine, query } = await load(street())
    assert.deepEqual(query.unmatchedMembers, [])
    const route = await engine.call("calc_route", calcInput(1, query))
    assert.ok(!codes(route).some((code) => code.startsWith("member_")))
})

for (const [source, settings] of SOURCES)
    test(`${source}: a platform mapped as a way comes with its outline, for the map to draw it as a line`, async () => {
        const members: Member[] = [["node", 101, "platform_entry_only"], ["node", 102, "platform"], ["way", 8, "platform"], ["node", 103, "platform_exit_only"], ...MEMBERS.slice(5)]
        const definition = street({ members, ways: { 8: { nodes: [80, 81], tags: { highway: "platform", public_transport: "platform", name: "Second" } } } })
        definition.nodes = { ...NODES, 80: at(3.95, -0.12), 81: at(4.05, -0.12) }
        const { query } = await load(definition, settings)
        assert.deepEqual(collectionWith(query, "way/8")?.platform?.outline, [at(3.95, -0.12), at(4.05, -0.12)])
        assert.equal(collectionWith(query, "node/102")?.platform?.outline, undefined)
    })
