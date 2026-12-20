// A subway route runs on subway track and on light rail track, which the metro
// wiki page gives for light metro lines. Its stop positions are tagged
// subway=yes, some of them railway=stop as well, and its platforms
// railway=platform. A train stop and tram track in the same box are left out.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createEngine } from "../src/engine/engine.ts"
import { memberStopKind } from "../src/engine/memberStops.ts"
import { SUBWAY_TRACK, buildQuery, onewayOf } from "../src/engine/overpass.ts"
import { buildRoadsSql } from "../src/engine/postpass.ts"
import { STOP_KINDS, stopKindOf } from "../src/core/stops.ts"
import { getRouteType, isRailRouteType } from "../src/engine/tags.ts"
import type { Tags } from "../src/engine/tags.ts"
import { calcInput } from "./support/calcInput.ts"
import { ROUTE_TAGS, SOURCES, at, codes, makeWorld, memberList, wayIds } from "./support/world.ts"
import type { SourceSettings, WorldMap } from "./support/world.ts"

// A line running east: subway track (way 10), light rail track (11), subway
// track again (12), one way east by its preferred direction. Two stations,
// West and Centre, each with a stop position on the track and a platform
// beside it; Centre's stop position is also tagged railway=stop. A train stop
// stands on its own track (way 14), and a tram line crosses (way 13).
//
//                   7
//                   |
//   1 - 8 - 2 - 3 - 4 - 9 - 5      6 - 15
const SUBWAY_STOP = (name: string, extra: Tags = {}): Tags => ({ public_transport: "stop_position", subway: "yes", name, ...extra })
const SUBWAY_PLATFORM = (name: string): Tags => ({ public_transport: "platform", railway: "platform", name })
const SUBWAY_TAGS = { ...ROUTE_TAGS, route: "subway", name: "Line 1" }

const line = (): WorldMap => ({
    nodes: { 1: at(0), 8: at(1), 2: at(2), 3: at(3), 4: at(4), 9: at(5), 5: at(6), 6: at(7), 15: at(8), 7: at(4, 1), 20: at(1, 0.1), 21: at(3, 0.1) },
    nodeTags: {
        8: SUBWAY_STOP("West"),
        3: SUBWAY_STOP("Centre", { railway: "stop" }),
        20: SUBWAY_PLATFORM("West"),
        21: SUBWAY_PLATFORM("Centre"),
        6: { public_transport: "stop_position", railway: "stop", train: "yes", name: "Rail" },
    },
    ways: {
        10: { nodes: [1, 8, 2], tags: { railway: "subway" } },
        11: { nodes: [2, 3, 4], tags: { railway: "light_rail" } },
        12: { nodes: [4, 9, 5], tags: { railway: "subway", "railway:preferred_direction": "forward" } },
        13: { nodes: [4, 7], tags: { railway: "tram" } },
        14: { nodes: [6, 15], tags: { railway: "rail" } },
    },
    relations: {
        1: {
            tags: SUBWAY_TAGS,
            members: [["node", 8, "stop_entry_only"], ["node", 20, "platform_entry_only"], ["node", 3, "stop_exit_only"], ["node", 21, "platform_exit_only"], ["way", 10, ""], ["way", 11, ""]],
        },
    },
})

const load = async (definition: WorldMap, settings: SourceSettings) => {
    const world = makeWorld(definition)
    const engine = createEngine({ transport: world.transport })
    await engine.call("configure", { overpassUrls: ["https://overpass.example/api/interpreter"], ...settings })
    const query = await engine.call("query", { relationId: 1 })
    return { world, engine, query }
}

test("a subway route is one this editor edits, and runs on rails", () => {
    assert.equal(getRouteType(SUBWAY_TAGS), "subway")
    assert.equal(isRailRouteType("subway"), true)
    assert.equal(isRailRouteType("tram"), true)
    assert.equal(isRailRouteType("bus"), false)
})

