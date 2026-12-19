// Routing, members, warnings and the osmChange document, on a tiny made-up
// map (see support/world.ts): from loading the relation to the change file.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createEngine } from "../src/engine/engine.ts"
import { onewayOf } from "../src/engine/overpass.ts"
import { buildMembers } from "../src/engine/relationBuilder.ts"
import { angleBetweenWays, buildGraph, cannotBeat, searchRoute, selectBest, selectNeighbors } from "../src/engine/route.ts"
import { sortStopsOnPath } from "../src/engine/stopsOnPath.ts"
import { relationTurnNodes, withTurnNodes } from "../src/engine/turnPoints.ts"
import { parseXml } from "../src/engine/xml.ts"
import type { CalcRoute, MethodModel, MethodResult, RouteSearchInput } from "../src/engine/engine.ts"
import type { LatLng, Line } from "../src/engine/geo.ts"
import type { BuiltRoute, RelationMember, RouteStop } from "../src/engine/relationBuilder.ts"
import type { FoundRoute, Path, RouteWay } from "../src/engine/route.ts"
import type { Collection, Stop } from "../src/engine/stops.ts"
import type { Tags } from "../src/engine/tags.ts"
import type { OsmRelation } from "../src/engine/osm.ts"
import { calcInput } from "./support/calcInput.ts"
import { LAT, LON, PLATFORM, ROAD, ROUTE_TAGS, STEP, at, makeWorld, memberList, wayIds } from "./support/world.ts"
import type { WorldMap } from "./support/world.ts"
import type { XmlElement } from "./support/testMaps.ts"

// A member of a relation on the made-up map: type, ref and role.
type Member = [type: string, ref: number, role: string]

// A street running east along nodes 1-6, 100 m or so apart, with a side street
// north from node 4 and another one south from node 3.
//
//             8
//             |
//   1 - 2 - 3 - 4 - 5 - 6
//           |
//           7
const NODES = {
    1: at(0),
    2: at(1),
    3: at(2),
    4: at(3),
    5: at(4),
    6: at(5),
    7: at(2, -1),
    8: at(3, 1),
    // platforms, south of the street: on the right when travelling east
    101: at(1, -0.1),
    102: at(4, -0.1),
    103: at(5, -0.1),
}
const STOPS = { 101: PLATFORM("First"), 102: PLATFORM("Second"), 103: PLATFORM("Third") }

const street = (overrides: Partial<WorldMap> = {}): WorldMap => ({
    nodes: NODES,
    nodeTags: STOPS,
    ways: {
        10: { nodes: [1, 2, 3], tags: ROAD },
        11: { nodes: [3, 4], tags: ROAD },
        12: { nodes: [4, 5, 6], tags: ROAD },
        13: { nodes: [3, 7], tags: ROAD },
        14: { nodes: [4, 8], tags: ROAD },
    },
    relations: {
        1: {
            tags: ROUTE_TAGS,
            members: [
                ["node", 101, "platform_entry_only"],
                ["node", 102, "platform"],
                ["node", 103, "platform_exit_only"],
                ["way", 10, ""],
                ["way", 11, ""],
                ["way", 12, ""],
            ],
        },
    },
    ...overrides,
})

const load = async (definition: WorldMap) => {
    const world = makeWorld(definition)
    const engine = createEngine({ transport: world.transport })
    const query = await engine.call("query", { relationId: 1 })
    return { world, engine, query }
}

const messages = (route: Pick<CalcRoute, "warnings">) => route.warnings.map((w) => w.message)

test("loading cuts ways at intersections and finds the members", async () => {
    const { query } = await load(street())

    assert.deepEqual(Object.keys(query.ways).sort(), ["10", "11", "12", "13", "14"])
    assert.deepEqual(
        Object.values(query.ways)
            .filter((way) => way.member)
            .map((way) => way.id),
        ["10", "11", "12"],
    )
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual([...query.ways["11"]!.connectedTo].sort(), ["10", "12", "13", "14"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(query.ways["10"]!.latLngs, [NODES[1], NODES[2], NODES[3]])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(Math.abs(query.ways["11"]!.length - 90) < 5, String(query.ways["11"]!.length))

    assert.equal(query.startWay.id, "10")
    assert.equal(query.stopWay.id, "12")
    assert.equal(query.fetchMerge, false)
    assert.equal(query.nameOrRef, "Bus 1")
    assert.equal(query.relationVersion, 3)
    assert.equal(query.dataSource, "Overpass")

    assert.equal(query.busStops.length, 3)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(query.busStops.every((c) => c.platform!.member && c.stop === null))
    // everything is inside the downloaded area
    assert.deepEqual(query.downloadTriggers, {})
})

test("a route along the street", async () => {
    const { engine, query } = await load(street())
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    assert.ok(route.ways.every((w) => !w.reversed_latLngs))
    assert.deepEqual(route.latLngs, [NODES[1], NODES[2], NODES[3], NODES[4], NODES[5], NODES[6]])
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        route.busStops.map((c) => c.platform!.name),
        ["First", "Second", "Third"],
    )
    assert.deepEqual(memberList(route), [
        "node/101:platform_entry_only",
        "node/102:platform",
        "node/103:platform_exit_only",
        "way/10:",
        "way/11:",
        "way/12:",
    ])
    // nothing to do: this is what the relation already has
    assert.deepEqual(route.warnings, [{ severity: 10, code: "unchanged", message: "The route is unchanged", extra: [] }])
})

// https://github.com/watmildon/humPTy-osm/issues/35
test("a long last way is reached", async () => {
    const definition = street()
    // the last way goes on for 1.8 km, with the last two stops along it
    definition.nodes = { ...NODES, 5: at(13), 6: at(23), 102: at(13, -0.1), 103: at(23, -0.1) }
    const { engine, query } = await load(definition)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(query.ways["12"]!.length > 1700)
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        route.busStops.map((c) => c.platform!.name),
        ["First", "Second", "Third"],
    )
    assert.deepEqual(messages(route), ["The route is unchanged"])
})

// ---------- searching somewhere else, and stopping the search ----------

// The page searches in another worker: what goes there and comes back is copied.
// TODO(ts-migration): cast to Parameters<typeof searchRoute>, not checked
const searchElsewhere = (input: RouteSearchInput) => structuredClone(searchRoute(...(Object.values(structuredClone(input)) as Parameters<typeof searchRoute>)))

test("a search that runs elsewhere gives the same route", async () => {
    const definition = street()
    const { engine, query } = await load(definition)
    const elsewhere = createEngine({ transport: makeWorld(definition).transport, routeSearch: async (input) => searchElsewhere(input) })

    const here = await engine.call("calc_route", calcInput(1, query))
    const there = await elsewhere.call("calc_route", calcInput(1, query))

    assert.deepEqual(there, here)
})

test("a route calculation can be stopped while it searches", async () => {
    const definition = street()
    const { query } = await load(definition)
    let searching: (value?: unknown) => void
    const started = new Promise((resolve) => (searching = resolve))
    // a search that never ends, other than by being stopped
    const routeSearch = (_input: RouteSearchInput, signal: AbortSignal | null) =>
        new Promise<FoundRoute>((_resolve, reject) => {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            signal!.addEventListener("abort", () => reject(new Error("stopped")))
            searching()
        })
    const engine = createEngine({ transport: makeWorld(definition).transport, routeSearch })
    const controller = new AbortController()

    const answer = engine.dispatch("calc_route", calcInput(1, query), { signal: controller.signal })
    await started
    controller.abort()

    assert.deepEqual(await answer, { ok: false, error: { status: 499, detail: "Route calculation was cancelled", code: "route_cancelled" } })
})

test("a route calculation that was stopped before it searched does not search", async () => {
    const definition = street()
    const { query } = await load(definition)
    let searches = 0
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    const engine = createEngine({ transport: makeWorld(definition).transport, routeSearch: () => searches++ as never })
    const controller = new AbortController()
    controller.abort()

    const answer = await engine.dispatch("calc_route", calcInput(1, query), { signal: controller.signal })

    assert.equal(answer.error?.code, "route_cancelled")
    assert.equal(searches, 0)
})

test("a search that fails is reported as it is, not as stopped", async () => {
    const definition = street()
    const { query } = await load(definition)
    const engine = createEngine({
        transport: makeWorld(definition).transport,
        routeSearch: async () => {
            throw new Error("The route search could not be started")
        },
    })

    await assert.rejects(engine.call("calc_route", calcInput(1, query), { signal: new AbortController().signal }), /could not be started/)
})

// ---------- how long the search takes ----------

const memberWays = (query: MethodResult<"query">) => new Map(Object.values(query.ways).filter((way) => way.member).map((way): [string, RouteWay] => [way.id, way]))

test("selected ways that do not lead to the end way do not make the search longer", async () => {
    const steps = async (definition: WorldMap) => {
        const { query } = await load(definition)
        const count = { steps: 0 }
        // TODO(ts-migration): cast to unknown as { busStopCollections?: Collection[] }, not checked
        const found = searchRoute(memberWays(query), "10", "12", (query as unknown as { busStopCollections?: Collection[] }).busStopCollections ?? [], [], count)
        assert.deepEqual(found.path, [["10", true], ["11", true], ["12", true]])
        assert.equal(found.stopped, false)
        return count.steps
    }

    // both side streets, and streets off one of them: all dead ends
    const definition = street()
    definition.nodes = { ...definition.nodes, 20: at(1, -1), 21: at(1, -2), 22: at(3, -1) }
    Object.assign(definition.ways, {
        20: { nodes: [7, 20], tags: ROAD },
        21: { nodes: [20, 21], tags: ROAD },
        22: { nodes: [7, 22], tags: ROAD },
    })
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    for (const id of [13, 14, 20, 21, 22]) definition.relations[1]!.members.push(["way", id, ""])

    assert.equal(await steps(definition), await steps(street()))
})

test("a path is not followed when nothing it leads to can be better than the best one", () => {
    // the best path so far: both stops, no restriction broken, 900 m of the
    // 1000 m of ways covered, 50 m of them driven twice
    // TODO(ts-migration): cast to Path, not checked
    const best = { stopsCount: 1, almostStopsCount: 1, broken: 0, completeLength: 900, drivenAgain: 50 } as Path
    const within = { stops: 2, length: 1000 }

    // it can still cover the 100 m that the best path leaves out
    assert.equal(cannotBeat(best, within, 0, 0), false)
    assert.equal(cannotBeat(best, within, 0, 150), false)
    // having driven 151 m again, it cannot make up for that
    assert.equal(cannotBeat(best, within, 0, 151), true)
    // nor for a restriction it has broken, however little it drives again
    assert.equal(cannotBeat(best, within, 1, 0), true)
    // one that has broken fewer than the best path is followed
    assert.equal(cannotBeat({ ...best, broken: 2 }, within, 1, 500), false)
    // and so is any path while there is a stop that the best path does not pass
    assert.equal(cannotBeat(best, { stops: 3, length: 1000 }, 1, 500), false)
})

test("a search that gives up says so, and the route cannot be finished", async () => {
    const definition = street()
    const { engine, query } = await load(definition)

    // the search itself, with a limit of two paths
    const count: { steps: number; limit?: number; stopped?: boolean } = { steps: 0, limit: 2 }
    const cut = searchRoute(memberWays(query), "10", "12", [], [], count)
    assert.equal(cut.stopped, true)
    assert.equal(count.stopped, true)

    // the engine, with a search that gave up
    const gaveUp = createEngine({
        transport: makeWorld(definition).transport,
        routeSearch: async (input) => ({ ...searchElsewhere(input), stopped: true }),
    })
    const route = await gaveUp.call("calc_route", calcInput(1, query))
    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    assert.deepEqual(
        route.warnings.map((w) => w.code),
        ["unchanged", "search_stopped"],
    )
    assert.deepEqual(route.warnings[1], {
        severity: 1,
        code: "search_stopped",
        message: "The selected ways are too complex: the search for the route was stopped, and this may not be the best route. Unselect ways that the route does not take.",
        extra: [],
    })

    // a search that came to its end: nothing to say
    const whole = await engine.call("calc_route", calcInput(1, query))
    assert.ok(!whole.warnings.some((w) => w.code === "search_stopped"))
})

test("ways drawn against the direction of travel are used in reverse", async () => {
    const definition = street()
    definition.ways[11] = { nodes: [4, 3], tags: ROAD }
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    assert.deepEqual(
        route.ways.map((w) => w.reversed_latLngs),
        [false, true, false],
    )
    assert.deepEqual(route.latLngs, [NODES[1], NODES[2], NODES[3], NODES[4], NODES[5], NODES[6]])
})

