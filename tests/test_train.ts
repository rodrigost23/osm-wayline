// A train route runs on railway and narrow gauge track. Its stops are loaded as a
// bus route's are, named or not, since the wiki gives a railway=stop no name of
// its own; those tagged for subways or trams are left out, and so is a bus stop.
import assert from "node:assert/strict"
import { test } from "node:test"
import { STOP_KINDS, stopKindOf } from "../src/core/stops.ts"
import { createEngine } from "../src/engine/engine.ts"
import { memberStopKind } from "../src/engine/memberStops.ts"
import { TRAIN_TRACK, buildQuery, onewayOf } from "../src/engine/overpass.ts"
import { buildRoadsSql } from "../src/engine/postpass.ts"
import { getRouteType, isRailRouteType, isStation } from "../src/engine/tags.ts"
import type { Tags } from "../src/engine/tags.ts"
import { calcInput } from "./support/calcInput.ts"
import { ROUTE_TAGS, SOURCES, at, codes, makeWorld, memberList, wayIds } from "./support/world.ts"
import type { SourceSettings, WorldMap } from "./support/world.ts"

// A line running east: railway track (way 10), narrow gauge track (11), railway
// track again (12), one way east by its preferred direction. Two stations, West
// and Halt, each with a stop position on the track and a platform beside it;
// Halt's stop position has no name, as the wiki allows. A subway stop and a
// bus stop stand nearby, and a subway line (way 13) and a tram line (way 14)
// cross.
//
//                   7
//                   |
//   1 - 8 - 2 - 3 - 4 - 9 - 5      6 - 15
const TRAIN_STOP = (extra: Tags = {}): Tags => ({ public_transport: "stop_position", railway: "stop", train: "yes", ...extra })
const TRAIN_PLATFORM = (extra: Tags): Tags => ({ public_transport: "platform", railway: "platform", ...extra })
const TRAIN_TAGS = { ...ROUTE_TAGS, route: "train", name: "Regional 1" }

const line = (): WorldMap => ({
    nodes: {
        1: at(0),
        8: at(1),
        2: at(2),
        3: at(3),
        4: at(4),
        9: at(5),
        5: at(6),
        6: at(7),
        15: at(8),
        7: at(4, 1),
        20: at(1, 0.1),
        21: at(3, 0.1),
        22: at(5, 0.1),
        23: at(6, 0.1),
    },
    nodeTags: {
        8: TRAIN_STOP({ name: "West" }),
        3: TRAIN_STOP(),
        20: TRAIN_PLATFORM({ name: "West" }),
        21: TRAIN_PLATFORM({ ref: "1" }),
        9: { public_transport: "stop_position", subway: "yes", name: "Metro" },
        22: { public_transport: "platform", highway: "bus_stop", name: "Bus" },
        23: { railway: "halt", name: "Halt" },
    },
    ways: {
        10: { nodes: [1, 8, 2], tags: { railway: "rail" } },
        11: { nodes: [2, 3, 4], tags: { railway: "narrow_gauge" } },
        12: { nodes: [4, 9, 5], tags: { railway: "rail", "railway:preferred_direction": "forward" } },
        13: { nodes: [4, 7], tags: { railway: "subway" } },
        14: { nodes: [6, 15], tags: { railway: "tram" } },
    },
    relations: {
        1: {
            tags: TRAIN_TAGS,
            members: [
                ["node", 8, "stop_entry_only"],
                ["node", 20, "platform_entry_only"],
                ["node", 3, "stop_exit_only"],
                ["node", 21, "platform_exit_only"],
                ["way", 10, ""],
                ["way", 11, ""],
            ],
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

test("a train route is one this editor edits, and runs on rails", () => {
    assert.equal(getRouteType(TRAIN_TAGS), "train")
    assert.equal(isRailRouteType("train"), true)
})

for (const [source, settings] of SOURCES) {
    test(`a train route loads railway and narrow gauge track, and no subway or tram track (${source})`, async () => {
        const { query } = await load(line(), settings)
        assert.deepEqual(Object.keys(query.ways).sort(), ["10", "11", "12"])
    })

    test(`a train route keeps to the preferred direction of its track (${source})`, async () => {
        const { query } = await load(line(), settings)
        assert.equal(query.ways["12"]?.oneway, 1)
        assert.equal(query.ways["10"]?.oneway, 0)
    })

    test(`a train route's stops are loaded named or not, and those of subways and buses are left out (${source})`, async () => {
        const { query } = await load(line(), settings)
        const keys = query.busStops.flatMap((c) => [c.stop, c.platform]).flatMap((e) => (e ? [`node/${e.id}`] : []))
        assert.ok(keys.includes("node/8") && keys.includes("node/20"), keys.join(" "))
        assert.ok(keys.includes("node/3") && keys.includes("node/21"), keys.join(" "))
        assert.ok(!keys.includes("node/9"), "the subway stop is left out")
        assert.ok(!keys.includes("node/22"), "the bus stop is left out")
        assert.ok(!keys.includes("node/23"), "the halt is no stop")
    })

    test(`a train route is unchanged when it is not edited, and can be driven on further (${source})`, async () => {
        const { engine, query } = await load(line(), settings)
        const route = await engine.call("calc_route", calcInput(1, query))
        assert.deepEqual(wayIds(route), ["10", "11"])
        assert.deepEqual(memberList(route), [
            "node/8:stop_entry_only",
            "node/20:platform_entry_only",
            "node/3:stop_exit_only",
            "node/21:platform_exit_only",
            "way/10:",
            "way/11:",
        ])
        assert.deepEqual(codes(route), ["unchanged"])

        const eastWay = query.ways["12"]
        assert.ok(eastWay, "the track east is loaded")
        eastWay.member = true
        const longer = await engine.call("calc_route", calcInput(1, query, { stopWay: "12" }))
        assert.deepEqual(wayIds(longer), ["10", "11", "12"])
    })
}

test("the downloads for a train route ask for railway and narrow gauge track, and for stops named or not", () => {
    assert.deepEqual(TRAIN_TRACK, ["rail", "narrow_gauge"])

    const bb = { minlat: 47.6, minlon: -122.4, maxlat: 47.7, maxlon: -122.3 }
    const query = buildQuery([bb], [bb], 60, "train")
    assert.ok(query.includes('(way[railway~"^(rail|narrow_gauge)$"](47.600000,-122.400000,47.700000,-122.300000););'), query)
    assert.ok(query.includes("node[public_transport=stop_position](47.600000"), query)
    assert.ok(!query.includes('rel(bw)[type~"^restriction"]'), query)

    const sql = buildRoadsSql([bb], "train")
    assert.ok(sql.includes(`AND (tags @> '{"railway":"rail"}' OR tags @> '{"railway":"narrow_gauge"}') AND (ST_Intersects(`), sql)
})

test("a train track is one way by its preferred direction, as a tram track is", () => {
    assert.equal(onewayOf({ railway: "rail", "railway:preferred_direction": "backward" }, "train"), -1)
    assert.equal(onewayOf({ railway: "rail", "railway:preferred_direction": "both" }, "train"), 0)
})

test("a halt is a station, neither a platform nor a stop position", () => {
    assert.equal(isStation({ railway: "halt" }), true)
    assert.equal(memberStopKind({ railway: "halt", name: "Halt" }, "stop"), null)
})

test("a train route's stops show train pins", () => {
    assert.ok(STOP_KINDS.includes("train"))
    assert.equal(stopKindOf(TRAIN_TAGS), "train")
})