for (const [source, settings] of SOURCES) {
    test(`a subway route loads subway and light rail track, and no tram or train track (${source})`, async () => {
        const { query } = await load(line(), settings)
        assert.deepEqual(Object.keys(query.ways).sort(), ["10", "11", "12"])
    })

    test(`a subway route keeps to the preferred direction of its track (${source})`, async () => {
        const { query } = await load(line(), settings)
        assert.equal(query.ways["12"]?.oneway, 1)
        assert.equal(query.ways["10"]?.oneway, 0)
    })

    test(`a subway route's stations pair a stop position with its platform, and a train stop is left out (${source})`, async () => {
        const { query } = await load(line(), settings)
        const pairs = query.busStops.map((c) => `${c.stop ? `node/${c.stop.id}` : "-"}+${c.platform ? `node/${c.platform.id}` : "-"}`).sort()
        assert.deepEqual(pairs, ["node/3+node/21", "node/8+node/20"])
    })

    test(`a subway route is unchanged when it is not edited, and can be driven on further (${source})`, async () => {
        const { engine, query } = await load(line(), settings)
        const route = await engine.call("calc_route", calcInput(1, query))
        assert.deepEqual(wayIds(route), ["10", "11"])
        assert.deepEqual(memberList(route), ["node/8:stop_entry_only", "node/20:platform_entry_only", "node/3:stop_exit_only", "node/21:platform_exit_only", "way/10:", "way/11:"])
        assert.deepEqual(codes(route), ["unchanged"])

        const eastWay = query.ways["12"]
        assert.ok(eastWay, "the track east is loaded")
        eastWay.member = true
        const longer = await engine.call("calc_route", calcInput(1, query, { stopWay: "12" }))
        assert.deepEqual(wayIds(longer), ["10", "11", "12"])
    })
}

test("the downloads for a subway route ask for subway and light rail track, and subway stops", () => {
    assert.deepEqual(SUBWAY_TRACK, ["subway", "light_rail"])

    const bb = { minlat: 47.6, minlon: -122.4, maxlat: 47.7, maxlon: -122.3 }
    const query = buildQuery([bb], [bb], 60, "subway")
    assert.ok(query.includes('(way[railway~"^(subway|light_rail)$"](47.600000,-122.400000,47.700000,-122.300000););'), query)
    assert.ok(query.includes("node[public_transport=stop_position][subway=yes][name]"), query)
    assert.ok(query.includes("node[public_transport=stop_position][railway=stop][name]"), query)
    assert.ok(!query.includes('rel(bw)[type~"^restriction"]'), query)

    const sql = buildRoadsSql([bb], "subway")
    assert.ok(sql.includes(`AND (tags @> '{"railway":"subway"}' OR tags @> '{"railway":"light_rail"}') AND (ST_Intersects(`), sql)
})

test("a subway track is one way by its preferred direction, as a tram track is", () => {
    assert.equal(onewayOf({ railway: "subway", "railway:preferred_direction": "backward" }, "subway"), -1)
    assert.equal(onewayOf({ railway: "subway", "railway:preferred_direction": "both" }, "subway"), 0)
    assert.equal(onewayOf({ railway: "subway", oneway: "yes", "railway:preferred_direction": "backward" }, "subway"), 1)
})

test("a member tagged railway=stop is a stop position", () => {
    assert.equal(memberStopKind({ railway: "stop" }, ""), "stop_position")
})

test("a subway route's stops show subway pins", () => {
    assert.ok(STOP_KINDS.includes("subway"))
    assert.equal(stopKindOf(SUBWAY_TAGS), "subway")
})

for (const [source, settings] of SOURCES) {
    test(`a station that the route lists as a stop is not taken for a stop position, and is kept as it is (${source})`, async () => {
        const definition = line()
        definition.nodes[22] = at(3, 0.2)
        definition.nodeTags = { ...definition.nodeTags, 22: { public_transport: "station", railway: "station", station: "subway", name: "Centre" } }
        const relation = definition.relations[1]
        assert.ok(relation, "the route relation is on the map")
        relation.members = [...relation.members.slice(0, 4), ["node", 22, "stop"], ...relation.members.slice(4)]

        const { engine, query } = await load(definition, settings)
        assert.ok(!query.busStops.some((c) => c.stop?.id === "22" || c.platform?.id === "22"), "the station is neither a stop position nor a platform")

        const route = await engine.call("calc_route", calcInput(1, query))
        assert.ok(memberList(route).includes("node/22:stop"), memberList(route).join(" "))
    })
}

test("a station is neither a platform nor a stop position, whatever its role", () => {
    assert.equal(memberStopKind({ public_transport: "station", railway: "station", station: "subway" }, "stop"), null)
    assert.equal(memberStopKind({ railway: "station" }, "platform"), null)
    assert.equal(memberStopKind({ public_transport: "platform", railway: "station" }, ""), "platform")
})