test("a one-way street against the route stops it", async () => {
    const definition = street()
    definition.ways[11] = { nodes: [4, 3], tags: { ...ROAD, oneway: "yes" } }
    const { engine, query } = await load(definition)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(query.ways["11"]!.oneway, 1)
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10"])
    // blocking problems first
    assert.deepEqual(messages(route), [
        "Some ways are not used",
        "The stop point is not reached",
        "Some stops are not reached",
        "The route has less than 2 stops",
        "Some stops are far away",
    ])
    assert.deepEqual(
        route.warnings.map((w) => w.severity),
        [1, 1, 1, 1, 0],
    )
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual([...route.warnings[0]!.extra].sort(), ["11", "12"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual([...route.warnings[2]!.extra].sort(), ["node/102", "node/103"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual([...route.warnings[4]!.extra].sort(), ["node/102", "node/103"])
})

// https://github.com/watmildon/humPTy-osm/issues/17
test("which way a way may be driven: 1 as drawn, -1 against it, 0 both", () => {
    const cases: [Tags, number][] = [
        [{}, 0],
        [{ oneway: "yes" }, 1],
        [{ oneway: "-1" }, -1],
        [{ oneway: "no" }, 0],
        // the direction changes during the day: either may be the one
        [{ oneway: "alternating" }, 0],
        [{ oneway: "reversible" }, 0],
        [{ oneway: "1" }, 0],
        [{ junction: "roundabout" }, 1],
        [{ junction: "roundabout", oneway: "no" }, 0],
        [{ junction: "roundabout", oneway: "-1" }, -1],
        // buses first, then public service vehicles, then everyone
        [{ oneway: "yes", "oneway:bus": "no" }, 0],
        [{ oneway: "yes", "oneway:psv": "no" }, 0],
        [{ oneway: "no", "oneway:bus": "-1" }, -1],
        [{ "oneway:psv": "yes", "oneway:bus": "no" }, 0],
        [{ oneway: "yes", "oneway:psv": "-1" }, -1],
    ]
    for (const [tags, expected] of cases) assert.equal(onewayOf(tags), expected, JSON.stringify(tags))
    // a trolleybus route is routed as a bus route
    assert.equal(onewayOf({ oneway: "yes", "oneway:psv": "no" }, "bus"), 0)
})

test("which way a tram may go along its track", () => {
    const TRAM = { railway: "tram" }
    const cases: [Tags, number][] = [
        [{}, 0],
        // tram tracks are mostly tagged with a preferred direction
        [{ "railway:preferred_direction": "forward" }, 1],
        [{ "railway:preferred_direction": "backward" }, -1],
        [{ "railway:preferred_direction": "both" }, 0],
        [{ "railway:preferred_direction": "no" }, 0],
        // oneway, where it is tagged, comes first; oneway:tram before that
        [{ oneway: "yes" }, 1],
        [{ oneway: "-1" }, -1],
        [{ oneway: "no", "railway:preferred_direction": "forward" }, 0],
        [{ oneway: "yes", "railway:preferred_direction": "both" }, 1],
        [{ oneway: "yes", "oneway:tram": "no" }, 0],
        [{ "oneway:tram": "-1", "railway:preferred_direction": "forward" }, -1],
        // bus and public service vehicle exceptions are not for trams
        [{ oneway: "yes", "oneway:bus": "no" }, 1],
        [{ oneway: "yes", "oneway:psv": "no" }, 1],
        [{ "oneway:psv": "yes" }, 0],
    ]
    for (const [tags, expected] of cases) assert.equal(onewayOf({ ...TRAM, ...tags }, "tram"), expected, JSON.stringify(tags))
    // and a preferred direction is not one for buses
    assert.equal(onewayOf({ highway: "residential", "railway:preferred_direction": "forward" }), 0)
})

test("a oneway=-1 street drawn against the route is driven along it", async () => {
    const definition = street()
    definition.ways[11] = { nodes: [4, 3], tags: { ...ROAD, oneway: "-1" } }
    const { engine, query } = await load(definition)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(query.ways["11"]!.oneway, -1)
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    assert.deepEqual(
        route.ways.map((w) => w.reversed_latLngs),
        [false, true, false],
    )
    // nothing to fix: the relation already has this route
    assert.deepEqual(messages(route), ["The route is unchanged"])
})

test("a oneway=-1 street drawn along the route stops it", async () => {
    const definition = street()
    definition.ways[11] = { nodes: [3, 4], tags: { ...ROAD, oneway: "-1" } }
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10"])
    assert.ok(messages(route).includes("Some ways are not used"))
})

// https://github.com/watmildon/humPTy-osm/issues/36
test("a route of one one-way way is driven only the way it goes", async () => {
    // way 10 runs east along 1-2-3; the stops are listed east first, as if the route went west
    const single = (tags: Tags): WorldMap => ({
        nodes: { 1: at(0), 2: at(1), 3: at(2), 101: at(1.7, 0.1), 102: at(0.3, 0.1) },
        nodeTags: { 101: PLATFORM("East"), 102: PLATFORM("West") },
        ways: { 10: { nodes: [1, 2, 3], tags: { ...ROAD, ...tags } } },
        relations: { 1: { tags: ROUTE_TAGS, members: [["node", 101, "platform"], ["node", 102, "platform"], ["way", 10, ""]] } },
    })
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const stopNames = (route: CalcRoute) => route.busStops.map((c) => c.platform!.tags["name"])
    for (const [tags, reversed, stops] of [
        [{}, true, ["East", "West"]],
        // east, so the stops come in that order
        [{ oneway: "yes" }, false, ["West", "East"]],
        [{ oneway: "-1" }, true, ["East", "West"]],
    // TODO(ts-migration): cast to [Tags, boolean, string[]][], not checked
    ] as [Tags, boolean, string[]][]) {
        const { engine, query } = await load(single(tags))
        const route = await engine.call("calc_route", calcInput(1, query))
        assert.deepEqual(
            route.ways.map((w) => w.reversed_latLngs),
            [reversed],
            JSON.stringify(tags),
        )
        assert.deepEqual(stopNames(route), stops, JSON.stringify(tags))
    }
})

test("a one-way way is not turned around on at a turning circle", async () => {
    // out along 10 and 11 to a turning circle at node 3, where 11 is one-way out:
    // drawn out and oneway=yes, or drawn back and oneway=-1
    for (const [oneway, nodes] of [
        ["yes", [2, 3]],
        ["-1", [3, 2]],
    // TODO(ts-migration): cast to [string, number[]][], not checked
    ] as [string, number[]][]) {
        const { engine, query } = await load({
            nodes: { 1: at(0), 2: at(1), 3: at(2), 101: at(1.5, -0.1), 102: at(0.5, 0.1) },
            nodeTags: { 3: { highway: "turning_circle" }, 101: PLATFORM("Out"), 102: PLATFORM("Back") },
            ways: { 10: { nodes: [1, 2], tags: ROAD }, 11: { nodes, tags: { ...ROAD, oneway } } },
            relations: { 1: { tags: ROUTE_TAGS, members: [["node", 101, "platform"], ["node", 102, "platform"], ["way", 10, ""], ["way", 11, ""]] } },
        })
        const route = await engine.call("calc_route", { ...calcInput(1, query), startWay: "10", stopWay: "10" })

        // it cannot come back along 11, so it does not go out along it either
        assert.deepEqual(wayIds(route), ["10"], oneway)
        assert.ok(messages(route).includes("Some ways are not used"), oneway)
    }
})

test("a one-way first way drawn against the route stops it", async () => {
    const definition = street()
    definition.ways[10] = { nodes: [3, 2, 1], tags: { ...ROAD, oneway: "yes" } }
    const { engine, query } = await load(definition)
    assert.equal(query.startWay.id, "10")
    const route = await engine.call("calc_route", calcInput(1, query))

    // forwards from node 3 to the dead end at node 1: the rest cannot be reached
    assert.deepEqual(wayIds(route), ["10"])
    assert.deepEqual(
        route.ways.map((w) => w.reversed_latLngs),
        [false],
    )
    assert.ok(messages(route).includes("Some ways are not used"))
})

test("a reversible street is driven either way", async () => {
    for (const nodes of [
        [3, 4],
        [4, 3],
    ]) {
        const definition = street()
        definition.ways[11] = { nodes, tags: { ...ROAD, oneway: "reversible" } }
        const { engine, query } = await load(definition)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.equal(query.ways["11"]!.oneway, 0)
        const route = await engine.call("calc_route", calcInput(1, query))
        assert.deepEqual(wayIds(route), ["10", "11", "12"], String(nodes))
    }
})

test("a member way off the route is reported", async () => {
    const definition = street()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.relations[1]!.members.splice(4, 0, ["way", 13, ""])
    const { engine, query } = await load(definition)
    assert.equal(query.stopWay.id, "12")
    const route = await engine.call("calc_route", calcInput(1, query))

    // a dead end without a turning circle cannot be part of the route
    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    assert.deepEqual(messages(route), ["Some ways are not used"])
    assert.deepEqual(route.warnings[0], { severity: 1, code: "ways_not_used", message: "Some ways are not used", extra: ["13"] })
})

// The relation's way members in another order, as when a way is added at the
// end of the list instead of in its place.
const reordered = (wayIds: number[]) => {
    const definition = street()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const members = definition.relations[1]!.members.filter(([type]) => type !== "way")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.relations[1]!.members = [...members, ...wayIds.map((id): Member => ["way", id, ""])]
    return definition
}

test("ways that go on past a misplaced end are said to, and not listed as unused", async () => {
    // the last way of the list is the middle one, so the route ends there
    const { engine, query } = await load(reordered([10, 12, 11]))
    assert.equal(query.stopWay.id, "11")
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "11"])
    const codes = route.warnings.map((w) => w.code)
    assert.ok(!codes.includes("ways_not_used"), "Deselect all would take them off the route")
    assert.deepEqual(route.warnings[0], { severity: 1, code: "ways_after_end", message: "Some ways go on past the end", extra: ["12"] })

    // at the end it suggests, the route takes every way
    const fixed = await engine.call("calc_route", calcInput(1, query, { stopWay: "12" }))
    assert.deepEqual(wayIds(fixed), ["10", "11", "12"])
    assert.ok(!fixed.warnings.some((w) => w.code.startsWith("ways_")))
})

test("ways that lead up to a misplaced start are said to", async () => {
    const { engine, query } = await load(reordered([11, 10, 12]))
    assert.equal(query.startWay.id, "11")
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["11", "12"])
    assert.ok(!route.warnings.some((w) => w.code === "ways_not_used"))
    assert.deepEqual(route.warnings[0], { severity: 1, code: "ways_before_start", message: "Some ways come before the start", extra: ["10"] })
})

test("an unused way at a route that ends at a dead end is only unused", async () => {
    // as in "a member way off the route is reported", with the side street at the end
    const definition = street()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.relations[1]!.members.push(["way", 14, ""])
    const { engine, query } = await load(definition)
    assert.equal(query.stopWay.id, "14")
    const route = await engine.call("calc_route", calcInput(1, query, { stopWay: "12" }))

    // the route ends where the street does: the side street, a dead end too,
    // is a wrong way, not where the route goes on
    assert.deepEqual(
        route.warnings.filter((w) => w.code.startsWith("ways_")).map((w) => [w.code, w.extra]),
        [["ways_not_used", ["14"]]],
    )
})

// A street east along nodes 1-4 that is divided between 2 and 3: 11 is the
// eastbound carriageway, 15 the westbound one, by way of node 9 to the north.
// The relation has both, as when a road is split into two and both halves stay.
const divided = (north: number): WorldMap => ({
    nodes: { 1: at(0), 2: at(1), 3: at(2), 4: at(3), 9: at(1.5, north), 101: at(0.5, -0.1), 102: at(2.5, -0.1) },
    nodeTags: { 101: PLATFORM("First"), 102: PLATFORM("Second") },
    ways: {
        10: { nodes: [1, 2], tags: ROAD },
        11: { nodes: [2, 3], tags: { ...ROAD, oneway: "yes" } },
        15: { nodes: [3, 9, 2], tags: { ...ROAD, oneway: "yes" } },
        12: { nodes: [3, 4], tags: ROAD },
    },
    relations: {
        1: {
            tags: ROUTE_TAGS,
            members: [
                ["node", 101, "platform"],
                ["node", 102, "platform"],
                ["way", 10, ""],
                ["way", 11, ""],
                ["way", 15, ""],
                ["way", 12, ""],
            ],
        },
    },
})

// A bus does not go round the divided part and along it again, only to take in
// the other carriageway (https://github.com/watmildon/humPTy-osm/issues/11).
test("a way that the route could only take in by going round a loop is not driven, and is reported as unused", async () => {
    const { engine, query } = await load(divided(0.5))
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    assert.deepEqual(route.warnings[0], { severity: 1, code: "ways_not_used", message: "Some ways are not used", extra: ["15"] })

    // without it, nothing to report
    const fixed = await engine.call("calc_route", calcInput(1, query, { deselect: new Set(["15"]) }))
    assert.deepEqual(wayIds(fixed), ["10", "11", "12"])
    assert.ok(!fixed.warnings.some((w) => w.code === "ways_not_used"))
})

test("the same for a long loop", async () => {
    const { engine, query } = await load(divided(3))
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    const warning = route.warnings.find((w) => w.code === "ways_not_used")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(warning!.severity, 1)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(warning!.extra, ["15"])
})

// The loop is a road through a transit centre, with a bay of the route on it:
// the bus does go round it.
test("a loop that serves a stop is not reported", async () => {
    const definition = divided(0.5)
    definition.nodes[103] = at(1.6, 0.6)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.nodeTags![103] = PLATFORM("Transit Center Bay 1")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.relations[1]!.members.splice(1, 0, ["node", 103, "platform"])
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "11", "15", "11", "12"])
    assert.ok(!route.warnings.some((w) => w.code === "ways_only_in_loop"))
})

// A stop of the other direction, by the other carriageway, is not on the route.
test("a stop by the loop that is not a member does not count", async () => {
    const definition = divided(0.5)
    definition.nodes[103] = at(1.6, 0.6)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.nodeTags![103] = PLATFORM("Other direction")
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    assert.deepEqual(route.warnings.find((w) => w.code === "ways_not_used")?.extra, ["15"])
})

// The street, with a block that hangs on the side street south from node 3:
// round it and back up the side street is the only way to take it in.
//
//   1 - 2 - 3 - 4 - 5 - 6
//           |
//      20 - 7
//       |   |
//      21 - 22
const withBlock = () => {
    const definition = street()
    definition.nodes = { ...definition.nodes, 20: at(1, -1), 21: at(1, -2), 22: at(2, -2) }
    Object.assign(definition.ways, {
        20: { nodes: [7, 20], tags: ROAD },
        21: { nodes: [20, 21], tags: ROAD },
        22: { nodes: [21, 22], tags: ROAD },
        23: { nodes: [22, 7], tags: ROAD },
    })
    // before the last way, which stays the end of the route
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.relations[1]!.members.splice(5, 0, ...[13, 20, 21, 22, 23].map((id): Member => ["way", id, ""]))
    return definition
}

test("a way driven out and back without reaching a stop in between is reported", async () => {
    const { engine, query } = await load(withBlock())
    const route = await engine.call("calc_route", calcInput(1, query))

    // every way is taken in: down the side street, round the block, and back up it
    const ids = wayIds(route)
    assert.deepEqual([...ids].sort(), ["10", "11", "12", "13", "13", "20", "21", "22", "23"])
    assert.deepEqual([ids[1], ids[6]], ["13", "13"])
    assert.deepEqual(route.warnings, [
        { severity: 0, code: "doubled_back", message: "The route drives some ways out and back without reaching a stop in between", extra: ["13"] },
    ])
})

test("a way driven out and back for a stop is not reported", async () => {
    // a stop of the route on the far side of the block
    const definition = withBlock()
    definition.nodes[104] = at(1.5, -2.1)
    definition.nodeTags = { ...definition.nodeTags, 104: PLATFORM("Round the block") }
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.relations[1]!.members.splice(1, 0, ["node", 104, "platform"])
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.equal(wayIds(route).filter((id) => id === "13").length, 2)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(route.busStops.some((c) => c.platform!.name === "Round the block"))
    assert.ok(!route.warnings.some((w) => w.code === "doubled_back"))
})

// The side street south from node 3 goes on beyond node 7 to a dead end at
// node 20, where the route turns round. A stop of the route is on the first
// part of it, on the right going down.
const downAndBack = ({ stop }: { stop: boolean }) => {
    const definition = street()
    definition.nodes = { ...definition.nodes, 20: at(2, -2), 104: at(1.9, -0.5) }
    definition.ways[15] = { nodes: [7, 20], tags: ROAD }
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.relations[1]!.members.splice(4, 0, ...[13, 15, 15, 13].map((id): Member => ["way", id, ""]))
    if (stop) {
        definition.nodeTags = { ...definition.nodeTags, 104: PLATFORM("Down the side street") }
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        definition.relations[1]!.members.splice(1, 0, ["node", 104, "platform"])
    }
    return definition
}

test("a stop on the way out is what the trip is for, also when the route drives on past it to turn round", async () => {
    const { engine, query } = await load(downAndBack({ stop: true }))
    assert.deepEqual(query.turnNodes, [20])
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "13", "15", "15", "13", "11", "12"])
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        route.busStops.map((c) => c.platform!.name),
        ["First", "Down the side street", "Second", "Third"],
    )
    // neither the way with the stop nor the way beyond it, driven only to turn round
    assert.ok(!route.warnings.some((w) => w.code === "doubled_back"), JSON.stringify(route.warnings))
})

test("a trip out and back with no stop on it is reported, with every way of it", async () => {
    const { engine, query } = await load(downAndBack({ stop: false }))
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "13", "15", "15", "13", "11", "12"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual([...route.warnings.find((w) => w.code === "doubled_back")!.extra].sort(), ["13", "15"])
})

test("a trip with no stop is reported also when it is off a trip that has one", async () => {
    // round the block for a stop on its far side, and on the way a dead end
    // west from node 21, out and back, with nothing on it
    const definition = withBlock()
    definition.nodes = { ...definition.nodes, 30: at(0, -2), 104: at(1.5, -2.1) }
    definition.nodeTags = { ...definition.nodeTags, 104: PLATFORM("Round the block") }
    definition.ways[30] = { nodes: [21, 30], tags: ROAD }
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.relations[1]!.members.splice(1, 0, ["node", 104, "platform"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.relations[1]!.members.splice(-1, 0, ["way", 30, ""])
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", { ...calcInput(1, query), turnNodes: [30] })

    const ids = wayIds(route)
    assert.equal(ids.filter((id) => id === "13").length, 2)
    assert.equal(ids.filter((id) => id === "30").length, 2)
    assert.deepEqual(
        route.warnings.filter((w) => w.code === "doubled_back").map((w) => w.extra),
        [["30"]],
    )
})

test("a stop the route does not pass is reported", async () => {
    const definition = street()
    definition.nodes[104] = at(3, 2)
    definition.nodeTags = { ...STOPS, 104: PLATFORM("Far Away") }
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.relations[1]!.members.unshift(["node", 104, "platform"])
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.equal(query.busStops.length, 4)
    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    // it is still a member, placed at the nearest way, and flagged
    assert.ok(messages(route).includes("Some stops are far away"), messages(route).join())
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(route.warnings.find((w) => w.message === "Some stops are far away")!.extra, ["node/104"])
})

test("existing roles are kept where they fit, and new members get the standard ones", async () => {
    const definition = street()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.relations[1]!.members = [
        ["node", 101, "platform"],
        ["node", 102, "platform_on_demand"],
        ["way", 10, "forward"],
        ["way", 11, "hail_and_ride"],
        ["way", 12, ""],
    ]
    const { engine, query } = await load(definition)
    // the user adds the third stop
    const input = calcInput(1, {
        ...query,
        // TODO(ts-migration): cast to Stop, not checked
        busStops: query.busStops.map((c) => ({ platform: { ...c.platform, member: true } as Stop, stop: c.stop })),
    })
    const route = await engine.call("calc_route", input)

    assert.deepEqual(memberList(route), [
        "node/101:platform_entry_only",
        "node/102:platform_on_demand",
        "node/103:platform_exit_only",
        "way/10:",
        "way/11:hail_and_ride",
        "way/12:",
    ])
    assert.deepEqual(messages(route), [])
})

// The same street as one long way 20, cut by the side streets into three pieces.
const longWay = () => {
    const definition = street()
    definition.ways = {
        20: { nodes: [1, 2, 3, 4, 5, 6], tags: { ...ROAD, name: "Long & <Winding>" } },
        13: { nodes: [3, 7], tags: ROAD },
        14: { nodes: [4, 8], tags: ROAD },
        // continues east from the end of way 20
        21: { nodes: [6, 9], tags: ROAD },
    }
    definition.nodes[9] = at(6)
    definition.relations = {
        1: { tags: ROUTE_TAGS, members: [["node", 101, "platform"], ["node", 102, "platform"], ["node", 103, "platform"], ["way", 20, ""]] },
        // other relations with way 20: in both directions, and one that has nothing else
        2: { tags: { type: "route", route: "bicycle" }, members: [["way", 20, "forward"], ["way", 21, "forward"]] },
        3: { tags: { type: "route", route: "hiking" }, members: [["way", 21, ""], ["way", 20, ""], ["node", 101, ""]] },
        4: { tags: { type: "street" }, members: [["way", 20, "street"]] },
    }
    return definition
}

test("a way used whole is one member, whatever it is cut into", async () => {
    const { engine, query } = await load(longWay())
    assert.deepEqual(Object.keys(query.ways).sort(), ["13", "14", "20_1_3", "20_2_3", "20_3_3", "21"])
    // a single way gives no hint of the direction: the user picks the end
    assert.equal(query.startWay.id, "20_1_3")
    assert.equal(query.stopWay.id, "20_1_3")

    const route = await engine.call("calc_route", calcInput(1, query, { stopWay: "20_3_3" }))
    assert.deepEqual(wayIds(route), ["20_1_3", "20_2_3", "20_3_3"])
    assert.deepEqual(memberList(route), ["node/101:platform_entry_only", "node/102:platform", "node/103:platform_exit_only", "way/20:"])

    // TODO(ts-migration): the code sends tags, which the download_osm_change model does not declare
    const osc = await engine.call("download_osm_change", { relationId: 1, route, tags: query.tags } as MethodModel<"download_osm_change">)
    const change = parseXml(osc, { forceList: ["way", "relation", "member"] }).osmChange
    assert.deepEqual(change.create, {})
    assert.equal(change.modify.way, undefined)
    assert.deepEqual(
        change.modify.relation.map((r: XmlElement) => r["@id"]),
        ["1"],
    )
})

test("using part of a way splits it, in every relation it belongs to", async () => {
    const { world, engine, query } = await load(longWay())

    // the route now ends at the first side street
    const input = calcInput(1, query, { deselect: new Set(["20_2_3", "20_3_3"]), stopWay: "20_1_3" })
    assert.deepEqual(Object.keys(input.ways).sort(), ["20_1_3", "20_2_3", "20_3_3"])
    const route = await engine.call("calc_route", input)

    assert.deepEqual(wayIds(route), ["20_1_3"])
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        route.extraWaysToUpdate!.map((way) => way.id),
        ["20_2_3", "20_3_3"],
    )
    assert.deepEqual(memberList(route).slice(-1), ["way/20_1_2:"])

    // TODO(ts-migration): the code sends tags, which the download_osm_change model does not declare
    const osc = await engine.call("download_osm_change", { relationId: 1, route, tags: query.tags } as MethodModel<"download_osm_change">)
    const change = parseXml(osc, { forceList: ["way", "relation", "member", "nd", "tag"] }).osmChange
    const refs = (way: XmlElement) => way.nd.map((nd: XmlElement) => nd["@ref"])
    const members = (relation: XmlElement) => relation.member.map((m: XmlElement) => `${m["@type"]}/${m["@ref"]}:${m["@role"]}`)

    // the first piece keeps the id, the others are new ways with the same tags
    assert.equal(change.modify.way.length, 1)
    assert.equal(change.modify.way[0]["@id"], "20")
    assert.equal(change.modify.way[0]["@version"], "2")
    assert.deepEqual(refs(change.modify.way[0]), ["1", "2", "3"])
    assert.deepEqual(
        change.create.way.map((way: XmlElement) => [way["@id"], refs(way), way["@version"]]),
        [["-1", ["3", "4", "5", "6"], undefined]],
    )
    for (const way of [...change.create.way, ...change.modify.way]) {
        assert.deepEqual(way.tag, [
            { "@k": "highway", "@v": "residential" },
            { "@k": "name", "@v": "Long & <Winding>" },
        ])
        assert.ok(!("@changeset" in way) && !("@user" in way) && !("@timestamp" in way))
    }

    const relations = new Map<string, XmlElement>(change.modify.relation.map((r: XmlElement): [string, XmlElement] => [r["@id"], r]))
    assert.deepEqual([...relations.keys()].sort(), ["1", "2", "3", "4"])
    assert.deepEqual(members(relations.get("1")), ["node/101:platform_entry_only", "node/102:platform", "node/103:platform_exit_only", "way/20:"])
    // in the order of travel: towards way 21, and coming from it
    assert.deepEqual(members(relations.get("2")), ["way/20:forward", "way/-1:forward", "way/21:forward"])
    assert.deepEqual(members(relations.get("3")), ["way/21:", "way/-1:", "way/20:", "node/101:"])
    // relation 4 has no other member: it gets all the pieces too, in order
    assert.deepEqual(members(relations.get("4")), ["way/20:street", "way/-1:street"])
    assert.equal(relations.get("2")["@version"], "3")

    // The query for those relations lists the split way.
    const parentsQuery = world.requests.map((r) => new URLSearchParams(r.body ?? "").get("data")).find((q) => q?.includes("(rel(bw);.r;)"))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(parentsQuery!.includes("way(20);(rel(bw);.r;)->.r;"), parentsQuery!)

    // Building the change again gives the same document.
    // TODO(ts-migration): the code sends tags, which the download_osm_change model does not declare
    assert.equal(await engine.call("download_osm_change", { relationId: 1, route, tags: query.tags } as MethodModel<"download_osm_change">), osc)
})

test("a split way that changed on OpenStreetMap is a conflict", async () => {
    const definition = longWay()
    const { world, engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query, { deselect: new Set(["20_2_3", "20_3_3"]), stopWay: "20_1_3" }))

    // someone else splits the way in the meantime: way 20 is now just the first piece
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.ways[20]!.nodes = [1, 2, 3]
    engine.clearCaches()
    // TODO(ts-migration): the code sends tags, which the download_osm_change model does not declare
    const result = await engine.dispatch("download_osm_change", { relationId: 1, route, tags: query.tags } as MethodModel<"download_osm_change">)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(result.error!.status, 409)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(result.error!.detail.includes("Way 20 was modified"), result.error!.detail)
    assert.ok(world.requests.length > 0)
})

test("a split way that got a node on OpenStreetMap is a conflict, wherever the node is", async () => {
    for (const nodes of [
        [1, 2, 3, 4, 90, 5, 6], // in a piece the route does not use
        [1, 90, 2, 3, 4, 5, 6], // in the piece it uses
        [1, 2, 3, 4, 5, 6, 90], // at the end
        [1, 2, 3, 4, 5], // and one that lost a node
    ]) {
        const definition = longWay()
        definition.nodes[90] = at(3.5, 0.2)
        const { engine, query } = await load(definition)
        const route = await engine.call("calc_route", calcInput(1, query, { deselect: new Set(["20_2_3", "20_3_3"]), stopWay: "20_1_3" }))

        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        definition.ways[20]!.nodes = nodes
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        definition.ways[20]!.version = 3
        engine.clearCaches()
        // TODO(ts-migration): the code sends tags, which the download_osm_change model does not declare
        const { error } = await engine.dispatch("download_osm_change", { relationId: 1, route, tags: query.tags } as MethodModel<"download_osm_change">)

        assert.equal(error?.code, "way_conflict", nodes.join())
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.equal(error!.status, 409)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.deepEqual(error!.element, { type: "way", id: 20 })
    }
})

test("a split way whose tags changed on OpenStreetMap is split with its new tags", async () => {
    const definition = longWay()
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query, { deselect: new Set(["20_2_3", "20_3_3"]), stopWay: "20_1_3" }))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.ways[20]!.tags = { ...ROAD, name: "Renamed", maxspeed: "30" }
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.ways[20]!.version = 3
    engine.clearCaches()
    // TODO(ts-migration): the code sends tags, which the download_osm_change model does not declare
    const osc = await engine.call("download_osm_change", { relationId: 1, route, tags: query.tags } as MethodModel<"download_osm_change">)
    const change = parseXml(osc, { forceList: ["way", "relation", "member", "nd", "tag"] }).osmChange

    assert.equal(change.modify.way[0]["@version"], "3")
    for (const way of [...change.modify.way, ...change.create.way])
        assert.deepEqual(way.tag, [
            { "@k": "highway", "@v": "residential" },
            { "@k": "name", "@v": "Renamed" },
            { "@k": "maxspeed", "@v": "30" },
        ])
})

test("a relation that changed on OpenStreetMap since it was loaded is a conflict", async () => {
    const definition = street()
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query))
    const change = { relationId: 1, route, tags: query.tags, relationVersion: query.relationVersion }

    // as loaded: fine
    assert.match(await engine.call("download_osm_change", change), /<relation id="1"[^>]* version="3"/)

    // someone else adds a member
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.relations[1]!.members.push(["way", 13, ""])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.relations[1]!.version = 4
    engine.clearCaches()

    for (const method of ["download_osm_change", "upload_osm"]) {
        // TODO(ts-migration): cast to "download_osm_change" | "upload_osm", not checked
        const { error } = await engine.dispatch(method as "download_osm_change" | "upload_osm", { ...change, accessToken: "token" })
        assert.equal(error?.code, "relation_conflict", method)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.equal(error!.status, 409)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.deepEqual(error!.element, { type: "relation", id: 1 })
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.ok(error!.detail.includes("Relation 1 was modified") && error!.detail.includes("version 3, now 4"), error!.detail)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.ok(!error!.detail.includes("Refresh the map data"), error!.detail)
    }

    // without a version to compare with, the relation is taken as it is now
    // TODO(ts-migration): the code sends tags, which the download_osm_change model does not declare
    assert.match(await engine.call("download_osm_change", { relationId: 1, route, tags: query.tags } as MethodModel<"download_osm_change">), /<relation id="1"[^>]* version="4"/)
})

test("incomplete pieces of a split way are refused", async () => {
    const { engine, query } = await load(longWay())
    const route = await engine.call("calc_route", calcInput(1, query, { deselect: new Set(["20_2_3", "20_3_3"]), stopWay: "20_1_3" }))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    route.extraWaysToUpdate = route.extraWaysToUpdate!.slice(0, 1)
    // TODO(ts-migration): the code sends tags, which the download_osm_change model does not declare
    const result = await engine.dispatch("download_osm_change", { relationId: 1, route, tags: query.tags } as MethodModel<"download_osm_change">)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(result.error!.status, 400)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(result.error!.detail.startsWith("Split ways are not complete"), result.error!.detail)
})

test("a roundtrip's path ends where it starts", async () => {
    // a square block: 1 - 2 - 3 - 4 - back to 1, one-way
    const corners = { 1: at(0), 2: at(1), 3: at(1, 1), 4: at(0, 1), 101: at(0.5, -0.1), 102: at(1.1, 0.5) }
    const oneway = { ...ROAD, oneway: "yes" }
    const { engine, query } = await load({
        nodes: corners,
        nodeTags: { 101: PLATFORM("South"), 102: PLATFORM("East") },
        ways: {
            10: { nodes: [1, 2], tags: oneway },
            11: { nodes: [2, 3], tags: oneway },
            12: { nodes: [3, 4], tags: oneway },
            13: { nodes: [4, 1], tags: oneway },
        },
        relations: {
            1: {
                tags: { ...ROUTE_TAGS, roundtrip: "yes" },
                members: [["node", 101, "platform"], ["node", 102, "platform"], ["way", 10, ""], ["way", 11, ""], ["way", 12, ""], ["way", 13, ""]],
            },
        },
    })
    const route = await engine.call("calc_route", { ...calcInput(1, query), stopWay: "13" })

    assert.deepEqual(wayIds(route), ["10", "11", "12", "13"])
    assert.deepEqual(route.latLngs[0], route.latLngs.at(-1))
    // no stop is entry or exit only; the relation lists each stop once and the
    // path ends on another way than it starts on, so no stop is listed twice
    // (https://github.com/watmildon/humPTy-osm/issues/13)
    assert.deepEqual(memberList(route).slice(0, 3), ["node/101:platform", "node/102:platform", "way/10:"])
    assert.ok(!messages(route).includes("The route is not a valid roundtrip"))
})

// https://github.com/watmildon/humPTy-osm/issues/13
// The same square block, one-way round, with a platform on each of its first
// three sides and a stop position by the first: a roundtrip lists a stop at
// both ends only when something says it starts and ends there. The stop
// position is on the road (node 5), or beside it (node 6), where the route
// does not pass over it.
const square = (
    stopMembers: Member[],
    { roundtrip = "yes", ways = [10, 11, 12, 13], trailing = [], stopBesideRoad = false }: { roundtrip?: string; ways?: number[]; trailing?: Member[]; stopBesideRoad?: boolean } = {},
): WorldMap => ({
    nodes: { 1: at(0), 2: at(1), 3: at(1, 1), 4: at(0, 1), 5: at(0.5), 6: at(0.5, -0.05), 101: at(0.5, -0.1), 102: at(1.1, 0.5), 103: at(0.5, 1.1) },
    nodeTags: {
        [stopBesideRoad ? 6 : 5]: { public_transport: "stop_position", bus: "yes", name: "South" },
        101: PLATFORM("South"),
        102: PLATFORM("East"),
        103: PLATFORM("North"),
    },
    ways: {
        10: { nodes: [1, 5, 2], tags: { ...ROAD, oneway: "yes" } },
        11: { nodes: [2, 3], tags: { ...ROAD, oneway: "yes" } },
        12: { nodes: [3, 4], tags: { ...ROAD, oneway: "yes" } },
        13: { nodes: [4, 1], tags: { ...ROAD, oneway: "yes" } },
    },
    relations: {
        1: {
            tags: { ...ROUTE_TAGS, roundtrip },
            members: [...stopMembers, ...ways.map((id): Member => ["way", id, ""]), ...trailing],
        },
    },
})
const stopMembersOf = (route: CalcRoute) => memberList(route).filter((m) => m.startsWith("node/"))
const unchanged = (route: Pick<CalcRoute, "warnings">) => route.warnings.some((w) => w.code === "unchanged")
// South at both ends, by its stop position and its platform
const SOUTH_AT_BOTH_ENDS: Member[] = [
    ["node", 5, "stop"],
    ["node", 101, "platform"],
    ["node", 102, "platform"],
    ["node", 103, "platform"],
    ["node", 5, "stop"],
    ["node", 101, "platform"],
]
const EACH_ONCE = SOUTH_AT_BOTH_ENDS.slice(0, 4)

test("a roundtrip relation that already lists a stop at both ends keeps it, right or wrong", async () => {
    // North at both ends, though the ways start at South. Relations like this
    // exist in OpenStreetMap, some on purpose and some by mistake, and the
    // member list cannot tell the two apart: such a relation stays as it is,
    // and the editor no longer makes one.
    const { engine, query } = await load(square([["node", 103, "platform"], ...EACH_ONCE]))
    const route = await engine.call("calc_route", { ...calcInput(1, query), stopWay: "13" })

    assert.deepEqual(stopMembersOf(route), ["node/103:platform", "node/5:stop", "node/101:platform", "node/102:platform", "node/103:platform"])
    assert.ok(unchanged(route), messages(route).join())
})

test("a roundtrip that lists its first stop at both ends keeps it there, by stop position or platform", async () => {
    let { engine, query } = await load(square(SOUTH_AT_BOTH_ENDS))
    let route = await engine.call("calc_route", { ...calcInput(1, query), stopWay: "13" })
    assert.deepEqual(stopMembersOf(route), ["node/5:stop", "node/101:platform", "node/102:platform", "node/103:platform", "node/5:stop", "node/101:platform"])
    assert.ok(unchanged(route), messages(route).join())

    // the stop position first and the platform of the same stop last: the
    // same stop at both ends, listed with both
    ;({ engine, query } = await load(square([...EACH_ONCE, ["node", 101, "platform"]])))
    route = await engine.call("calc_route", { ...calcInput(1, query), stopWay: "13" })
    assert.deepEqual(stopMembersOf(route), ["node/5:stop", "node/101:platform", "node/102:platform", "node/103:platform", "node/5:stop", "node/101:platform"])
})

test("a roundtrip lists each stop once when its first and last stop differ", async () => {
    // the relation has each stop once, and the path ends on another way than
    // it starts on: no stop is added at either end
    let { engine, query } = await load(square(EACH_ONCE))
    let route = await engine.call("calc_route", { ...calcInput(1, query), stopWay: "13" })
    assert.deepEqual(stopMembersOf(route), ["node/5:stop", "node/101:platform", "node/102:platform", "node/103:platform"])
    assert.ok(unchanged(route), messages(route).join())

    // the relation lists a stop at both ends that is now in the middle
    ;({ engine, query } = await load(
        square([
            ["node", 102, "platform"],
            ["node", 103, "platform"],
            ["node", 5, "stop"],
            ["node", 101, "platform"],
            ["node", 102, "platform"],
        ]),
    ))
    route = await engine.call("calc_route", { ...calcInput(1, query), stopWay: "13" })
    assert.deepEqual(stopMembersOf(route), ["node/5:stop", "node/101:platform", "node/102:platform", "node/103:platform"])
})

test("a roundtrip lists a stop at both ends only when its path comes back to where it starts", async () => {
    // South at both ends of the relation, but the route now ends after North
    const { engine, query } = await load(square(SOUTH_AT_BOTH_ENDS))
    const route = await engine.call("calc_route", calcInput(1, query, { deselect: new Set(["13"]), stopWay: "12" }))
    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    assert.deepEqual(stopMembersOf(route), ["node/5:stop", "node/101:platform", "node/102:platform", "node/103:platform"])
})

test("a stop position at one end and its platform at the other are not a stop listed at both ends", async () => {
    // nothing is listed twice: South's stop position comes last, after the ways
    const { engine, query } = await load(
        square(
            [
                ["node", 101, "platform"],
                ["node", 102, "platform"],
                ["node", 103, "platform"],
            ],
            { trailing: [["node", 5, "stop"]] },
        ),
    )
    const route = await engine.call("calc_route", { ...calcInput(1, query), stopWay: "13" })
    assert.deepEqual(route.latLngs[0], route.latLngs.at(-1))
    assert.deepEqual(stopMembersOf(route), ["node/5:stop", "node/101:platform", "node/102:platform", "node/103:platform"])
})

test("a stop listed at both ends by a stop position the route does not pass over is found by its platform", async () => {
    const { engine, query } = await load(
        square(
            [
                ["node", 6, "stop"],
                ["node", 101, "platform"],
                ["node", 102, "platform"],
                ["node", 103, "platform"],
                ["node", 6, "stop"],
                ["node", 101, "platform"],
            ],
            { stopBesideRoad: true },
        ),
    )
    assert.ok(query.busStops.some((c) => c.stop?.id === "6" && c.platform?.id === "101"))
    const route = await engine.call("calc_route", { ...calcInput(1, query), stopWay: "13" })
    // the route has the platform alone, and lists it at both ends
    assert.deepEqual(stopMembersOf(route), ["node/101:platform", "node/102:platform", "node/103:platform", "node/101:platform"])
})

test("a roundtrip whose path drives its first way again at the end lists its first stop at both ends", async () => {
    const { engine, query } = await load(square(EACH_ONCE))
    const route = await engine.call("calc_route", { ...calcInput(1, query), startWay: "10", stopWay: "10" })

    assert.deepEqual(wayIds(route), ["10", "11", "12", "13", "10"])
    assert.deepEqual(stopMembersOf(route), ["node/5:stop", "node/101:platform", "node/102:platform", "node/103:platform", "node/5:stop", "node/101:platform"])
    // the path ends at the far end of its first way, not where it started,
    // which the roundtrip warning still says
    assert.ok(messages(route).includes("The route is not a valid roundtrip"))
})

test("a relation whose ways start and end with one way keeps its first stop at both ends", async () => {
    // the path's end points differ, but it comes back along its first way
    const { engine, query } = await load(square(SOUTH_AT_BOTH_ENDS, { ways: [10, 11, 12, 13, 10] }))
    assert.equal(query.startWay.id, "10")
    assert.equal(query.stopWay.id, "10")
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "11", "12", "13", "10"])
    assert.notDeepEqual(route.latLngs[0], route.latLngs.at(-1))
    assert.deepEqual(stopMembersOf(route), ["node/5:stop", "node/101:platform", "node/102:platform", "node/103:platform", "node/5:stop", "node/101:platform"])
    assert.ok(unchanged(route), messages(route).join())
})

test("a path that drives its first way again decides which stop is at both ends", async () => {
    // the relation lists North at both ends, but the path starts along way 10
    // past South and drives way 10 again at its end
    const { engine, query } = await load(square([["node", 103, "platform"], ...EACH_ONCE], { ways: [10, 11, 12, 13, 10] }))
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "11", "12", "13", "10"])
    assert.deepEqual(stopMembersOf(route), ["node/5:stop", "node/101:platform", "node/102:platform", "node/103:platform", "node/5:stop", "node/101:platform"])
    assert.ok(!unchanged(route))
})

test("a route that is not a roundtrip never lists a stop at both ends", async () => {
    const { engine, query } = await load(square([["node", 103, "platform"], ...EACH_ONCE], { roundtrip: "no" }))
    const route = await engine.call("calc_route", { ...calcInput(1, query), startWay: "10", stopWay: "10" })
    assert.deepEqual(stopMembersOf(route), ["node/5:stop_entry_only", "node/101:platform_entry_only", "node/102:platform", "node/103:platform_exit_only"])
})

test("which roundtrip stop is listed at both ends, from the member list and the path", () => {
    // stops 1, 2, 3 as platforms; ways [id, travelled backwards], each a
    // straight line east from where the last one ends
    const route = (ways: [string, boolean][], stops = ["1", "2", "3"], { closed = false } = {}): BuiltRoute => {
        const latLngs: LatLng[] = ways.map((_, i): LatLng => [0, i])
        latLngs.push(closed ? [0, 0] : [0, ways.length])
        return {
            // TODO(ts-migration): cast to Stop, not checked
            busStops: stops.map((id) => ({ platform: { id, type: "node" } as Stop, stop: null })),
            // TODO(ts-migration): cast to RouteWay, not checked
            ways: ways.map(([id, reversed]) => ({ way: { id } as RouteWay, reversed_latLngs: reversed })),
            latLngs: latLngs,
            tags: { roundtrip: "yes" },
        }
    }
    const listed = (...ids: string[]) => ids.map((id) => ({ id, type: "node", role: "platform" }))
    const stops = (members: RelationMember[]) => members.filter((m) => m.type === "node").map((m) => m.id)
    const open: [string, boolean][] = [
        ["10", false],
        ["11", false],
    ]
    const again: [string, boolean][] = [
        ["10", false],
        ["11", false],
        ["10", false],
    ]
    const ring = route(open, ["1", "2", "3"], { closed: true })
    // by type and id, as route.ts stopsOnFirstWay gives them
    const onFirstWay = (ids: string[]) => ({ firstWayStopIds: new Set(ids.map((id) => `node/${id}`)) })

    // from the member list, on a path that ends where it starts
    assert.deepEqual(stops(buildMembers(ring, listed("3", "1", "2", "3"))), ["3", "1", "2", "3"])
    assert.deepEqual(stops(buildMembers(ring, listed("1", "2", "3", "1"))), ["1", "2", "3", "1"])
    // not on a path that ends elsewhere
    assert.deepEqual(stops(buildMembers(route(open), listed("3", "1", "2", "3"))), ["1", "2", "3"])
    // on a path that drives its first way again, also where the path alone
    // would not say so (two stops on that way)
    assert.deepEqual(stops(buildMembers(route(again), listed("1", "2", "3", "1"), onFirstWay(["1", "2"]))), ["1", "2", "3", "1"])

    // a relation with a single stop, or the stop of a single pair, does not
    // list it at both ends
    assert.deepEqual(stops(buildMembers(route(open, ["1", "2"], { closed: true }), listed("2"))), ["1", "2"])
    const paired = route(open, ["1", "2"], { closed: true })
    // TODO(ts-migration): cast to Stop, not checked; a value is asserted not to be null or undefined, not checked
    paired.busStops[1]!.stop = { id: "9", type: "node" } as Stop
    const pair = [
        { id: "9", type: "node", role: "stop" },
        { id: "2", type: "node", role: "platform" },
    ]
    assert.deepEqual(stops(buildMembers(paired, pair)), ["1", "9", "2"])
    // nor the stop position at one end and the platform at the other
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(stops(buildMembers(paired, [pair[0]!, ...listed("1"), pair[1]!])), ["1", "9", "2"])
    // the same id as another type is another object
    assert.deepEqual(stops(buildMembers(ring, [...listed("3", "1"), { id: "3", type: "way", role: "platform" }])), ["1", "2", "3"])
    // ways and other members do not count, only stops and platforms
    assert.deepEqual(stops(buildMembers(ring, [...listed("3", "1", "2", "3"), { id: "10", type: "way", role: "" }])), ["3", "1", "2", "3"])
    // the stop position the route left out of its pair, as it was given
    const reduced = route(open, ["1", "2", "3"], { closed: true })
    // TODO(ts-migration): cast to Stop, not checked
    const given = reduced.busStops.map((c, i) => (i === 0 ? { ...c, stop: { id: "9", type: "node" } as Stop } : c))
    const listedByStop = [{ id: "9", type: "node", role: "stop" }, ...listed("2", "3"), { id: "9", type: "node", role: "stop" }]
    assert.deepEqual(stops(buildMembers(reduced, listedByStop)), ["1", "2", "3"])
    assert.deepEqual(stops(buildMembers(reduced, listedByStop, { collections: given })), ["1", "2", "3", "1"])

    // the path drives its first way again, the same way round, past the first stop
    assert.deepEqual(stops(buildMembers(route(again), [], onFirstWay(["1"]))), ["1", "2", "3", "1"])
    // not when the first stop is not on that way
    assert.deepEqual(stops(buildMembers(route(again), [], onFirstWay([]))), ["1", "2", "3"])
    // nor when the way is driven the other way round at the end
    const back: [string, boolean][] = [
        ["10", false],
        ["11", false],
        ["10", true],
    ]
    assert.deepEqual(stops(buildMembers(route(back), [], onFirstWay(["1"]))), ["1", "2", "3"])
    // nor with two stops on that way: which one the route starts and ends at is not clear
    assert.deepEqual(stops(buildMembers(route(again), [], onFirstWay(["1", "2"]))), ["1", "2", "3"])
    // a single way is not driven again
    assert.deepEqual(stops(buildMembers(route([["10", false]]), [], onFirstWay(["1"]))), ["1", "2", "3"])
    // where the path drives its first way again, it says which stop is at
    // both ends: the last stop listed at both ends is not kept there
    assert.deepEqual(stops(buildMembers(route(again), listed("3", "1", "2", "3"), onFirstWay(["1"]))), ["1", "2", "3", "1"])
    assert.deepEqual(stops(buildMembers(route(again), listed("3", "1", "2", "3"), onFirstWay(["1", "2"]))), ["1", "2", "3"])
})

// ---------- stop roles (https://github.com/watmildon/humPTy-osm/issues/26) ----------

// The street with two more platforms: 100 before 101, and 11 between 102 and
// 103 (node 11, as there is a way 11).
const streetWithMore = (members: Member[], tags = ROUTE_TAGS) =>
    street({
        nodes: { ...NODES, 100: at(0.5, -0.1), 11: at(2.5, -0.1) },
        nodeTags: { ...STOPS, 100: PLATFORM("Zeroth"), 11: PLATFORM("Middle") },
        relations: { 1: { tags, members: [...members, ["way", 10, ""], ["way", 11, ""], ["way", 12, ""]] } },
    })
const collectionOf = (query: MethodResult<"query">, id: string): RouteStop | undefined => query.busStops.find((c) => c.platform?.id === id || c.stop?.id === id)
const select = (query: MethodResult<"query">, ...ids: string[]) => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    for (const id of ids) collectionOf(query, id)!.platform!.member = true
}

test("a stop that was first loses its automatic entry only when a stop is added before it", async () => {
    // the first example of the issue
    const { engine, query } = await load(
        streetWithMore([
            ["node", 101, "platform_entry_only"],
            ["node", 102, "platform"],
            ["node", 103, "platform_exit_only"],
        ]),
    )
    select(query, "100")
    const route = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(stopMembersOf(route), ["node/100:platform_entry_only", "node/101:platform", "node/102:platform", "node/103:platform_exit_only"])
})

test("a stop that was last loses its automatic exit only when a stop is added after it", async () => {
    const { engine, query } = await load(
        streetWithMore([
            ["node", 101, "platform_entry_only"],
            ["node", 102, "platform_exit_only"],
        ]),
    )
    select(query, "103")
    const route = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(stopMembersOf(route), ["node/101:platform_entry_only", "node/102:platform", "node/103:platform_exit_only"])
})

test("a way does not take the role of a node with the same number", async () => {
    // the second example of the issue: platform node 11 listed after way 11
    const { engine, query } = await load(
        street({
            nodes: { ...NODES, 11: at(2.5, -0.1) },
            nodeTags: { ...STOPS, 11: PLATFORM("Middle") },
            relations: {
                1: {
                    tags: ROUTE_TAGS,
                    members: [
                        ["node", 101, "platform_entry_only"],
                        ["node", 103, "platform_exit_only"],
                        ["way", 10, ""],
                        ["way", 11, ""],
                        ["way", 12, ""],
                        ["node", 11, "platform"],
                    ],
                },
            },
        }),
    )
    const route = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(memberList(route), [
        "node/101:platform_entry_only",
        "node/11:platform",
        "node/103:platform_exit_only",
        "way/10:",
        "way/11:",
        "way/12:",
    ])
})

test("a node does not take the role of a way with the same number", () => {
    const route = {
        busStops: ["1", "7", "3"].map((id) => ({ platform: { id, type: "node" }, stop: null })),
        ways: [{ way: { id: "7" } }],
        tags: {},
    }
    // TODO(ts-migration): cast to unknown as BuiltRoute, not checked
    const members = buildMembers(route as unknown as BuiltRoute, [
        { id: "7", type: "node", role: "platform" },
        { id: "7", type: "way", role: "platform_exit_only" },
    ])
    assert.deepEqual(
        members.map((m) => `${m.type}/${m.id}:${m.role}`),
        ["node/1:platform_entry_only", "node/7:platform", "node/3:platform_exit_only", "way/7:platform_exit_only"],
    )
})

test("the relation's first and last stop include the stop position and platform the automatic role was written on", () => {
    // Stops as the engine has them, each alone (stop positions 1 and 3 not
    // paired with a platform), along a line east; `near` puts one 20 m from
    // the one before it, the others are about 90 m apart.
    const route = (...stops: [type: string, id: string, near?: boolean][]) => {
        let east = 0
        const collections = stops.map(([type, id, near]) => {
            east += near ? 0.00027 : 0.0012
            // TODO(ts-migration): cast to Stop, not checked
            const element = { id, type: "node", latLng: [47.6, -122.4 + east] } as Stop
            return type === "stop" ? { platform: null, stop: element } : { platform: element, stop: null }
        })
        // TODO(ts-migration): cast to BuiltRoute["ways"], not checked
        return { route: { busStops: collections, ways: [{ way: { id: "10" } }] as BuiltRoute["ways"], tags: {} }, collections }
    }
    const listed = (...members: [id: string, role: string][]) => members.map(([id, role]) => ({ id, type: "node", role }))
    const roles = ({ route, collections }: { route: Omit<BuiltRoute, "latLngs">; collections: RouteStop[] }, relation: RelationMember[]) =>
        // TODO(ts-migration): cast to BuiltRoute, not checked
        buildMembers(route as BuiltRoute, relation, { collections })
            .filter((m) => m.type === "node")
            .map((m) => `${m.id}:${m.role}`)

    // a stop added before a stop position and its platform close together,
    // unpaired: both lose the automatic entry only
    assert.deepEqual(
        roles(
            route(["platform", "100"], ["stop", "1"], ["platform", "101", true], ["platform", "102"], ["platform", "103"]),
            listed(["1", "stop_entry_only"], ["101", "platform_entry_only"], ["102", "platform"], ["103", "platform_exit_only"]),
        ),
        ["100:platform_entry_only", "1:stop", "101:platform", "102:platform", "103:platform_exit_only"],
    )
    // the same with the platform listed first
    assert.deepEqual(
        roles(
            route(["platform", "100"], ["platform", "101"], ["stop", "1", true], ["platform", "102"], ["platform", "103"]),
            listed(["101", "platform_entry_only"], ["1", "stop_entry_only"], ["102", "platform"], ["103", "platform_exit_only"]),
        ),
        ["100:platform_entry_only", "101:platform", "1:stop", "102:platform", "103:platform_exit_only"],
    )
    // a stop added after them, at the end
    assert.deepEqual(
        roles(
            route(["platform", "101"], ["platform", "102"], ["stop", "3"], ["platform", "103", true], ["platform", "104"]),
            listed(["101", "platform_entry_only"], ["102", "platform"], ["3", "stop_exit_only"], ["103", "platform_exit_only"]),
        ),
        ["101:platform_entry_only", "102:platform", "3:stop", "103:platform", "104:platform_exit_only"],
    )

    // Far apart, they are two stops, and the second one's entry only (or the
    // last but one's exit only) is the mapper's: nothing edited, nothing changes.
    const first = route(["stop", "1"], ["platform", "102"], ["platform", "103"], ["platform", "104"])
    const atStart = listed(["1", "stop_entry_only"], ["102", "platform_entry_only"], ["103", "platform"], ["104", "platform_exit_only"])
    assert.deepEqual(roles(first, atStart), ["1:stop_entry_only", "102:platform_entry_only", "103:platform", "104:platform_exit_only"])
    const last = route(["platform", "101"], ["platform", "102"], ["stop", "3"], ["platform", "104"])
    const atEnd = listed(["101", "platform_entry_only"], ["102", "platform"], ["3", "stop_exit_only"], ["104", "platform_exit_only"])
    assert.deepEqual(roles(last, atEnd), ["101:platform_entry_only", "102:platform", "3:stop_exit_only", "104:platform_exit_only"])
    // close together, but where they are is not known: not one stop
    const unknown = route(["platform", "100"], ["stop", "1"], ["platform", "101", true], ["platform", "102"])
    unknown.collections = []
    assert.deepEqual(
        roles(unknown, listed(["1", "stop_entry_only"], ["101", "platform_entry_only"], ["102", "platform_exit_only"])),
        ["100:platform_entry_only", "1:stop", "101:platform_entry_only", "102:platform_exit_only"],
    )
    // two platforms in a row are two stops
    assert.deepEqual(
        roles(
            route(["platform", "100"], ["platform", "101"], ["platform", "102", true], ["platform", "103"]),
            listed(["101", "platform_entry_only"], ["102", "platform_entry_only"], ["103", "platform_exit_only"]),
        ),
        ["100:platform_entry_only", "101:platform", "102:platform_entry_only", "103:platform_exit_only"],
    )
})

test("an unedited relation whose second stop is entry only by the mapper's choice is unchanged", async () => {
    // stop position node 2 first, platform 102 second, about 270 m apart,
    // both entry only
    const { engine, query } = await load(
        street({
            nodeTags: { ...STOPS, 2: { public_transport: "stop_position", bus: "yes", name: "Zeroth" } },
            relations: {
                1: {
                    tags: ROUTE_TAGS,
                    members: [
                        ["node", 2, "stop_entry_only"],
                        ["node", 102, "platform_entry_only"],
                        ["node", 103, "platform_exit_only"],
                        ["way", 10, ""],
                        ["way", 11, ""],
                        ["way", 12, ""],
                    ],
                },
            },
        }),
    )
    const route = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(stopMembersOf(route), ["node/2:stop_entry_only", "node/102:platform_entry_only", "node/103:platform_exit_only"])
    assert.ok(unchanged(route), messages(route).join())
})

test("entry only and exit only on a stop in the middle are the mapper's, and stay", async () => {
    const { engine, query } = await load(
        streetWithMore([
            ["node", 100, "platform_entry_only"],
            ["node", 101, "platform_exit_only"],
            ["node", 11, "platform_entry_only"],
            ["node", 103, "platform_exit_only"],
        ]),
    )
    const route = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(stopMembersOf(route), ["node/100:platform_entry_only", "node/101:platform_exit_only", "node/11:platform_entry_only", "node/103:platform_exit_only"])
    assert.ok(unchanged(route), messages(route).join())

    // and when another stop comes before them, too
    const more = await load(
        streetWithMore([
            ["node", 101, "platform_entry_only"],
            ["node", 102, "platform_exit_only"],
            ["node", 103, "platform_exit_only"],
        ]),
    )
    select(more.query, "100")
    const after = await more.engine.call("calc_route", calcInput(1, more.query))
    assert.deepEqual(stopMembersOf(after), ["node/100:platform_entry_only", "node/101:platform", "node/102:platform_exit_only", "node/103:platform_exit_only"])
})

test("on a roundtrip, entry only and exit only stay where the relation has them, in the middle and at the ends", async () => {
    let { engine, query } = await load(
        square([
            ["node", 5, "stop"],
            ["node", 101, "platform"],
            ["node", 102, "platform_exit_only"],
            ["node", 103, "platform"],
        ]),
    )
    let route = await engine.call("calc_route", { ...calcInput(1, query), stopWay: "13" })
    assert.deepEqual(stopMembersOf(route), ["node/5:stop", "node/101:platform", "node/102:platform_exit_only", "node/103:platform"])
    assert.ok(unchanged(route), messages(route).join())

    // on the relation's first and last stop too: nothing says they were not meant
    ;({ engine, query } = await load(
        square([
            ["node", 5, "stop_entry_only"],
            ["node", 101, "platform_entry_only"],
            ["node", 102, "platform_entry_only"],
            ["node", 103, "platform_exit_only"],
        ]),
    ))
    route = await engine.call("calc_route", { ...calcInput(1, query), stopWay: "13" })
    assert.deepEqual(stopMembersOf(route), ["node/5:stop_entry_only", "node/101:platform_entry_only", "node/102:platform_entry_only", "node/103:platform_exit_only"])
    assert.ok(unchanged(route), messages(route).join())
})

test("a roundtrip keeps the entry only and exit only of a stop listed at both ends, each where it is listed", async () => {
    // a terminus: entry only where the route starts, exit only where it ends
    const terminus: Member[] = [
        ["node", 5, "stop_entry_only"],
        ["node", 101, "platform_entry_only"],
        ["node", 102, "platform"],
        ["node", 103, "platform"],
        ["node", 5, "stop_exit_only"],
        ["node", 101, "platform_exit_only"],
    ]
    const { engine, query } = await load(square(terminus))
    const route = await engine.call("calc_route", { ...calcInput(1, query), stopWay: "13" })
    assert.deepEqual(stopMembersOf(route), [
        "node/5:stop_entry_only",
        "node/101:platform_entry_only",
        "node/102:platform",
        "node/103:platform",
        "node/5:stop_exit_only",
        "node/101:platform_exit_only",
    ])
    assert.ok(unchanged(route), messages(route).join())
})

test("entry only and exit only on a roundtrip: kept where the relation has them, never added", () => {
    // stops as platforms, in the order the route reaches them; ways [id,
    // travelled backwards]; `closed`: the path ends at the point it starts from
    const route = (
        stops: string[],
        { ways = ["10", "11"], closed = true, pairs = {}, choices = {} }: { ways?: string[]; closed?: boolean; pairs?: Record<string, string>; choices?: Record<string, string> } = {},
    ): BuiltRoute => ({
        busStops: stops.map((id) => ({
            // TODO(ts-migration): cast to Stop, not checked
            platform: { id, type: "node" } as Stop,
            // TODO(ts-migration): cast to Stop, not checked
            stop: pairs[id] ? ({ id: pairs[id], type: "node" } as Stop) : null,
            ...(choices[id] ? { entryExit: choices[id] } : {}),
        })),
        // TODO(ts-migration): cast to RouteWay, not checked
        ways: ways.map((id) => ({ way: { id } as RouteWay, reversed_latLngs: false })),
        latLngs: [...ways.map((_, i): LatLng => [0, i]), closed ? [0, 0] : [0, ways.length]],
        tags: { roundtrip: "yes" },
    })
    // TODO(ts-migration): cast to [string, string], not checked
    const listed = (...members: string[]) => members.map((member) => member.split(":") as [string, string]).map(([id, role]) => ({ id, type: "node", role }))
    const roles = (route: BuiltRoute, relation: RelationMember[], options?: Parameters<typeof buildMembers>[2]) =>
        buildMembers(route, relation, options)
            .filter((m) => m.type === "node")
            .map((m) => `${m.id}:${m.role}`)
    const ring = route(["1", "2", "3"])
    const same = (members: string[]) => assert.deepEqual(roles(ring, listed(...members)), members)

    // a stop listed at both ends: each listing keeps its own role
    same(["1:platform_entry_only", "2:platform", "3:platform", "1:platform_exit_only"])
    same(["3:platform_entry_only", "1:platform", "2:platform", "3:platform_exit_only"])
    // also the other way round, or on one of them only: nothing says which was meant
    same(["1:platform_exit_only", "2:platform", "3:platform", "1:platform_entry_only"])
    same(["1:platform", "2:platform", "3:platform", "1:platform_exit_only"])
    // with its stop position
    const paired = route(["1", "2", "3"], { pairs: { 1: "9" } })
    const terminus = ["9:stop_entry_only", "1:platform_entry_only", "2:platform", "3:platform", "9:stop_exit_only", "1:platform_exit_only"]
    assert.deepEqual(roles(paired, listed(...terminus)), terminus)
    // the platform is listed once and is added at the end: plain there, as
    // its entry only is of the front
    assert.deepEqual(roles(paired, listed(...terminus.slice(0, 5))), [...terminus.slice(0, 5), "1:platform"])

    // every stop once: the first keeps its entry only and the last its exit only
    same(["1:platform_entry_only", "2:platform", "3:platform_exit_only"])
    // none is added
    same(["1:platform", "2:platform", "3:platform"])
    // they go from a stop that is no longer at that end
    assert.deepEqual(roles(route(["2", "1", "3"]), listed("1:platform_entry_only", "2:platform", "3:platform_exit_only")), ["2:platform", "1:platform", "3:platform_exit_only"])
    assert.deepEqual(roles(route(["1", "3", "2"]), listed("1:platform_entry_only", "2:platform", "3:platform_exit_only")), ["1:platform_entry_only", "3:platform", "2:platform"])

    // the path drives its first way again, and the first stop is listed again
    // at the end: the new listing is plain, and the stop before it is no
    // longer the last
    const again = route(["1", "2", "3"], { ways: ["10", "11", "10"], closed: false })
    assert.deepEqual(roles(again, listed("1:platform_entry_only", "2:platform", "3:platform_exit_only"), { firstWayStopIds: new Set(["node/1"]) }), [
        "1:platform_entry_only",
        "2:platform",
        "3:platform",
        "1:platform",
    ])

    // the route no longer comes back, so the stop is listed once: at the
    // front, with the role of the relation's first listing
    assert.deepEqual(roles(route(["1", "2", "3"], { closed: false }), listed("1:platform_entry_only", "2:platform", "3:platform", "1:platform_exit_only")), [
        "1:platform_entry_only",
        "2:platform",
        "3:platform",
    ])

    // the platform is listed only at the end, and is added at the front: plain there
    assert.deepEqual(roles(paired, listed("9:stop_entry_only", "2:platform", "3:platform", "9:stop_exit_only", "1:platform_exit_only")), [
        "9:stop_entry_only",
        "1:platform",
        "2:platform",
        "3:platform",
        "9:stop_exit_only",
        "1:platform_exit_only",
    ])
    // a stop that was listed at both ends and is now in the middle loses both
    for (const terminusRoles of [
        ["1:platform_entry_only", "1:platform_exit_only"],
        ["1:platform_exit_only", "1:platform_entry_only"],
        ["1:platform_entry_only", "1:platform_entry_only"],
    ])
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.deepEqual(roles(route(["2", "1", "3"]), listed(terminusRoles[0]!, "2:platform", "3:platform", terminusRoles[1]!)), ["2:platform", "1:platform", "3:platform"])
    // a route with that stop alone
    assert.deepEqual(roles(route(["1"]), listed("1:platform_entry_only", "2:platform", "1:platform_exit_only")), ["1:platform_entry_only", "1:platform_exit_only"])
    // only listings as a stop position or platform are read, and each as what it is
    const blank = { id: "1", type: "node", role: "" }
    assert.deepEqual(roles(ring, [blank, ...listed("1:platform_entry_only", "2:platform", "3:platform")]), ["1:platform_entry_only", "2:platform", "3:platform"])
    assert.deepEqual(roles(ring, [...listed("1:platform_entry_only", "2:platform", "3:platform", "1:platform_exit_only"), blank]), [
        "1:platform_entry_only",
        "2:platform",
        "3:platform",
        "1:platform_exit_only",
    ])
    assert.deepEqual(roles(ring, listed("1:stop_exit_only", "1:platform_entry_only", "2:platform", "3:platform")), ["1:platform_entry_only", "2:platform", "3:platform"])

    // a choice made in the editor is for the stop: both listings get it
    for (const [choice, role] of [
        ["entry_and_exit", "platform"],
        ["entry_only", "platform_entry_only"],
        ["exit_only", "platform_exit_only"],
    ]) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const chosen = route(["1", "2", "3"], { choices: { 1: choice! } })
        assert.deepEqual(roles(chosen, listed("1:platform_entry_only", "2:platform", "3:platform", "1:platform_exit_only")), [`1:${role}`, "2:platform", "3:platform", `1:${role}`])
    }
})

test("a route that is not a roundtrip reads a stop the relation lists twice as before", () => {
    const route = (stops: string[]): BuiltRoute => ({
        // TODO(ts-migration): cast to Stop, not checked
        busStops: stops.map((id) => ({ platform: { id, type: "node" } as Stop, stop: null })),
        // TODO(ts-migration): cast to RouteWay, not checked
        ways: [{ way: { id: "10" } as RouteWay, reversed_latLngs: false }],
        latLngs: [
            [0, 0],
            [0, 1],
        ],
        tags: {},
    })
    // TODO(ts-migration): cast to [string, string], not checked
    const listed = (...members: string[]) => members.map((member) => member.split(/:(.*)/) as [string, string]).map(([id, role]) => ({ id, type: "node", role }))
    const roles = (route: BuiltRoute, relation: RelationMember[]) =>
        buildMembers(route, relation)
            .filter((m) => m.type === "node")
            .map((m) => `${m.id}:${m.role}`)

    // listed at both ends: once in the route, with the automatic role of its place
    const twice = listed("1:platform_entry_only", "2:platform", "3:platform", "1:platform_exit_only")
    assert.deepEqual(roles(route(["1", "2", "3"]), twice), ["1:platform_entry_only", "2:platform", "3:platform_exit_only"])
    assert.deepEqual(roles(route(["2", "3", "1"]), twice), ["2:platform_entry_only", "3:platform", "1:platform_exit_only"])
    // in the middle it loses the roles of the ends, whichever listing has which
    assert.deepEqual(roles(route(["2", "1", "3"]), twice), ["2:platform_entry_only", "1:platform", "3:platform_exit_only"])
    assert.deepEqual(roles(route(["2", "1", "3"]), listed("1:platform_entry_only", "2:platform", "3:platform", "1:platform_entry_only")), [
        "2:platform_entry_only",
        "1:platform",
        "3:platform_exit_only",
    ])
    // at the front, the role of the first listing is the one that is kept
    assert.deepEqual(roles(route(["1", "2", "3"]), listed("1:platform_entry_only:a", "2:platform", "3:platform", "1:platform")), [
        "1:platform_entry_only:a",
        "2:platform",
        "3:platform_exit_only",
    ])
})

test("the choice made in the editor overrides the rest, for the stop position and the platform alike", async () => {
    const { engine, query } = await load(
        streetWithMore([
            ["node", 101, "platform_entry_only"],
            ["node", 102, "platform_exit_only"],
            ["node", 103, "platform_exit_only"],
        ]),
    )
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    collectionOf(query, "101")!.entryExit = "entry_and_exit"
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    collectionOf(query, "102")!.entryExit = "entry_only"
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    collectionOf(query, "103")!.entryExit = "entry_only"
    let route = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(stopMembersOf(route), ["node/101:platform", "node/102:platform_entry_only", "node/103:platform_entry_only"])

    // an unknown choice is no choice
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    collectionOf(query, "102")!.entryExit = "sometimes"
    route = await engine.call("calc_route", calcInput(1, query))
    assert.equal(stopMembersOf(route)[1], "node/102:platform_exit_only")

    // a pair, on a roundtrip that lists it at both ends: both, at both ends
    const loop = await load(square(SOUTH_AT_BOTH_ENDS))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    collectionOf(loop.query, "101")!.entryExit = "exit_only"
    route = await loop.engine.call("calc_route", { ...calcInput(1, loop.query), stopWay: "13" })
    assert.deepEqual(stopMembersOf(route), [
        "node/5:stop_exit_only",
        "node/101:platform_exit_only",
        "node/102:platform",
        "node/103:platform",
        "node/5:stop_exit_only",
        "node/101:platform_exit_only",
    ])
})

test("a turning circle lets the route turn around", async () => {
    // out along the street to a turning circle at node 3, and back
    const { engine, query } = await load({
        nodes: { 1: at(0), 2: at(1), 3: at(2), 101: at(1.5, -0.1), 102: at(0.5, 0.1) },
        nodeTags: { 3: { highway: "turning_circle" }, 101: PLATFORM("Out"), 102: PLATFORM("Back") },
        ways: { 10: { nodes: [1, 2], tags: ROAD }, 11: { nodes: [2, 3], tags: ROAD } },
        relations: { 1: { tags: ROUTE_TAGS, members: [["node", 101, "platform"], ["node", 102, "platform"], ["way", 10, ""], ["way", 11, ""]] } },
    })
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(query.ways["11"]!.turn_in_place_end, true)
    const route = await engine.call("calc_route", { ...calcInput(1, query), startWay: "10", stopWay: "10" })

    // way 11 is driven to its end and back, and listed out and back
    assert.deepEqual(wayIds(route), ["10", "11", "11", "10"])
    assert.deepEqual(
        route.ways.map((w) => w.reversed_latLngs),
        [false, false, true, true],
    )
    assert.deepEqual(memberList(route).slice(-4), ["way/10:", "way/11:", "way/11:", "way/10:"])
    // each platform is passed on its own side of the street
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        route.busStops.map((c) => c.platform!.name),
        ["Out", "Back"],
    )
})

// https://github.com/watmildon/humPTy-osm/issues/18
test("a split way out to a turning circle is listed out and back", async () => {
    // 10 along 1-2, then way 20 along 2-3-4 to a turning circle at 4; a side
    // street at 3 cuts 20 into two pieces
    const { engine, query } = await load({
        nodes: { 1: at(0), 2: at(1), 3: at(2), 4: at(3), 5: at(2, 1), 101: at(1.5, -0.1), 102: at(0.5, 0.1) },
        nodeTags: { 4: { highway: "turning_circle" }, 101: PLATFORM("Out"), 102: PLATFORM("Back") },
        ways: { 10: { nodes: [1, 2], tags: ROAD }, 20: { nodes: [2, 3, 4], tags: ROAD }, 13: { nodes: [3, 5], tags: ROAD } },
        relations: { 1: { tags: ROUTE_TAGS, members: [["node", 101, "platform"], ["node", 102, "platform"], ["way", 10, ""], ["way", 20, ""]] } },
    })
    const route = await engine.call("calc_route", { ...calcInput(1, query), startWay: "10", stopWay: "10" })

    assert.deepEqual(wayIds(route), ["10", "20_1_2", "20_2_2", "20_2_2", "20_1_2", "10"])
    assert.deepEqual(
        route.ways.map((w) => w.reversed_latLngs),
        [false, false, false, true, true, true],
    )
    // the whole of way 20 each time
    assert.deepEqual(memberList(route).slice(-4), ["way/10:", "way/20:", "way/20:", "way/10:"])
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        route.busStops.map((c) => c.platform!.name),
        ["Out", "Back"],
    )
})

// https://github.com/watmildon/humPTy-osm/issues/37 and https://github.com/watmildon/humPTy-osm/issues/14
test("pieces a route drives on in one go are one member, the way itself when that is all of it", () => {
    // "<": the piece is driven backwards
    const members = (...ids: string[]) =>
        // TODO(ts-migration): cast to RouteWay, not checked
        buildMembers({ busStops: [], ways: ids.map((id) => ({ way: { id: id.replace("<", "") } as RouteWay, reversed_latLngs: id.endsWith("<") })), tags: {} } as unknown as BuiltRoute, []).map((m) => m.id)
    // all the pieces, forwards or backwards: the way
    assert.deepEqual(members("10", "20_1_2", "20_2_2", "10"), ["10", "20", "10"])
    assert.deepEqual(members("10", "20_2_2<", "20_1_2<", "10"), ["10", "20", "10"])
    assert.deepEqual(members("20_1_3", "20_2_3", "20_3_3"), ["20"])
    // out along one piece and back: that piece twice, not the way
    assert.deepEqual(members("10", "20_1_2", "20_1_2<", "10"), ["10", "20_1_2", "20_1_2", "10"])
    // some of the pieces: joined into one, the way cut once
    assert.deepEqual(members("20_1_3", "20_2_3"), ["20_1_2"])
    // the next piece by number driven the other way, as round the loop of a
    // way that meets itself: they follow on along the route, not along the way
    assert.deepEqual(members("30", "20_2_3<", "20_3_3<", "30"), ["30", "20_2_3", "20_3_3", "30"])
    assert.deepEqual(members("30", "20_3_3", "20_2_3", "30"), ["30", "20_3_3", "20_2_3", "30"])
    // a way used once whole and once in part keeps its pieces everywhere
    assert.deepEqual(members("20_1_2", "20_2_2", "20_2_2<"), ["20_1_2", "20_2_2", "20_2_2"])
})

// https://github.com/watmildon/humPTy-osm/issues/66
// The street, with a stop of the route at the far end of the side street south
// from node 3, where nothing is mapped: a bus drives down to it, turns round
// and comes back up.
const withStopDownTheSideStreet = (wayMembers: number[]) => {
    const definition = street()
    definition.nodes[104] = at(2.1, -0.9)
    definition.nodeTags = { ...STOPS, 104: PLATFORM("Down the side street") }
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.relations[1]!.members = [
        ...[101, 104, 102, 103].map((id): Member => ["node", id, "platform"]),
        ...wayMembers.map((id): Member => ["way", id, ""]),
    ]
    return definition
}
const isHigh = (warning: { severity: number }) => warning.severity === 1

test("a way the relation lists twice in a row is driven out and back", async () => {
    const { engine, query } = await load(withStopDownTheSideStreet([10, 13, 13, 11, 12]))
    // the route turns round at the end of way 13 that way 10 does not touch
    assert.deepEqual(query.turnNodes, [7])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(query.ways["13"]!.turn_in_place_end, false, "the map has nothing there")

    const route = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(wayIds(route), ["10", "13", "13", "11", "12"])
    assert.deepEqual(
        route.ways.map((w) => w.reversed_latLngs),
        [false, false, true, false, false],
    )
    assert.deepEqual(memberList(route).slice(-5), ["way/10:", "way/13:", "way/13:", "way/11:", "way/12:"])
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        route.busStops.map((c) => c.platform!.name),
        ["First", "Down the side street", "Second", "Third"],
    )
    assert.deepEqual(route.warnings.filter(isHigh), [])
    assert.ok(!route.warnings.some((w) => w.code === "doubled_back"))
})

test("without a turn-round point the route does not double back", async () => {
    const { engine, query } = await load(withStopDownTheSideStreet([10, 13, 13, 11, 12]))
    // the user took the point away
    const route = await engine.call("calc_route", { ...calcInput(1, query), turnNodes: [] })

    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(route.warnings.find((w) => w.code === "ways_not_used")!.extra, ["13"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(route.warnings.find((w) => w.code === "stops_not_reached")!.extra, ["node/104"])
})

test("a turn-round point the user marks lets the route double back", async () => {
    // the side street is listed once: nothing says where the route turns
    const { engine, query } = await load(withStopDownTheSideStreet([10, 13, 11, 12]))
    assert.deepEqual(query.turnNodes, [])
    let route = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    assert.deepEqual(route.warnings.filter(isHigh).map((w) => w.code), ["ways_not_used", "stops_not_reached"])

    route = await engine.call("calc_route", { ...calcInput(1, query), turnNodes: [7] })
    assert.deepEqual(wayIds(route), ["10", "13", "13", "11", "12"])
    assert.deepEqual(memberList(route).slice(-5), ["way/10:", "way/13:", "way/13:", "way/11:", "way/12:"])
    assert.deepEqual(route.warnings.filter(isHigh), [])

    // the ways given are left as they were
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(query.ways["13"]!.turn_in_place_end, false)
})

test("a turn-round point can be at a junction", async () => {
    // the side street goes on south beyond node 7, and another street crosses there
    const definition = withStopDownTheSideStreet([10, 13, 11, 12])
    definition.nodes = { ...definition.nodes, 20: at(2, -2), 21: at(1, -1) }
    Object.assign(definition.ways, { 20: { nodes: [7, 20], tags: ROAD }, 21: { nodes: [21, 7], tags: ROAD } })
    const { engine, query } = await load(definition)

    const route = await engine.call("calc_route", { ...calcInput(1, query), turnNodes: [7] })
    assert.deepEqual(wayIds(route), ["10", "13", "13", "11", "12"])
    assert.deepEqual(route.warnings.filter(isHigh), [])
})

test("a turn-round point does nothing on a one-way way, or where the route has no need to turn", async () => {
    // the side street is one-way down: the route cannot come back up it
    const definition = withStopDownTheSideStreet([10, 13, 11, 12])
    definition.ways[13] = { nodes: [3, 7], tags: { ...ROAD, oneway: "yes" } }
    const oneWay = await load(definition)
    let route = await oneWay.engine.call("calc_route", { ...calcInput(1, oneWay.query), turnNodes: [7] })
    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    assert.ok(messages(route).includes("Some ways are not used"))

    // points along the street: turning there takes in nothing more
    const plain = await load(street())
    route = await plain.engine.call("calc_route", { ...calcInput(1, plain.query), turnNodes: [3, 4, 6, 999] })
    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    assert.deepEqual(messages(route), ["The route is unchanged"])
})

test("a marked turn taken for no stop is reported like any other", async () => {
    // the side street is on the route, with no stop down it
    const definition = street()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.relations[1]!.members.splice(4, 0, ["way", 13, ""], ["way", 13, ""])
    const { engine, query } = await load(definition)
    assert.deepEqual(query.turnNodes, [7])
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "13", "13", "11", "12"])
    assert.deepEqual(
        route.warnings.filter((w) => w.code === "doubled_back").map((w) => w.extra),
        [["13"]],
    )
})

test("the turn-round points a member list says", () => {
    // pieces by id, as loaded: way 20 is cut at node 3
    const pieces = { 10: [1, 2], "20_1_2": [2, 3], "20_2_2": [3, 4], 30: [4, 5], 40: [6, 7, 8, 6], 50: [8, 9] }
    const ways = new Map(Object.entries(pieces).map(([id, nodes]) => [id, { id, nodes }]))
    const idMap = new Map([
        [10, ["10"]],
        [20, ["20_1_2", "20_2_2"]],
        [30, ["30"]],
        [40, ["40"]],
        [50, ["50"]],
    ])
    // TODO(ts-migration): cast to OsmRelation, not checked
    const turns = (refs: number[], role = "") => relationTurnNodes({ members: refs.map((ref) => ({ type: "way", ref, role })) } as OsmRelation, ways, idMap)

    // out along 10 and 20 and back: at the end of the whole way 20, not of a piece
    assert.deepEqual(turns([10, 20, 20, 10]), [4])
    // at the start of the list, by the way after the pair
    assert.deepEqual(turns([20, 20, 10]), [4])
    assert.deepEqual(turns([20, 20, 30]), [2])
    // and at both ends of a route that shuttles
    assert.deepEqual(turns([10, 10, 20, 30, 30]), [1, 5])
    // three in a row are one turn, and a point is listed once
    assert.deepEqual(turns([10, 20, 20, 20, 10]), [4])
    assert.deepEqual(turns([10, 20, 20, 10, 20, 20, 10]), [4])
    // ways with a role that is not a road's (a platform mapped as a way) are not looked at
    assert.deepEqual(turns([10, 20, 20, 10], "platform"), [])

    // nothing says which end: listed once or not in a row, on its own, a
    // closed way, a neighbour that does not touch it or is not loaded
    assert.deepEqual(turns([10, 20, 30]), [])
    assert.deepEqual(turns([20, 10, 20]), [])
    assert.deepEqual(turns([20, 20]), [])
    assert.deepEqual(turns([50, 40, 40, 50]), [])
    assert.deepEqual(turns([10, 30, 30, 10]), [])
    assert.deepEqual(turns([99, 20, 20, 99]), [])
    // nor where the way itself is not loaded
    assert.deepEqual(turns([10, 99, 99, 10]), [])
})

test("a piece that ends at a turn-round point can be turned on there", () => {
    const way = { id: "1", nodes: [1, 2, 3], turn_in_place_start: false, turn_in_place_end: false }
    assert.deepEqual(withTurnNodes(way, new Set([3])), { ...way, turn_in_place_end: true })
    assert.deepEqual(withTurnNodes(way, new Set([1, 3])), { ...way, turn_in_place_start: true, turn_in_place_end: true })
    // not along it, and the piece itself is left as it is
    assert.equal(withTurnNodes(way, new Set([2])), way)
    assert.equal(withTurnNodes(way, new Set()), way)
    assert.equal(way.turn_in_place_end, false)
    // a turning circle of the map stays one
    const circle = { ...way, turn_in_place_end: true }
    assert.equal(withTurnNodes(circle, new Set([3])), circle)
    assert.deepEqual(withTurnNodes(circle, new Set([1])), { ...circle, turn_in_place_start: true })
})

// The same street with a turning circle, in London: traffic keeps to the left,
// so a bus going east serves the stops on the north side.
test("where traffic keeps to the left, stops are served from the left", async () => {
    const london = (east: number, north = 0): LatLng => [51.5 + north * STEP, -0.12 + east * STEP]
    const { engine, query } = await load({
        nodes: { 1: london(0), 2: london(1), 3: london(2), 101: london(1.5, -0.1), 102: london(0.5, 0.1) },
        nodeTags: { 3: { highway: "turning_circle" }, 101: PLATFORM("South"), 102: PLATFORM("North") },
        ways: { 10: { nodes: [1, 2], tags: ROAD }, 11: { nodes: [2, 3], tags: ROAD } },
        relations: { 1: { tags: ROUTE_TAGS, members: [["node", 101, "platform"], ["node", 102, "platform"], ["way", 10, ""], ["way", 11, ""]] } },
    })
    const route = await engine.call("calc_route", { ...calcInput(1, query), startWay: "10", stopWay: "10" })

    assert.deepEqual(wayIds(route), ["10", "11", "11", "10"])
    // north on the way out, south on the way back: the other way round from
    // "a turning circle lets the route turn around"
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        route.busStops.map((c) => c.platform!.name),
        ["North", "South"],
    )
})

// ---------- which way a stop is next to ----------

// metres east and north of the street's first node
const metres = (east: number, north: number): LatLng => [LAT + north / 111_320, LON + east / 75_060]
const STOP_POSITION = (name: string) => ({ public_transport: "stop_position", bus: "yes", name })

// https://github.com/watmildon/humPTy-osm/issues/29, relation 2283346: the
// way into a terminus runs beside the way out of it, and the last stop's
// platform is between them. It is closer to the line of the way in, but a
// node of the way out is closer to it than any point measured along the way
// in. The stop is the last one, served on the way in, not the second, passed
// on the far side on the way out.
test("a stop is next to the way closest to its line, not to the points along it", async () => {
    const { engine, query } = await load({
        nodes: {
            1: metres(0, 0),
            2: metres(30, 0),
            3: metres(300, 0),
            4: metres(300, 200),
            5: metres(260, 1.1),
            6: metres(15, 1.1),
            101: metres(100, -6),
            102: metres(306, 100),
            103: metres(33, 7.8),
        },
        nodeTags: { 6: STOP_POSITION("Terminus"), 101: PLATFORM("Depot"), 102: PLATFORM("Hill"), 103: PLATFORM("Terminus") },
        ways: {
            20: { nodes: [1, 2, 3], tags: ROAD }, // out of the terminus, east
            21: { nodes: [3, 4], tags: ROAD },
            22: { nodes: [4, 5], tags: ROAD },
            23: { nodes: [5, 6], tags: { ...ROAD, oneway: "yes" } }, // back in, west, 1 m north of the way out
        },
        relations: {
            1: {
                tags: ROUTE_TAGS,
                members: [
                    ["node", 101, "platform_entry_only"],
                    ["node", 102, "platform"],
                    ["node", 6, "stop_exit_only"],
                    ["node", 103, "platform_exit_only"],
                    ["way", 20, ""],
                    ["way", 21, ""],
                    ["way", 22, ""],
                    ["way", 23, ""],
                ],
            },
        },
    })
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["20", "21", "22", "23"])
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        route.busStops.map((c) => c.platform!.name),
        ["Depot", "Hill", "Terminus"],
    )
    assert.deepEqual(messages(route), ["The route is unchanged"])
})

// Relation 15999105 (Schröcken Tannbergbrücke): the stop position is at a
// junction the route passes twice, and the platform is closest to the way
// that comes in first, on the far side of it. It is also beside the street
// the route drives out and back on, and on the way back it is on the kerb
// side: the stop is served then.
test("a stop at a junction the route passes twice is served where it is on the kerb side", async () => {
    const definition: WorldMap = {
        nodes: {
            1: metres(-150, 0),
            2: metres(-5, 0),
            3: metres(0, 0), // the junction
            4: metres(0, 150),
            5: metres(60, 150),
            6: metres(60, 250),
            7: metres(150, 0),
            101: metres(-5, 3.5),
            102: metres(65, 200),
            103: metres(140, -4),
        },
        nodeTags: { 3: STOP_POSITION("Corner"), 101: PLATFORM("Corner"), 102: PLATFORM("Loop"), 103: PLATFORM("End") },
        ways: {
            30: { nodes: [1, 2, 3], tags: ROAD }, // east into the junction
            31: { nodes: [3, 4], tags: ROAD }, // north, out and back
            32: { nodes: [4, 5], tags: ROAD }, // round a loop at the top
            33: { nodes: [5, 6], tags: ROAD },
            34: { nodes: [6, 4], tags: ROAD },
            35: { nodes: [3, 7], tags: ROAD }, // east from the junction
        },
        relations: {
            1: {
                tags: ROUTE_TAGS,
                members: [
                    ["node", 102, "platform_entry_only"],
                    ["node", 3, "stop"],
                    ["node", 101, "platform"],
                    ["node", 103, "platform_exit_only"],
                    ...[30, 31, 32, 33, 34, 31, 35].map((id): Member => ["way", id, ""]),
                ],
            },
        },
    }
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["30", "31", "32", "33", "34", "31", "35"])
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        route.busStops.map((c) => c.platform!.name),
        ["Loop", "Corner", "End"],
    )
    assert.deepEqual(messages(route), ["The route is unchanged"])
})

test("a stop is also next to the ways through its stop position that it is beside, and about as close to", () => {
    const way = (id: string, latLngs: Line) => ({ id, latLngs })
    // west into a junction, north from it, and east from it
    const west = way("1", [metres(-100, 0), metres(-5, 0), metres(0, 0)])
    const north = way("2", [metres(0, 0), metres(0, 100)])
    const east = way("3", [metres(0, 0), metres(100, 0)])
    // TODO(ts-migration): cast to Stop, not checked
    const stopAt = (platform: LatLng, stop = metres(0, 0)): { platform: Stop; stop: Stop } => ({ platform: { id: "p", type: "node", latLng: platform } as Stop, stop: { id: "s", type: "node", latLng: stop } as Stop })
    const nextTo = (collection: Collection, options: { alongStopPosition?: boolean } = { alongStopPosition: true }) =>
        sortStopsOnPath([collection], [west, north, east], options).map((entry) => `${entry.neighborId}${entry.also ? " also" : ""}`)

    // closest to the way from the west; beside the way north, 1.5 m farther;
    // past the end of the way east
    const corner = stopAt(metres(-5, 3.5))
    assert.deepEqual(nextTo(corner), ["1", "2 also"])
    // only the closest way, unless asked
    assert.deepEqual(nextTo(corner, {}), ["1"])
    // without a stop position, or with one that is on none of the ways
    assert.deepEqual(nextTo({ ...corner, stop: null }), ["1"])
    assert.deepEqual(nextTo(stopAt(metres(-5, 3.5), metres(-50, 20))), ["1"])
    // more than ALSO_NEXT_TO farther from the way north than from the closest
    assert.deepEqual(nextTo(stopAt(metres(-12, 3.5))), ["1"])
})

test("choosing between two paths", () => {
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    const path = (overrides: Partial<Path>) => ({ path: [1] as never, visitedStops: new Map(), stopsCount: 0, almostStopsCount: 0, length: 100, completeLength: 100, angleSum: 0, ...overrides }) as Path
    const base = path({})

    // covering more of the ways wins over a shorter, straighter path
    const moreComplete = path({ completeLength: 150, length: 400, angleSum: 300 })
    assert.equal(selectBest(base, moreComplete), moreComplete)
    assert.equal(selectBest(moreComplete, base), moreComplete)

    // more stops passed comes first, before the ways covered, and a stop on
    // either side of the road counts the same there; of as many, more on the
    // kerb side wins later, as worth a detour (below)
    const moreStops = path({ stopsCount: 1 })
    assert.equal(selectBest(base, moreStops), moreStops)
    const almost = path({ almostStopsCount: 1 })
    assert.equal(selectBest(base, almost), almost)
    assert.equal(selectBest(almost, moreStops), moreStops)

    // then the shorter path, then the straighter one; the first one on a tie
    const shorter = path({ length: 90 })
    assert.equal(selectBest(base, shorter), shorter)
    const straighter = path({ angleSum: -5 })
    assert.equal(selectBest(base, straighter), straighter)
    assert.equal(selectBest(base, path({})), base)
    assert.equal(selectBest(base, path({ length: 100.05 })), base)

    // passing a stop on the correct side is worth a detour, but not any detour
    const wrongSide = path({ almostStopsCount: 1 })
    assert.equal(selectBest(wrongSide, path({ stopsCount: 1, length: 900 })).stopsCount, 1)
    assert.equal(selectBest(wrongSide, path({ stopsCount: 1, length: 1200 })), wrongSide)
})

test("the angle between two connected ways", () => {
    const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.5, `${actual} != ${expected}`)
    close(angleBetweenWays([at(0), at(1)], [at(1), at(2)]), 180) // straight on
    close(angleBetweenWays([at(0), at(1)], [at(1), at(1, 1)]), 90) // a turn
    close(angleBetweenWays([at(0), at(1)], [at(2), at(1)]), 180) // straight on, the other way drawn in reverse
    assert.throws(() => angleBetweenWays([at(0), at(1)], [at(5), at(6)]))
})

test("the angle between two ways that meet at the start of the first is measured where they meet", () => {
    // https://github.com/watmildon/humPTy-osm/issues/38
    const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.5, `${actual} != ${expected}`)
    close(angleBetweenWays([at(1), at(0)], [at(1), at(1, 1)]), 90)
    close(angleBetweenWays([at(1), at(0)], [at(1, 1), at(1)]), 90)
    close(angleBetweenWays([at(1), at(0)], [at(1), at(2)]), 180)
    close(angleBetweenWays([at(1), at(0)], [at(2), at(1)]), 180)
})

test("how much the path turns into each way that can follow, in the direction of travel", () => {
    // https://github.com/watmildon/humPTy-osm/issues/38, https://github.com/watmildon/humPTy-osm/issues/55
    // Way 1 is driven east to at(1). From there way 2 goes straight on, way 3
    // turns north and way 4 goes nearly straight back. Way 5 goes west from
    // at(0), the other end of way 1.
    const turnsFrom = (first: LatLng[] & { extra?: Partial<RouteWay> }, firstNode: "start" | "end") => {
        const ways = new Map(
            [
                [1, first],
                [2, [at(1), at(2)]],
                [3, [at(1, 1), at(1)]],
                [4, [at(1), at(0, 0.2)]],
                [5, [at(0), at(-1)]],
            ].map(([id, latLngs]) => [id, { id, latLngs, oneway: 0, connectedTo: [1, 2, 3, 4, 5].filter((other) => other !== id) }]),
        )
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        Object.assign(ways.get(1)!, first.extra)
        // TODO(ts-migration): types disagree here and the cast hides it; check and remove
        const graph = buildGraph(ways as never)
        // TODO(ts-migration): types disagree here and the cast hides it; check and remove; a value is asserted not to be null or undefined, not checked
        return Object.fromEntries(selectNeighbors(graph.get(1 as never)![firstNode]).map(([neighbor, turn]) => [neighbor.way.id, Math.round(turn)]))
    }

    // drawn east, and drawn west and driven against the way it is drawn
    for (const turns of [turnsFrom([at(0), at(1)], "start"), turnsFrom([at(1), at(0)], "end")]) {
        assert.deepEqual(Object.keys(turns).sort(), ["2", "3", "4"])
        assert.equal(turns[2], 0)
        assert.equal(turns[3], 90)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.ok(turns[4]! > 150, `nearly straight back turns ${turns[4]}`)
    }

    // where the bus may turn round at the end of way 1, way 5 is reached by
    // turning round and driving way 1 back west, straight on into way 5
    const first: LatLng[] & { extra?: Partial<RouteWay> } = [at(0), at(1)]
    first.extra = { turn_in_place_end: true }
    const turns = turnsFrom(first, "start")
    assert.equal(turns[5], 180)
    assert.equal(turns[2], 0)
})

test("every warning says which one it is, apart from the English text", async () => {
    // as in "a one-way street against the route stops it"
    const definition = street()
    definition.ways[11] = { nodes: [4, 3], tags: { ...ROAD, oneway: "yes" } }
    const blocked = await load(definition)
    const route = await blocked.engine.call("calc_route", calcInput(1, blocked.query))

    assert.deepEqual(
        route.warnings.map((w) => w.code),
        ["ways_not_used", "end_not_reached", "stops_not_reached", "too_few_stops", "stops_far_away"],
    )

    // the relation as it is on OpenStreetMap
    const { engine, query } = await load(street())
    const unchanged = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(
        unchanged.warnings.map((w) => w.code),
        ["unchanged"],
    )

    for (const warning of [...route.warnings, ...unchanged.warnings]) assert.deepEqual(Object.keys(warning).sort(), ["code", "extra", "message", "severity"])
})

test("a conflict says which error it is, and does not name the page's buttons", async () => {
    const definition = longWay()
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query, { deselect: new Set(["20_2_3", "20_3_3"]), stopWay: "20_1_3" }))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.ways[20]!.nodes = [1, 2, 3]
    engine.clearCaches()
    // TODO(ts-migration): the code sends tags, which the download_osm_change model does not declare
    const { error } = await engine.dispatch("download_osm_change", { relationId: 1, route, tags: query.tags } as MethodModel<"download_osm_change">)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(error!.code, "way_conflict")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(error!.status, 409)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(!error!.detail.includes("Refresh the map data"), error!.detail)
})
